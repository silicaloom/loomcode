import {
  GLOBAL_ALLOW_PATHS,
  GLOBAL_ALLOW_REGEXES,
  SECRET_RULES,
  type RuleRegex,
  type SecretRule,
} from "./secret-rules.ts";

export interface Finding {
  ruleId: string;
  path: string;
  line: number;
}

export interface AddedLine {
  path: string;
  line: number;
  text: string;
}

interface CompiledRule {
  rule: SecretRule;
  regex: RegExp;
  path: RegExp | null;
  allowRegexes: RegExp[];
  allowPaths: RegExp[];
}

function compile(pattern: RuleRegex): RegExp {
  return new RegExp(pattern.source, pattern.flags);
}

const GLOBAL_PATH_REGEXES: readonly RegExp[] = GLOBAL_ALLOW_PATHS.map(compile);
const GLOBAL_REGEXES: readonly RegExp[] = GLOBAL_ALLOW_REGEXES.map(compile);

const COMPILED_RULES: readonly CompiledRule[] = SECRET_RULES.map((rule) => ({
  rule,
  regex: new RegExp(rule.source, `${rule.flags}g`),
  path: rule.path === undefined ? null : compile(rule.path),
  allowRegexes: (rule.allowRegexes ?? []).map(compile),
  allowPaths: (rule.allowPaths ?? []).map(compile),
}));

function isGloballyAllowedPath(path: string): boolean {
  return GLOBAL_PATH_REGEXES.some((regex) => regex.test(path));
}

function shouldSkipByRule(rule: CompiledRule, path: string, secret: string): boolean {
  if (rule.path !== null && !rule.path.test(path)) {
    return true;
  }
  if (rule.allowPaths.some((regex) => regex.test(path))) {
    return true;
  }
  return rule.allowRegexes.some((regex) => regex.test(secret));
}

function isGloballyAllowedSecret(secret: string): boolean {
  return GLOBAL_REGEXES.some((regex) => regex.test(secret));
}

function shannonEntropy(value: string): number {
  if (value.length === 0) {
    return 0;
  }
  const frequencies = new Map<string, number>();
  for (const char of value) {
    frequencies.set(char, (frequencies.get(char) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of frequencies.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

function extractSecret(match: RegExpExecArray): string {
  for (let index = 1; index < match.length; index += 1) {
    const group = match[index];
    if (group !== undefined && group.length > 0) {
      return group;
    }
  }
  return match[0];
}

function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) {
    return raw;
  }
  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index] as string;
    if (char !== "\\") {
      const codePoint = inner.codePointAt(index) as number;
      const decoded = String.fromCodePoint(codePoint);
      bytes.push(...new TextEncoder().encode(decoded));
      index += decoded.length - 1;
      continue;
    }
    index += 1;
    if (index >= inner.length) {
      break;
    }
    const escaped = inner[index] as string;
    if (escaped === "n") {
      bytes.push(0x0a);
    } else if (escaped === "t") {
      bytes.push(0x09);
    } else if (escaped === "r") {
      bytes.push(0x0d);
    } else if (escaped === "a") {
      bytes.push(0x07);
    } else if (escaped === "b") {
      bytes.push(0x08);
    } else if (escaped === "f") {
      bytes.push(0x0c);
    } else if (escaped === "v") {
      bytes.push(0x0b);
    } else if (escaped === '"' || escaped === "\\") {
      bytes.push(escaped.charCodeAt(0));
    } else if (/[0-7]/.test(escaped)) {
      let octal = escaped;
      for (let extra = 0; extra < 2; extra += 1) {
        const next = inner[index + 1];
        if (next === undefined || !/[0-7]/.test(next)) {
          break;
        }
        index += 1;
        octal += next;
      }
      bytes.push(Number.parseInt(octal, 8));
    } else {
      const codePoint = inner.codePointAt(index) as number;
      const decoded = String.fromCodePoint(codePoint);
      bytes.push(...new TextEncoder().encode(decoded));
      index += decoded.length - 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function headerPath(header: string): string | null {
  if (!header.startsWith("+++ ")) {
    return null;
  }
  let raw = header.slice(4);
  if (raw.endsWith("\t")) {
    raw = raw.slice(0, -1);
  }
  const path = unquoteGitPath(raw);
  if (path === "/dev/null" || path.length === 0) {
    return null;
  }
  return path.startsWith("b/") ? path.slice(2) : path;
}

export function parseAddedLines(diff: string): AddedLine[] {
  const lines = diff.split("\n");
  const result: AddedLine[] = [];
  let currentPath: string | null = null;
  let inHunk = false;
  let nextLine = 0;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      currentPath = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && line.startsWith("+++ ")) {
      currentPath = headerPath(line);
      continue;
    }
    if (!inHunk && line.startsWith("--- ")) {
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk !== null) {
      nextLine = Number.parseInt(hunk[1] as string, 10);
      inHunk = true;
      continue;
    }
    if (!inHunk || currentPath === null) {
      continue;
    }
    if (line.startsWith("+")) {
      result.push({ path: currentPath, line: nextLine, text: line.slice(1) });
      nextLine += 1;
      continue;
    }
    if (line.startsWith("-") || line.startsWith("\\")) {
      continue;
    }
    if (line.startsWith("Binary files ")) {
      inHunk = false;
    }
  }
  return result;
}

function scanAddedLine(path: string, line: number, text: string): Finding[] {
  if (isGloballyAllowedPath(path)) {
    return [];
  }
  const lower = text.toLowerCase();
  const findings: Finding[] = [];
  for (const compiled of COMPILED_RULES) {
    const keywords = compiled.rule.keywords;
    if (keywords.length > 0 && !keywords.some((keyword) => lower.includes(keyword))) {
      continue;
    }
    compiled.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = compiled.regex.exec(text)) !== null) {
      if (match[0].length === 0) {
        compiled.regex.lastIndex += 1;
      }
      const secret = extractSecret(match);
      if (compiled.rule.entropy !== undefined && shannonEntropy(secret) <= compiled.rule.entropy) {
        continue;
      }
      if (isGloballyAllowedSecret(secret)) {
        continue;
      }
      if (shouldSkipByRule(compiled, path, secret)) {
        continue;
      }
      findings.push({ ruleId: compiled.rule.id, path, line });
      break;
    }
  }
  return findings;
}

export function scanDiff(diff: string): Finding[] {
  const findings: Finding[] = [];
  for (const added of parseAddedLines(diff)) {
    findings.push(...scanAddedLine(added.path, added.line, added.text));
  }
  return findings;
}
