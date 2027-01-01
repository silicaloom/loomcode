import { isGitHubRemoteUrl, githubRepositorySlug } from "../core/github-remote.ts";
import type { GitRemote } from "../ports/git.ts";

export type SelectGitHubRemoteResult =
  { ok: true; remote: GitRemote } | { ok: false; message: string };

export type ResolveGitHubRepositoryResult =
  { ok: true; remote: GitRemote; repository: string } | { ok: false; message: string };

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

export function resolveGitHubRepository(remotes: GitRemote[]): ResolveGitHubRepositoryResult {
  const selected = selectGitHubRemote(remotes);
  if (!selected.ok) {
    return selected;
  }
  const remote = selected.remote;
  const remoteUrls = [...new Set([...remote.fetchUrls, ...remote.pushUrls])];
  const slugs = remoteUrls.map((url) => githubRepositorySlug(url));
  const repository = slugs[0];
  if (
    repository === undefined ||
    repository === null ||
    slugs.some((slug) => slug === null || slug.toLowerCase() !== repository.toLowerCase())
  ) {
    return {
      ok: false,
      message: `Remote '${remote.name}' does not identify a single GitHub repository; cannot determine which repository to target.`,
    };
  }
  return { ok: true, remote, repository };
}
