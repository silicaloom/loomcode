import { isEvidencePath, isReleaseNotesPath } from "./artifacts.ts";

export interface TreeShaGit {
  subjectTreeSha(repoDir: string, commit: string): Promise<string>;
  candidateTreeSha(repoDir: string, commit: string, version: string): Promise<string>;
}

export function filterPathsForSubjectTree(paths: string[]): string[] {
  return paths.filter((path) => !isEvidencePath(path));
}

export function filterPathsForCandidateTree(paths: string[], version: string): string[] {
  return paths.filter((path) => !isEvidencePath(path) && !isReleaseNotesPath(path, version));
}

export function computeSubjectTreeSha(
  git: TreeShaGit,
  repoDir: string,
  commit: string,
): Promise<string> {
  return git.subjectTreeSha(repoDir, commit);
}

export function computeCandidateTreeSha(
  git: TreeShaGit,
  repoDir: string,
  commit: string,
  version: string,
): Promise<string> {
  return git.candidateTreeSha(repoDir, commit, version);
}
