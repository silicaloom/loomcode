const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "ssh:", "git:"]);
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const SCP_STYLE = /^[^@\s]+@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i;

function isNonEmptyRepoName(name: string): boolean {
  return name.length > 0 && name !== "." && name !== "..";
}

export function isGitHubRemoteUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0) return false;

  const scpMatch = SCP_STYLE.exec(trimmed);
  if (scpMatch !== null) {
    return isNonEmptyRepoName(scpMatch[1] ?? "") && isNonEmptyRepoName(scpMatch[2] ?? "");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return false;
  if (!GITHUB_HOSTS.has(parsed.hostname.toLowerCase())) return false;
  if (parsed.port !== "" && parsed.protocol !== "ssh:") return false;
  if (parsed.search !== "" || parsed.hash !== "") return false;

  const segments = parsed.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length !== 2) return false;

  const owner = segments[0] ?? "";
  const repo = (segments[1] ?? "").replace(/\.git$/, "");
  return isNonEmptyRepoName(owner) && isNonEmptyRepoName(repo);
}
