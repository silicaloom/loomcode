import { DOMAINS } from "../core/evidence.ts";
import {
  buildVerificationPayload,
  validateVerificationCheckInput,
  verificationEvidencePath,
  type VerificationPayload,
} from "../core/verification.ts";
import type { SignedEnvelope } from "../core/evidence.ts";
import { SandboxError } from "../core/errors.ts";
import type { KeyProvider } from "../ports/keys.ts";
import type { SandboxPort, SandboxRunRequest, SandboxRunResult } from "../ports/process.ts";
import type { WorkspaceStore } from "../ports/workspace.ts";

export interface VerificationEvidenceProducerOptions {
  runner: SandboxPort;
  keys: KeyProvider;
  workspace: WorkspaceStore;
}

export interface VerificationEvidenceResult {
  envelope: SignedEnvelope<VerificationPayload>;
  payload: VerificationPayload;
  evidencePath: string;
  run: SandboxRunResult;
}

export class VerificationEvidenceProducer {
  readonly #runner: SandboxPort;
  readonly #keys: KeyProvider;
  readonly #workspace: WorkspaceStore;

  constructor(options: VerificationEvidenceProducerOptions) {
    if (
      typeof options !== "object" ||
      options === null ||
      typeof options.runner?.run !== "function" ||
      typeof options.keys?.signPlugin !== "function" ||
      typeof options.workspace?.writeFile !== "function"
    ) {
      throw new SandboxError(
        "VerificationEvidenceProducer requires runner, keys, and workspace ports",
        {
          path: "verification.producer",
          nextAction:
            "Provide a sandboxed process runner, a plugin key provider, and a workspace store.",
        },
      );
    }
    this.#runner = options.runner;
    this.#keys = options.keys;
    this.#workspace = options.workspace;
  }

  async runCheck(input: Record<string, unknown>): Promise<VerificationEvidenceResult> {
    const validated = validateVerificationCheckInput(input);
    const request: SandboxRunRequest = {
      argv: validated.argv,
      cwd: validated.cwd,
      timeoutMs: validated.timeoutMs,
      maxOutputBytes: validated.maxOutputBytes,
      ...(validated.signal !== undefined ? { signal: validated.signal } : {}),
    };
    const run = await this.#runner.run(request);
    const payload = buildVerificationPayload({
      checkName: validated.checkName,
      argv: validated.argv,
      cwd: validated.cwd,
      timeoutMs: validated.timeoutMs,
      maxOutputBytes: validated.maxOutputBytes,
      ...(validated.signal !== undefined ? { signal: validated.signal } : {}),
      commitSha: validated.commitSha,
      baseCommitSha: validated.baseCommitSha,
      treeKind: validated.treeKind,
      subjectTreeSha: validated.subjectTreeSha,
      ...(validated.candidateTreeSha !== undefined
        ? { candidateTreeSha: validated.candidateTreeSha }
        : {}),
      runId: validated.runId,
      run,
    }) as VerificationPayload;
    const envelope = (await this.#keys.signPlugin(
      DOMAINS.pluginVerification,
      payload,
    )) as SignedEnvelope<VerificationPayload>;
    const evidencePath = verificationEvidencePath(validated.boundTreeSha, validated.runId);
    await this.#workspace.writeFile(evidencePath, `${JSON.stringify(envelope, null, 2)}\n`);
    return { envelope, payload, evidencePath, run };
  }
}
