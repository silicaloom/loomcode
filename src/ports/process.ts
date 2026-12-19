export interface SandboxRunRequest {
  argv: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface SandboxRunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  outputSummary: string;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
}

export interface SandboxPort {
  run(request: SandboxRunRequest): Promise<SandboxRunResult>;
}

export type ProcessRunner = SandboxPort;
