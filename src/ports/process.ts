export interface ProcessResult {
  exitCode: number | null;
  stdoutDigest: string;
  stderrDigest: string;
}

export interface ProcessPort {
  run(cwd: string, command: string): Promise<ProcessResult>;
}
