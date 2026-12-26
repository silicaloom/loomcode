const GITHUB_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "www.github.com",
]);

const SCP_STYLE_PATTERN =
  /^[a-z0-9._-]+@(?:www\.)?github\.com:\/?([^/:\s][^/\s]*)\/([^/\s]+)\/?$/;

function isGitHubHost(hostname: string, protocol: string): boolean {
  const lower = hostname.toLowerCase();
  if (GITHUB_HOSTS.has(lower)) {
    return true;
  }
  return protocol === "ssh:" && lower === "ssh.github.com";
}

function isValidRepoSegment(segment: string): boolean {
  return segment.length > 0 && segment !== "." && segment !== "..";
}

function hasRepositoryPath(pathname: string): boolean {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  return (
    segments.length === 2 &&
    segments.every((segment) => isValidRepoSegment(segment))
  );
}

export function isGitHubRemoteUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0 || /\s|\\/.test(trimmed)) {
    return false;
  }

  if (!trimmed.includes("://")) {
    const match = SCP_STYLE_PATTERN.exec(trimmed.toLowerCase());
    if (match === null) {
      return false;
    }
    const owner = match[1];
    const repo = match[2];
    return (
      owner !== undefined &&
      repo !== undefined &&
      isValidRepoSegment(owner) &&
      isValidRepoSegment(repo)
    );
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
