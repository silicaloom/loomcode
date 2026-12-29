const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "ssh:"]);
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const SCP_STYLE = /^[^@\s]+@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i;

function isNonEmptyRepoName(name: string): boolean {
  return name.length > 0 && name !== "." && name !== "..";
}

function repositorySlug(owner: string, repo: string): string | null {
  const normalized = repo.replace(/\.git$/, "");
  if (!isNonEmptyRepoName(owner) || !isNonEmptyRepoName(normalized)) {
    return null;
  }
  return `${owner}/${normalized}`;
}

export function githubRepositorySlug(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed.length === 0) return null;

  const scpMatch = SCP_STYLE.exec(trimmed);
  if (scpMatch !== null) {
    return repositorySlug(scpMatch[1] ?? "", scpMatch[2] ?? "");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return null;
  if (!GITHUB_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  if (parsed.port !== "" && parsed.protocol !== "ssh:") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;

  const segments = parsed.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length !== 2) return null;
  return repositorySlug(segments[0] ?? "", segments[1] ?? "");
}

export function isGitHubRemoteUrl(url: string): boolean {
  return githubRepositorySlug(url) !== null;
}
