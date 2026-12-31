import { formatCheckStatus, type VerificationEvidence } from "./evidence.ts";

export interface PrNotesSuccess {
  ok: true;
  notes: string;
}

export interface PrNotesFailure {
  ok: false;
  error: string;
}

export type ValidatePrNotesResult = PrNotesSuccess | PrNotesFailure;

const REQUIRED_SECTIONS = ["Implementation notes", "Acceptance criteria mapping"] as const;
const GENERATED_SECTION = "Verification evidence";
const SETEXT_UNDERLINE = /^[ \t]*(?:=+|-+)[ \t]*$/;
const RAW_HTML_TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*?)?\/?>/;
const RAW_HTML_BLOCK_START = /^\s*<(?:[!?]|\/?[A-Za-z][A-Za-z0-9-]*(?:\s|\/?>|$))/;
const ANY_INDENT_ATX_HEADING = /^[ \t]*#{1,6}(?:[ \t]+(.*?))?[ \t]*$/;
const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029]/gu;
const FOOTNOTE_DEFINITION = /^[ \t]*\[\^[^\]]+\]:/;

function normalizeNotes(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => (line.trim().length === 0 ? "" : line));
  while (lines.length > 0 && lines[0] === "") {
    lines.shift();
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.join("\n");
}

interface Heading {
  lineIndex: number;
  level: number;
  title: string;
}

interface Fence {
  char: "`" | "~";
  length: number;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      return Number.isFinite(codePoint) && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    })
    .replace(/&#(\d+);/g, (match, decimal: string) => {
      const codePoint = Number.parseInt(decimal, 10);
      return Number.isFinite(codePoint) && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    })
    .replace(/&(?:nbsp|ensp|emsp|thinsp|Tab|NewLine);/g, " ");
}

function normalizeHeadingTitle(title: string): string {
  const withoutLinks = decodeHtmlEntities(title)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/!?\[([^\]]*)\]/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/[\u200b-\u200d\ufeff]/g, "");
  return withoutLinks.replace(/\s+/g, " ").trim().toLowerCase();
}

function parseAtxHeading(line: string): { level: number; title: string } | null {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
  if (match === null) {
    return null;
  }
  const level = (match[1] as string).length;
  let title = match[2] ?? "";
  if (/^#+$/.test(title)) {
    title = "";
  } else {
    title = title.replace(/[ \t]+#+[ \t]*$/, "").trim();
  }
  return { level, title };
}

function stripContainerPrefixes(line: string): string {
  let rest = line;
  for (;;) {
    const quote = /^ {0,3}>[ \t]?/.exec(rest);
    if (quote !== null) {
      rest = rest.slice(quote[0].length);
      continue;
    }
    const list = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(rest);
    if (list !== null && list[0].length > 0) {
      rest = rest.slice(list[0].length);
      continue;
    }
    return rest;
  }
}

function stripInlineCode(line: string): string {
  let result = "";
  let index = 0;
  while (index < line.length) {
    if (line[index] !== "`") {
      result += line[index];
      index += 1;
      continue;
    }
    let openingRun = 1;
    while (line[index + openingRun] === "`") {
      openingRun += 1;
    }
    let search = index + openingRun;
    let closing = -1;
    while (search < line.length) {
      if (line[search] !== "`") {
        search += 1;
        continue;
      }
      let run = 1;
      while (line[search + run] === "`") {
        run += 1;
      }
      if (run === openingRun) {
        closing = search;
        break;
      }
      search += run;
    }
    if (closing === -1) {
      result += line.slice(index, index + openingRun);
      index += openingRun;
      continue;
    }
    const spanEnd = closing + openingRun;
    result += " ".repeat(spanEnd - index);
    index = spanEnd;
  }
  return result;
}

function openingFence(line: string): { fence: Fence; info: string } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (match === null) {
    return null;
  }
  const marker = match[1] as string;
  return {
    fence: { char: marker[0] as "`" | "~", length: marker.length },
    info: match[2] ?? "",
  };
}

function isClosingFence(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (match === null) {
    return false;
  }
  const marker = match[1] as string;
  return marker[0] === fence.char && marker.length >= fence.length;
}

function scanNotes(lines: readonly string[]): { headings: Heading[] } | { error: string } {
  const headings: Heading[] = [];
  let fence: Fence | null = null;
  let previousIsSetextParagraph = false;

  for (const [lineIndex, line] of lines.entries()) {
    if (fence !== null) {
      if (isClosingFence(line, fence)) {
        fence = null;
        previousIsSetextParagraph = false;
      }
      continue;
    }

    const opening = openingFence(line);
    if (opening !== null) {
      if (opening.fence.char === "`" && opening.info.includes("`")) {
        return {
          error:
            "Notes contain an invalid fenced code block: a backtick fence info string cannot contain a backtick.",
        };
      }
      fence = opening.fence;
      previousIsSetextParagraph = false;
      continue;
    }

    const stripped = stripContainerPrefixes(line);
    if (stripped !== line) {
      const nestedOpening = openingFence(stripped);
      if (nestedOpening !== null) {
        return {
          error:
            "Notes must not contain fenced code blocks inside blockquotes or list items; use a top-level fenced code block.",
        };
      }
    }
    if (/^(?: {4,}|\t)/.test(line) && /^\s*(?:`{3,}|~{3,})/.test(line)) {
      return {
        error: "Notes must not contain indented fences; use a top-level fenced code block.",
      };
    }

    const withoutInlineCode = stripInlineCode(line);
    if (withoutInlineCode.includes("<!--") || withoutInlineCode.includes("-->")) {
      return {
        error:
          "Notes must not contain HTML comments; they can hide required sections and evidence.",
      };
    }
    if (
      FOOTNOTE_DEFINITION.test(withoutInlineCode) ||
      FOOTNOTE_DEFINITION.test(stripInlineCode(stripped))
    ) {
      return {
        error:
          "Notes must not contain footnote definitions; they can render headings and content outside the required sections.",
      };
    }
    if (RAW_HTML_TAG.test(withoutInlineCode) || RAW_HTML_BLOCK_START.test(stripped)) {
      return {
        error:
          "Notes must not contain raw HTML; use inline code for HTML examples so sections render as plain Markdown.",
      };
    }

    if (SETEXT_UNDERLINE.test(stripped)) {
      if (previousIsSetextParagraph) {
        return {
          error:
            "Notes must not use setext headings; use top-level '##' ATX headings for required sections.",
        };
      }
      previousIsSetextParagraph = false;
      continue;
    }

    const topHeading = parseAtxHeading(line);
    const nestedHeading = stripped !== line ? parseAtxHeading(stripped) : null;
    const heading = topHeading ?? nestedHeading;
    const anyIndentHeading = ANY_INDENT_ATX_HEADING.exec(line);
    if (
      (heading !== null &&
        heading.level <= 2 &&
        normalizeHeadingTitle(heading.title) === normalizeHeadingTitle(GENERATED_SECTION)) ||
      (anyIndentHeading !== null &&
        normalizeHeadingTitle((anyIndentHeading[1] ?? "").replace(/[ \t]+#+[ \t]*$/, "")) ===
          normalizeHeadingTitle(GENERATED_SECTION))
    ) {
      return {
        error: `Notes must not contain a '## ${GENERATED_SECTION}' section; it is generated from verification evidence.`,
      };
    }
    if (heading !== null) {
      if (topHeading !== null) {
        headings.push({
          lineIndex,
          level: topHeading.level,
          title: topHeading.title,
        });
      }
      previousIsSetextParagraph = false;
      continue;
    }

    previousIsSetextParagraph = line.trim().length > 0;
  }

  if (fence !== null) {
    return {
      error:
        "Notes contain an unclosed fenced code block; close it so the generated verification evidence section renders.",
    };
  }

  return { headings };
}

function sectionIsEmpty(
  lines: readonly string[],
  headings: readonly Heading[],
  heading: Heading,
): boolean {
  const next = headings.find(
    (candidate) => candidate.lineIndex > heading.lineIndex && candidate.level <= 2,
  );
  const end = next === undefined ? lines.length : next.lineIndex;
  const content = lines
    .slice(heading.lineIndex + 1, end)
    .join("\n")
    .trim();
  return content.length === 0;
}

export function validatePrNotes(notes: string): ValidatePrNotesResult {
  const normalized = normalizeNotes(notes);
  const lines = normalized.length === 0 ? [] : normalized.split("\n");
  const scanned = scanNotes(lines);
  if ("error" in scanned) {
    return { ok: false, error: scanned.error };
  }
  const headings = scanned.headings;

  for (const required of REQUIRED_SECTIONS) {
    const heading = headings.find(
      (candidate) => candidate.level === 2 && candidate.title === required,
    );
    if (heading === undefined) {
      return {
        ok: false,
        error: `Notes must contain a top-level '## ${required}' section.`,
      };
    }
    if (sectionIsEmpty(lines, headings, heading)) {
      return {
        ok: false,
        error: `Notes section '${required}' must not be empty.`,
      };
    }
  }

  return { ok: true, notes: normalized };
}

export interface RenderStoryPullRequestBodyInput {
  notes: string;
  evidence: VerificationEvidence;
}

function escapeMarkdownInlineText(text: string): string {
  const singleLine = text.replace(CONTROL_CHARACTER, " ");
  return singleLine.replace(/[\\`*_[\]<>#|~]/g, "\\$&");
}

export function renderStoryPullRequestBody(input: RenderStoryPullRequestBodyInput): string {
  const validated = validatePrNotes(input.notes);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const lines = [
    validated.notes,
    "",
    `## ${GENERATED_SECTION}`,
    "",
    `- Commit: \`${input.evidence.commit}\``,
    `- Config hash: \`${input.evidence.configHash}\``,
    "- Checks:",
    ...input.evidence.checks.map(
      (check) =>
        `  - ${escapeMarkdownInlineText(check.name)} (${escapeMarkdownInlineText(check.kind)}): ${formatCheckStatus(check)}`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}
