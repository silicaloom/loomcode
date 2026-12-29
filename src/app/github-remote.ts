import { isGitHubRemoteUrl } from "../core/github-remote.ts";
import type { GitRemote } from "../ports/git.ts";

export type SelectGitHubRemoteResult =
  { ok: true; remote: GitRemote } | { ok: false; message: string };

export function selectGitHubRemote(remotes: GitRemote[]): SelectGitHubRemoteResult {
  const githubRemotes = remotes.filter(
    (remote) =>
      remote.fetchUrls.length > 0 &&
      remote.pushUrls.length > 0 &&
      remote.fetchUrls.every(isGitHubRemoteUrl) &&
      remote.pushUrls.every(isGitHubRemoteUrl),
  );
  if (githubRemotes.length === 0) {
    return {
      ok: false,
      message:
        "No GitHub remote found with GitHub fetch and push URLs. LoomCode requires a GitHub remote.",
    };
  }
  if (githubRemotes.length > 1) {
    const names = githubRemotes
      .map((remote) => remote.name)
      .sort()
      .join(", ");
    return {
      ok: false,
      message: `Multiple GitHub remotes found (${names}); cannot determine which remote to use.`,
    };
  }
  return { ok: true, remote: githubRemotes[0] as GitRemote };
}
