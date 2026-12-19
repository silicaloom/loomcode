import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assertGitHubError,
  type GitHubAuthResolutionLike,
  type GitHubAuthValidation,
  type GitHubGatewayFactoryLike,
  type GitHubGatewayLike,
  type GitHubIntegrationCredentialProviderLike,
  loadGitHubModules,
  type GitHubModules,
} from "../helpers/github.ts";

const NOW_MS = 1_800_000_000_000;

function authValidation(login = "tester"): GitHubAuthValidation {
  return {
    identity: { login, id: 1, name: login },
    permissions: { admin: false, maintain: false, push: true, triage: true, pull: true },
    repository: "silicaloom/loomcode",
    canWrite: true,
  };
}

interface GatewayBehavior {
  auth?: GitHubAuthValidation;
  error?: Error;
}

function gatewayWith(behavior: GatewayBehavior): GitHubGatewayLike {
  return {
    validateAuth: async () => {
      if (behavior.error) {
        throw behavior.error;
      }
      return behavior.auth ?? authValidation();
    },
  } as unknown as GitHubGatewayLike;
}

interface FactoryRecorder {
  factory: GitHubGatewayFactoryLike;
  restCalls: Array<Record<string, unknown>>;
  ghCalls: Array<Record<string, unknown>>;
  restGateways: GitHubGatewayLike[];
  ghGateways: GitHubGatewayLike[];
}

function makeFactory(restBehavior: GatewayBehavior, ghBehavior: GatewayBehavior): FactoryRecorder {
  const restCalls: Array<Record<string, unknown>> = [];
  const ghCalls: Array<Record<string, unknown>> = [];
  const restGateways: GitHubGatewayLike[] = [];
  const ghGateways: GitHubGatewayLike[] = [];
  return {
    restCalls,
    ghCalls,
    restGateways,
    ghGateways,
    factory: {
      createRest(options) {
        restCalls.push(options);
        const gateway = gatewayWith(restBehavior);
        restGateways.push(gateway);
        return gateway;
      },
      createGh(options) {
        ghCalls.push(options);
        const gateway = gatewayWith(ghBehavior);
        ghGateways.push(gateway);
        return gateway;
      },
    },
  };
}

function providerReturning(
  result: Awaited<ReturnType<GitHubIntegrationCredentialProviderLike["resolveActiveCredential"]>>,
): GitHubIntegrationCredentialProviderLike & { calls: number } {
  const provider = {
    calls: 0,
    async resolveActiveCredential() {
      provider.calls += 1;
      return result;
    },
  };
  return provider;
}

function providerThrowing(
  error: Error,
): GitHubIntegrationCredentialProviderLike & { calls: number } {
  const provider = {
    calls: 0,
    async resolveActiveCredential(): Promise<
      Awaited<ReturnType<GitHubIntegrationCredentialProviderLike["resolveActiveCredential"]>>
    > {
      provider.calls += 1;
      throw error;
    },
  };
  return provider;
}

async function resolverFor(
  modules: GitHubModules,
  options: {
    environment?: Record<string, string | undefined>;
    integration?: GitHubIntegrationCredentialProviderLike;
    factory?: GitHubGatewayFactoryLike;
    now?: () => number;
  } = {},
): Promise<{ resolve(): Promise<GitHubAuthResolutionLike> }> {
  return new modules.githubAuth.DefaultGitHubAuthResolver({
    repository: "silicaloom/loomcode",
    environment: options.environment ?? {},
    ...(options.integration ? { integration: options.integration } : {}),
    ...(options.factory ? { gatewayFactory: options.factory } : {}),
    ghBinary: "/tmp/fake-gh",
    apiBaseUrl: "http://127.0.0.1:9",
    timeoutMs: 1234,
    now: options.now ?? (() => NOW_MS),
  });
}

test("auth resolver precedence prefers GITHUB_TOKEN and never consults integration or gh when valid", async () => {
  const modules = await loadGitHubModules();
  const recorder = makeFactory(
    { auth: authValidation("env-user") },
    { auth: authValidation("gh-user") },
  );
  const integration = providerReturning({
    status: "resolved",
    credential: { type: "key", key: "integration-token" },
  });
  const resolver = await resolverFor(modules, {
    environment: { GITHUB_TOKEN: "env-token", GH_TOKEN: "ignored-gh-token" },
    integration,
    factory: recorder.factory,
  });
  const resolved = await resolver.resolve();
  assert.equal(resolved.source, "github-token");
  assert.equal(resolved.auth.identity.login, "env-user");
  assert.equal(integration.calls, 0);
  assert.equal(recorder.restCalls.length, 1);
  assert.equal(recorder.ghCalls.length, 0);
  assert.deepEqual(recorder.restCalls[0], {
    repository: "silicaloom/loomcode",
    token: "env-token",
    apiBaseUrl: "http://127.0.0.1:9",
    timeoutMs: 1234,
  });
  assert.equal(resolved.gateway, recorder.restGateways[0]);
});

test("auth resolver trims GITHUB_TOKEN and falls through when it is absent or whitespace", async () => {
  const modules = await loadGitHubModules();
  const recorder = makeFactory({}, { auth: authValidation("gh-user") });
  const integration = providerReturning({
    status: "resolved",
    credential: { type: "key", key: "integration-token" },
  });
  const trimmed = await resolverFor(modules, {
    environment: { GITHUB_TOKEN: "  env-token  " },
    integration,
    factory: recorder.factory,
  }).then((resolver) => resolver.resolve());
  assert.equal(trimmed.source, "github-token");
  assert.equal(recorder.restCalls[0].token, "env-token");

  for (const empty of [undefined, "", "   \t\n"]) {
    const nextRecorder = makeFactory({}, { auth: authValidation("integration-user") });
    const nextIntegration = providerReturning({
      status: "resolved",
      credential: { type: "key", key: "integration-token" },
    });
    const resolver = await resolverFor(modules, {
      environment: { GITHUB_TOKEN: empty },
      integration: nextIntegration,
      factory: nextRecorder.factory,
    });
    const resolved = await resolver.resolve();
    assert.equal(resolved.source, "opencode-integration");
    assert.equal(nextRecorder.restCalls.length, 1);
    assert.equal(nextRecorder.restCalls[0].token, "integration-token");
    assert.equal(nextRecorder.ghCalls.length, 0);
  }
});

test("auth resolver uses valid OpenCode integration oauth and key credentials with REST validation", async () => {
  const modules = await loadGitHubModules();
  for (const credential of [
    {
      type: "oauth" as const,
      methodID: "github-oauth",
      access: "integration-token",
      refresh: "refresh-token",
      expires: NOW_MS + 60_000,
    },
    { type: "key" as const, key: "integration-token" },
  ]) {
    const recorder = makeFactory(
      { auth: authValidation("integration-user") },
      { auth: authValidation("gh-user") },
    );
    const integration = providerReturning({ status: "resolved", credential });
    const resolver = await resolverFor(modules, {
      environment: {},
      integration,
      factory: recorder.factory,
      now: () => NOW_MS,
    });
    const resolved = await resolver.resolve();
    assert.equal(resolved.source, "opencode-integration");
    assert.equal(resolved.auth.identity.login, "integration-user");
    assert.equal(integration.calls, 1);
    assert.equal(recorder.restCalls[0].token, "integration-token");
    assert.equal(recorder.ghCalls.length, 0);
  }
});

test("auth resolver routes External credentials and absent credentials to gh CLI", async () => {
  const modules = await loadGitHubModules();
  const externalRecorder = makeFactory({}, { auth: authValidation("gh-user") });
  const externalResolver = await resolverFor(modules, {
    environment: {},
    integration: providerReturning({
      status: "resolved",
      credential: { type: "external", methodID: "gh-cli" },
    }),
    factory: externalRecorder.factory,
  });
  const external = await externalResolver.resolve();
  assert.equal(external.source, "gh-cli");
  assert.equal(externalRecorder.restCalls.length, 0);
  assert.equal(externalRecorder.ghCalls.length, 1);
  assert.deepEqual(externalRecorder.ghCalls[0], {
    repository: "silicaloom/loomcode",
    ghBinary: "/tmp/fake-gh",
    environment: {},
    timeoutMs: 1234,
  });

  const noneRecorder = makeFactory({}, { auth: authValidation("gh-user") });
  const noneResolver = await resolverFor(modules, {
    environment: {},
    integration: providerReturning({ status: "none" }),
    factory: noneRecorder.factory,
  });
  const none = await noneResolver.resolve();
  assert.equal(none.source, "gh-cli");
  assert.equal(noneRecorder.restCalls.length, 0);
  assert.equal(noneRecorder.ghCalls.length, 1);

  const noIntegrationRecorder = makeFactory({}, { auth: authValidation("gh-user") });
  const noIntegrationResolver = await resolverFor(modules, {
    environment: {},
    factory: noIntegrationRecorder.factory,
  });
  const noIntegration = await noIntegrationResolver.resolve();
  assert.equal(noIntegration.source, "gh-cli");
  assert.equal(noIntegrationRecorder.restCalls.length, 0);
  assert.equal(noIntegrationRecorder.ghCalls.length, 1);
});

test("auth resolver fails closed for invalid, expired, malformed, and throwing integration credentials", async () => {
  const modules = await loadGitHubModules();
  const cases: Array<{
    label: string;
    provider: GitHubIntegrationCredentialProviderLike;
    message: RegExp;
    secret?: string;
  }> = [
    {
      label: "invalid status",
      provider: providerReturning({ status: "invalid", reason: "expired refresh token ghp_leak" }),
      message: /invalid|expired|credential/i,
      secret: "ghp_leak",
    },
    {
      label: "expired oauth",
      provider: providerReturning({
        status: "resolved",
        credential: {
          type: "oauth",
          methodID: "github",
          access: "integration-token",
          refresh: "refresh",
          expires: NOW_MS,
        },
      }),
      message: /expired/i,
    },
    {
      label: "expired oauth by one ms",
      provider: providerReturning({
        status: "resolved",
        credential: {
          type: "oauth",
          methodID: "github",
          access: "integration-token",
          refresh: "refresh",
          expires: NOW_MS - 1,
        },
      }),
      message: /expired/i,
    },
    {
      label: "malformed oauth expires",
      provider: providerReturning({
        status: "resolved",
        credential: {
          type: "oauth",
          methodID: "github",
          access: "integration-token",
          refresh: "refresh",
          expires: Number.NaN,
        },
      }),
      message: /credential|expires/i,
    },
    {
      label: "empty oauth access",
      provider: providerReturning({
        status: "resolved",
        credential: {
          type: "oauth",
          methodID: "github",
          access: "   ",
          refresh: "refresh",
          expires: NOW_MS + 1000,
        },
      }),
      message: /credential|access/i,
    },
    {
      label: "empty key",
      provider: providerReturning({
        status: "resolved",
        credential: { type: "key", key: "" },
      }),
      message: /credential|key/i,
    },
    {
      label: "unknown credential type",
      provider: providerReturning({
        status: "resolved",
        credential: { type: "mystery" } as never,
      }),
      message: /credential|unsupported/i,
    },
    {
      label: "provider throws",
      provider: providerThrowing(new Error("keyring failed with gho_secretToken")),
      message: /keyring|credential/i,
      secret: "gho_secretToken",
    },
  ];
  for (const testCase of cases) {
    const recorder = makeFactory(
      { auth: authValidation("integration-user") },
      { auth: authValidation("gh-user") },
    );
    const resolver = await resolverFor(modules, {
      environment: {},
      integration: testCase.provider,
      factory: recorder.factory,
      now: () => NOW_MS,
    });
    await assert.rejects(
      () => resolver.resolve(),
      (error: unknown) => {
        assertGitHubError(error, "GITHUB_AUTH_INVALID");
        const failure = error as Error & { status?: number };
        assert.equal(failure.status, 401);
        assert.match(failure.message, testCase.message);
        if (testCase.secret) {
          assert.equal(failure.message.includes(testCase.secret), false);
          assert.equal(JSON.stringify(failure).includes(testCase.secret), false);
        }
        return true;
      },
      testCase.label,
    );
    assert.equal(recorder.restCalls.length, 0, `${testCase.label} must not create REST gateway`);
    assert.equal(recorder.ghCalls.length, 0, `${testCase.label} must not fall back to gh`);
  }
});

test("auth resolver fails closed for invalid configured tokens without fallback and redacts secrets", async () => {
  const modules = await loadGitHubModules();
  const invalidTokenError = new modules.errors.GitHubError(
    "Bad credentials for env-token-value ghp_abc123 gho_def456 ghu_ghi789 ghs_jkl012 ghr_mno345 github_pat_pqr678 Bearer secret-bearer sk-secretkey",
    {
      code: "GITHUB_AUTH_INVALID",
      path: "github.auth",
      status: 401,
      nextAction: "Refresh the token.",
    },
  );
  const recorder = makeFactory({ error: invalidTokenError }, { auth: authValidation("gh-user") });
  const integration = providerReturning({
    status: "resolved",
    credential: { type: "key", key: "integration-token" },
  });
  const resolver = await resolverFor(modules, {
    environment: { GITHUB_TOKEN: "env-token-value" },
    integration,
    factory: recorder.factory,
  });
  await assert.rejects(
    () => resolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      const failure = error as Error & { context?: unknown };
      const serialized = `${failure.message} ${JSON.stringify(failure.context ?? {})}`;
      for (const secret of [
        "env-token-value",
        "ghp_abc123",
        "gho_def456",
        "ghu_ghi789",
        "ghs_jkl012",
        "ghr_mno345",
        "github_pat_pqr678",
        "secret-bearer",
        "sk-secretkey",
      ]) {
        assert.equal(serialized.includes(secret), false, `${secret} leaked`);
      }
      assert.match(failure.message, /\[REDACTED\]/);
      return true;
    },
  );
  assert.equal(integration.calls, 0);
  assert.equal(recorder.restCalls.length, 1);
  assert.equal(recorder.ghCalls.length, 0);
});

test("auth resolver normalizes and redacts gateway construction failures", async () => {
  const modules = await loadGitHubModules();
  const restRecorder = makeFactory({}, {});
  const failingRestFactory: GitHubGatewayFactoryLike = {
    createRest() {
      throw new Error("rest construction failed for env-token-constructor");
    },
    createGh: restRecorder.factory.createGh,
  };
  const restResolver = await resolverFor(modules, {
    environment: { GITHUB_TOKEN: "env-token-constructor" },
    factory: failingRestFactory,
  });
  await assert.rejects(
    () => restResolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      assert.equal((error as Error).message.includes("env-token-constructor"), false);
      assert.match((error as Error).message, /\[REDACTED\]/);
      return true;
    },
  );
  assert.equal(restRecorder.ghCalls.length, 0);

  const ghRecorder = makeFactory({}, {});
  const failingGhFactory: GitHubGatewayFactoryLike = {
    createRest: ghRecorder.factory.createRest,
    createGh() {
      throw new Error("gh construction failed with ghp_constructorSecret");
    },
  };
  const ghResolver = await resolverFor(modules, {
    environment: {},
    factory: failingGhFactory,
  });
  await assert.rejects(
    () => ghResolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      assert.equal((error as Error).message.includes("ghp_constructorSecret"), false);
      assert.match((error as Error).message, /\[REDACTED\]/);
      return true;
    },
  );
  assert.equal(ghRecorder.restCalls.length, 0);
});

test("auth resolver preserves permission failures and wraps non-auth gateway failures as auth failures", async () => {
  const modules = await loadGitHubModules();
  const permissionError = new modules.errors.GitHubError(
    "GitHub credentials lack write permission for env-token",
    {
      code: "GITHUB_PERMISSION_DENIED",
      path: "github.auth.permissions",
      status: 403,
      nextAction: "Grant push permission.",
    },
  );
  const permissionRecorder = makeFactory({ error: permissionError }, {});
  const permissionResolver = await resolverFor(modules, {
    environment: { GITHUB_TOKEN: "env-token" },
    factory: permissionRecorder.factory,
  });
  await assert.rejects(
    () => permissionResolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403);
      assert.equal((error as Error).message.includes("env-token"), false);
      return true;
    },
  );
  assert.equal(permissionRecorder.ghCalls.length, 0);

  const networkError = new modules.errors.GitHubError("connect ECONNREFUSED", {
    code: "GITHUB_NETWORK_ERROR",
    path: "github.request",
    nextAction: "Check connectivity.",
  });
  const networkRecorder = makeFactory({ error: networkError }, {});
  const networkResolver = await resolverFor(modules, {
    environment: { GITHUB_TOKEN: "env-token" },
    factory: networkRecorder.factory,
  });
  await assert.rejects(
    () => networkResolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      assert.match((error as Error).message, /ECONNREFUSED/);
      return true;
    },
  );
  assert.equal(networkRecorder.ghCalls.length, 0);

  const ghPermissionRecorder = makeFactory({}, { error: permissionError });
  const ghResolver = await resolverFor(modules, {
    environment: {},
    integration: providerReturning({ status: "none" }),
    factory: ghPermissionRecorder.factory,
  });
  await assert.rejects(
    () => ghResolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403);
      return true;
    },
  );

  const ghInvalidRecorder = makeFactory(
    {},
    { error: new Error("gh auth failed with ghp_ghsecret") },
  );
  const ghInvalidResolver = await resolverFor(modules, {
    environment: {},
    factory: ghInvalidRecorder.factory,
  });
  await assert.rejects(
    () => ghInvalidResolver.resolve(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      assert.equal((error as Error).message.includes("ghp_ghsecret"), false);
      assert.match((error as Error).message, /\[REDACTED\]/);
      return true;
    },
  );
});
