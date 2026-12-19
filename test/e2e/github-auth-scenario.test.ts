import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assertGitHubError,
  createGhShim,
  ghEnvironment,
  GIT_HEAD_SHA,
  GIT_MAIN_SHA,
  GIT_RELEASE_SHA,
  loadGitHubModules,
  startFakeGitHubServer,
  type GitHubIntegrationCredentialProviderLike,
  type GitHubModules,
} from "../helpers/github.ts";
import { makeTempDir } from "../helpers/workspace.ts";

const REPOSITORY = "silicaloom/loomcode";
const NOW_MS = Date.now();

interface Scenario {
  modules: GitHubModules;
  server: Awaited<ReturnType<typeof startFakeGitHubServer>>;
  shim: Awaited<ReturnType<typeof createGhShim>>;
  environment: Record<string, string | undefined>;
}

async function setupScenario(t: { after(fn: () => unknown): void }): Promise<Scenario> {
  const modules = await loadGitHubModules();
  const baseDir = await makeTempDir(t, "loomcode-task-005-auth-");
  const server = await startFakeGitHubServer(t, {
    repository: REPOSITORY,
    branches: {
      main: { sha: GIT_MAIN_SHA },
      "release/v0.1.0": { sha: GIT_RELEASE_SHA },
      "task/task-005-github-gateway": { sha: GIT_HEAD_SHA },
    },
  });
  const shim = await createGhShim(baseDir, { apiUrl: server.url });
  const environment = ghEnvironment(server.url, shim.logPath, {
    GITHUB_TOKEN: undefined,
    GH_TOKEN: undefined,
    GH_FAKE_AUTH_FAIL: undefined,
    GH_FAKE_TOKEN: undefined,
  });
  return { modules, server, shim, environment };
}

function makeResolver(
  scenario: Scenario,
  options: {
    environment?: Record<string, string | undefined>;
    integration?: GitHubIntegrationCredentialProviderLike;
  } = {},
) {
  return new scenario.modules.githubAuth.DefaultGitHubAuthResolver({
    repository: REPOSITORY,
    environment: options.environment ?? scenario.environment,
    integration: options.integration,
    ghBinary: scenario.shim.ghBinary,
    apiBaseUrl: scenario.server.url,
    timeoutMs: 10_000,
    now: () => NOW_MS,
  });
}

function provider(
  result: Awaited<ReturnType<GitHubIntegrationCredentialProviderLike["resolveActiveCredential"]>>,
): GitHubIntegrationCredentialProviderLike & { calls: number } {
  const value = {
    calls: 0,
    async resolveActiveCredential() {
      value.calls += 1;
      return result;
    },
  };
  return value;
}

test("auth precedence selects GITHUB_TOKEN before integration and gh CLI", async (t) => {
  const scenario = await setupScenario(t);
  const integration = provider({
    status: "resolved",
    credential: { type: "key", key: "integration-token" },
  });
  const resolver = makeResolver(scenario, {
    environment: { ...scenario.environment, GITHUB_TOKEN: "env-token" },
    integration,
  });
  const resolved = await resolver.resolve();
  assert.equal(resolved.source, "github-token");
  assert.equal(resolved.auth.identity.login, "env-user");
  assert.equal(integration.calls, 0);
  assert.equal((await scenario.shim.readLog()).length, 0);
  assert.ok(scenario.server.requests.length >= 2);
  assert.equal(
    scenario.server.requests.every((request) => request.authorization === "Bearer env-token"),
    true,
  );
});

test("auth precedence uses valid OpenCode integration oauth and key credentials before gh CLI", async (t) => {
  for (const credential of [
    {
      type: "oauth" as const,
      methodID: "github",
      access: "integration-token",
      refresh: "refresh-token",
      expires: NOW_MS + 60_000,
    },
    { type: "key" as const, key: "integration-token" },
  ]) {
    const scenario = await setupScenario(t);
    const integration = provider({ status: "resolved", credential });
    const resolver = makeResolver(scenario, { integration });
    const resolved = await resolver.resolve();
    assert.equal(resolved.source, "opencode-integration");
    assert.equal(resolved.auth.identity.login, "integration-user");
    assert.equal(integration.calls, 1);
    assert.equal((await scenario.shim.readLog()).length, 0);
    assert.equal(
      scenario.server.requests.every(
        (request) => request.authorization === "Bearer integration-token",
      ),
      true,
    );
  }
});

test("auth precedence routes External and absent integration credentials to authenticated gh CLI", async (t) => {
  for (const integration of [
    provider({
      status: "resolved",
      credential: { type: "external", methodID: "gh-cli" },
    }),
    provider({ status: "none" }),
    undefined,
  ]) {
    const scenario = await setupScenario(t);
    const resolver = makeResolver(scenario, { integration });
    const resolved = await resolver.resolve();
    assert.equal(resolved.source, "gh-cli");
    assert.equal(resolved.auth.identity.login, "gh-user");
    const log = await scenario.shim.readLog();
    assert.ok(log.length >= 3);
    assert.equal(log[0]?.args[0], "auth");
    assert.equal(log[0]?.args[1], "status");
    assert.equal(
      scenario.server.requests.every((request) => request.authorization === "Bearer fake-gh-token"),
      true,
    );
  }
});

test("invalid GITHUB_TOKEN fails closed without integration or gh fallback and redacts secrets", async (t) => {
  const scenario = await setupScenario(t);
  const integration = provider({
    status: "resolved",
    credential: { type: "key", key: "integration-token" },
  });
  const resolver = makeResolver(scenario, {
    environment: { ...scenario.environment, GITHUB_TOKEN: "invalid-env-token" },
    integration,
  });
  await assert.rejects(
    () => resolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      const failure = error as Error & { context?: unknown };
      const serialized = `${failure.message} ${JSON.stringify(failure.context ?? {})}`;
      assert.equal(serialized.includes("invalid-env-token"), false);
      assert.equal(serialized.includes("ghp_exampleSecretTokenValue"), false);
      assert.match(failure.message, /\[REDACTED\]/);
      return true;
    },
  );
  assert.equal(integration.calls, 0);
  assert.equal((await scenario.shim.readLog()).length, 0);
  assert.equal(
    scenario.server.requests.some(
      (request) => request.authorization === "Bearer invalid-env-token",
    ),
    true,
  );
});

test("read-only configured credentials fail closed with permission errors and no fallback", async (t) => {
  const envScenario = await setupScenario(t);
  const envIntegration = provider({
    status: "resolved",
    credential: { type: "key", key: "integration-token" },
  });
  const envResolver = makeResolver(envScenario, {
    environment: { ...envScenario.environment, GITHUB_TOKEN: "readonly-token" },
    integration: envIntegration,
  });
  await assert.rejects(
    () => envResolver.resolve(),
    (error: unknown) => assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403),
  );
  assert.equal(envIntegration.calls, 0);
  assert.equal((await envScenario.shim.readLog()).length, 0);

  const integrationScenario = await setupScenario(t);
  const integrationResolver = makeResolver(integrationScenario, {
    integration: provider({
      status: "resolved",
      credential: { type: "key", key: "readonly-token" },
    }),
  });
  await assert.rejects(
    () => integrationResolver.resolve(),
    (error: unknown) => assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403),
  );
  assert.equal((await integrationScenario.shim.readLog()).length, 0);
});

test("invalid, expired, malformed, and throwing integration credentials fail closed without gh fallback", async (t) => {
  const cases: Array<{
    label: string;
    provider: GitHubIntegrationCredentialProviderLike;
    message: RegExp;
    secret?: string;
  }> = [
    {
      label: "invalid",
      provider: provider({ status: "invalid", reason: "refresh failed for ghp_secretToken" }),
      message: /invalid|credential/i,
      secret: "ghp_secretToken",
    },
    {
      label: "expired",
      provider: provider({
        status: "resolved",
        credential: {
          type: "oauth",
          methodID: "github",
          access: "integration-token",
          refresh: "refresh-token",
          expires: NOW_MS - 1,
        },
      }),
      message: /expired/i,
    },
    {
      label: "malformed",
      provider: provider({
        status: "resolved",
        credential: {
          type: "oauth",
          methodID: "github",
          access: "integration-token",
          refresh: "refresh-token",
          expires: Number.NaN,
        },
      }),
      message: /credential|expires/i,
    },
    {
      label: "throwing",
      provider: {
        async resolveActiveCredential() {
          throw new Error("credential store unavailable for gho_leakToken");
        },
      },
      message: /unavailable|credential/i,
      secret: "gho_leakToken",
    },
  ];
  for (const testCase of cases) {
    const scenario = await setupScenario(t);
    const resolver = makeResolver(scenario, { integration: testCase.provider });
    await assert.rejects(
      () => resolver.resolve(),
      (error: unknown) => {
        assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
        const failure = error as Error & { context?: unknown };
        assert.match(failure.message, testCase.message);
        if (testCase.secret) {
          const serialized = `${failure.message} ${JSON.stringify(failure.context ?? {})}`;
          assert.equal(serialized.includes(testCase.secret), false);
        }
        return true;
      },
      testCase.label,
    );
    assert.equal(scenario.server.requests.length, 0, `${testCase.label} must not call GitHub`);
    assert.equal((await scenario.shim.readLog()).length, 0, `${testCase.label} must not call gh`);
  }
});

test("gh CLI authentication and permission failures fail closed", async (t) => {
  const authFailScenario = await setupScenario(t);
  const authFailResolver = makeResolver(authFailScenario, {
    environment: { ...authFailScenario.environment, GH_FAKE_AUTH_FAIL: "1" },
  });
  await assert.rejects(
    () => authFailResolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      assert.match((error as Error).message, /logged in|authenticate/i);
      return true;
    },
  );
  assert.equal(authFailScenario.server.requests.length, 0);

  const readonlyScenario = await setupScenario(t);
  const readonlyResolver = makeResolver(readonlyScenario, {
    environment: { ...readonlyScenario.environment, GH_FAKE_TOKEN: "readonly-token" },
  });
  await assert.rejects(
    () => readonlyResolver.resolve(),
    (error: unknown) => assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403),
  );
});
