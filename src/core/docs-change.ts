export const APPROVAL_LOCKED_PLANNING_DOCS = [
  "docs/requirements.md",
  "docs/architecture.md",
] as const;

const APPROVAL_LOCKED_PLANNING_DOC_SET = new Set<string>(APPROVAL_LOCKED_PLANNING_DOCS);
const EXECUTABLE_PREFIXES = ["commands/", "skills/", "agents/"] as const;
const DOCS_BRANCH = /^docs\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029]/u;
const ALLOWLIST_DESCRIPTION =
  "Allowed: Markdown files under docs/ at any depth, root README.md, and .claude/CLAUDE.md.";

export type ValidateDocsChangeResult = { ok: true; paths: string[] } | { ok: false; error: string };

function isExecutableMarkdown(path: string): boolean {
  return path.endsWith(".md") && EXECUTABLE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function escapeForDisplay(value: string): string {
  let result = "";
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (char === "\n") {
      result += "\\n";
    } else if (char === "\r") {
      result += "\\r";
    } else if (char === "\t") {
      result += "\\t";
    } else if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) {
      result +=
        code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16)}`;
    } else {
      result += char;
    }
  }
  return result;
}

function formatPathList(paths: readonly string[]): string {
  return paths.map((path) => `'${escapeForDisplay(path)}'`).join(", ");
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  let current = 0;
  for (const char of text) {
    if (char === "`") {
      current += 1;
      longest = Math.max(longest, current);
    } else {
      current = 0;
    }
  }
  return longest;
}

function renderCodeSpan(content: string): string {
  const delimiter = "`".repeat(longestBacktickRun(content) + 1);
  const padded =
    content.startsWith("`") ||
    content.endsWith("`") ||
    content.startsWith(" ") ||
    content.endsWith(" ");
  const pad = padded ? " " : "";
  return `${delimiter}${pad}${content}${pad}${delimiter}`;
}

export function isDocsOnlyPath(path: string): boolean {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    CONTROL_CHARACTER.test(path)
  ) {
    return false;
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    return false;
  }
  if (path === "README.md" || path === ".claude/CLAUDE.md") {
    return true;
  }
  if (segments[0] !== "docs" || segments.length < 2 || !path.endsWith(".md")) {
    return false;
  }
  return segments[segments.length - 1] !== ".md";
}

export function validateDocsOnlyChange(paths: readonly string[]): ValidateDocsChangeResult {
  const normalized = [...new Set(paths)].sort();
  if (normalized.length === 0) {
    return { ok: false, error: "Documentation-only change has no changed files." };
  }
  const rejected = normalized.filter((path) => !isDocsOnlyPath(path));
  if (rejected.length === 0) {
    return { ok: true, paths: normalized };
  }
  const executable = rejected.filter((path) => isExecutableMarkdown(path));
  const other = rejected.filter((path) => !isExecutableMarkdown(path));
  const parts: string[] = [];
  if (executable.length > 0) {
    parts.push(
      `executable or prompt Markdown is not a documentation-only change: ${formatPathList(executable)}`,
    );
  }
  if (other.length > 0) {
    parts.push(`paths outside the docs-only allowlist: ${formatPathList(other)}`);
  }
  return { ok: false, error: `Rejected ${parts.join("; ")}. ${ALLOWLIST_DESCRIPTION}` };
}

export function isDocsBranchName(branch: string): boolean {
  return DOCS_BRANCH.test(branch);
}

export function approvalLockedDocsTouched(paths: readonly string[]): string[] {
  return [...new Set(paths.filter((path) => APPROVAL_LOCKED_PLANNING_DOC_SET.has(path)))].sort();
}

export function docsPullRequestTitle(branch: string): string {
  if (!isDocsBranchName(branch)) {
    throw new Error(`Invalid docs branch name: '${branch}'`);
  }
  const slug = branch.slice("docs/".length).replace(/[-_]+/g, " ").trim();
  return `Docs: ${slug}`;
}

export function renderDocsPullRequestBody(paths: readonly string[]): string {
  const validated = validateDocsOnlyChange(paths);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const lines = [
    "## Summary",
    "",
    "Documentation-only change prepared with LoomCode. The developer merges this pull request; LoomCode does not merge docs pull requests.",
    "",
    "## Changed files",
    "",
    ...validated.paths.map((path) => `- ${renderCodeSpan(path)}`),
  ];
  const touched = approvalLockedDocsTouched(validated.paths);
  if (touched.length > 0) {
    lines.push(
      "",
      "## Approval impact",
      "",
      "This pull request changes approval-locked planning documents:",
      "",
      ...touched.map((path) => `- ${renderCodeSpan(path)}`),
      "",
      "After merging, approval becomes stale: run `/loomcode:approve` before starting the next story.",
    );
  }
  return `${lines.join("\n")}\n`;
}
