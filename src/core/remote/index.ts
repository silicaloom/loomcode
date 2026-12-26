const GITHUB_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "www.github.com",
]);

const SCP_STYLE_PATTERN =
  /^[a-z0-9._-]+@(?:www\.)?github\.com:\/?([^/\s]+)\/([^/\s]+)\/?$/;

function isGitHubHost(hostname: string, protocol: string): boolean {
  const lower = hostname.toLowerCase();
  if (GITHUB_HOSTS.has(lower)) {
    return true;
  }
  return protocol === "ssh:" && lower === "ssh.github.com";
}

function hasRepositoryPath(pathname: string): boolean {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  return segments.length === 2;
}

export function isGitHubRemoteUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return false;
  }

  if (!trimmed.includes("://")) {
    return SCP_STYLE_PATTERN.test(trimmed.toLowerCase());
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (!["https:", "http:", "ssh:", "git:"].includes(parsed.protocol)) {
    return false;
  }
  if (!isGitHubHost(parsed.hostname, parsed.protocol)) {
    return false;
  }
  return hasRepositoryPath(parsed.pathname);
}
