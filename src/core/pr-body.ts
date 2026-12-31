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
  if (lines.length > 0) {
    lines[0] = (lines[0] as string).replace(/^\ufeff+/, "");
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

const NUMERIC_HEX_ENTITY = /^&#[xX]([0-9a-fA-F]+);/;
const NUMERIC_DECIMAL_ENTITY = /^&#(\d+);/;
const INVISIBLE_NAMED_ENTITY =
  /^&(?:shy|NoBreak|ZeroWidthSpace|zwnj|zwj|lrm|rlm|af|ic|it|InvisibleTimes|InvisibleComma|ApplyFunction|NegativeVeryThinSpace|NegativeThinSpace|NegativeMediumSpace|NegativeThickSpace);/;
const SPACE_NAMED_ENTITY =
  /^&(?:nbsp|ensp|emsp|emsp13|emsp14|thinsp|hairsp|numsp|puncsp|MediumSpace|ThickSpace|VeryThinSpace|ThinSpace|NonBreakingSpace|Tab|NewLine);/;
const INVISIBLE_CHARACTER = /\p{Default_Ignorable_Code_Point}/gu;
const BRAILLE_BLANK = /\u2800/g;

interface EntityMatch {
  value: string;
  length: number;
}

function isAsciiPunctuation(char: string): boolean {
  const code = char.charCodeAt(0);
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  );
}

function isEscapable(text: string, index: number): boolean {
  return index + 1 < text.length && isAsciiPunctuation(text[index + 1] as string);
}

function decodeEntityAt(text: string, index: number): EntityMatch | null {
  const rest = text.slice(index);
  const hex = NUMERIC_HEX_ENTITY.exec(rest);
  if (hex !== null) {
    const codePoint = Number.parseInt(hex[1] as string, 16);
    return codePoint <= 0x10ffff
      ? { value: String.fromCodePoint(codePoint), length: hex[0].length }
      : null;
  }
  const decimal = NUMERIC_DECIMAL_ENTITY.exec(rest);
  if (decimal !== null) {
    const codePoint = Number.parseInt(decimal[1] as string, 10);
    return codePoint <= 0x10ffff
      ? { value: String.fromCodePoint(codePoint), length: decimal[0].length }
      : null;
  }
  const invisible = INVISIBLE_NAMED_ENTITY.exec(rest);
  if (invisible !== null) {
    return { value: "", length: invisible[0].length };
  }
  const space = SPACE_NAMED_ENTITY.exec(rest);
  if (space !== null) {
    return { value: " ", length: space[0].length };
  }
  return null;
}

function backtickRunLength(text: string, start: number): number {
  let length = 0;
  while (text[start + length] === "`") {
    length += 1;
  }
  return length;
}

function findClosingBackticks(text: string, start: number, length: number): number {
  let index = start;
  while (index < text.length) {
    if (text[index] !== "`") {
      index += 1;
      continue;
    }
    const run = backtickRunLength(text, index);
    if (run === length) {
      return index;
    }
    index += run;
  }
  return -1;
}

function findClosingBracket(text: string, start: number): number {
  let depth = 1;
  let index = start;
  while (index < text.length) {
    const char = text[index] as string;
    if (char === "\\" && isEscapable(text, index)) {
      index += 2;
      continue;
    }
    if (char === "`") {
      const run = backtickRunLength(text, index);
      const closing = findClosingBackticks(text, index + run, run);
      index = closing === -1 ? index + run : closing + run;
      continue;
    }
    if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
    index += 1;
  }
  return -1;
}

function findInlineLinkEnd(text: string, openParen: number): number {
  let index = openParen + 1;
  while (text[index] === " " || text[index] === "\t") {
    index += 1;
  }
  if (text[index] === "<") {
    index += 1;
    let closed = false;
    while (index < text.length) {
      const char = text[index] as string;
      if (char === "\\" && isEscapable(text, index)) {
        index += 2;
        continue;
      }
      if (char === ">") {
        closed = true;
        index += 1;
        break;
      }
      if (char === "<") {
        return -1;
      }
      index += 1;
    }
    if (!closed) {
      return -1;
    }
  } else {
    let depth = 0;
    while (index < text.length) {
      const char = text[index] as string;
      if (char === "\\" && isEscapable(text, index)) {
        index += 2;
        continue;
      }
      if (char === " " || char === "\t" || char === "<") {
        break;
      }
      if (char === "(") {
        depth += 1;
      } else if (char === ")") {
        if (depth === 0) {
          break;
        }
        depth -= 1;
      }
      index += 1;
    }
    if (depth !== 0) {
      return -1;
    }
  }
  const hadSpace = text[index] === " " || text[index] === "\t";
  while (text[index] === " " || text[index] === "\t") {
    index += 1;
  }
  if (hadSpace && (text[index] === '"' || text[index] === "'" || text[index] === "(")) {
    const close = text[index] === "(" ? ")" : (text[index] as string);
    index += 1;
    let closed = false;
    while (index < text.length) {
      const char = text[index] as string;
      if (char === "\\" && isEscapable(text, index)) {
        index += 2;
        continue;
      }
      if (char === close) {
        closed = true;
        index += 1;
        break;
      }
      if (close === ")" && char === "(") {
        return -1;
      }
      index += 1;
    }
    if (!closed) {
      return -1;
    }
    while (text[index] === " " || text[index] === "\t") {
      index += 1;
    }
  }
  return text[index] === ")" ? index : -1;
}

interface LinkLike {
  inner: string;
  end: number;
}

function parseLinkLike(text: string, openBracket: number): LinkLike | null {
  const closeBracket = findClosingBracket(text, openBracket + 1);
  if (closeBracket === -1) {
    return null;
  }
  const inner = text.slice(openBracket + 1, closeBracket);
  const afterBracket = closeBracket + 1;
  if (text[afterBracket] === "(") {
    const closeParen = findInlineLinkEnd(text, afterBracket);
    if (closeParen === -1) {
      return null;
    }
    return { inner, end: closeParen + 1 };
  }
  if (text[afterBracket] === "[") {
    const closeLabel = findClosingBracket(text, afterBracket + 1);
    if (closeLabel === -1) {
      return null;
    }
    return { inner, end: closeLabel + 1 };
  }
  return { inner, end: afterBracket };
}

function extractInlineText(text: string): string {
  let result = "";
  const pending: string[] = [text];
  while (pending.length > 0) {
    const current = pending.pop() as string;
    let index = 0;
    while (index < current.length) {
      const char = current[index] as string;
      if (char === "\\" && isEscapable(current, index)) {
        result += current[index + 1] as string;
        index += 2;
        continue;
      }
      if (char === "&") {
        const entity = decodeEntityAt(current, index);
        if (entity !== null) {
          result += entity.value;
          index += entity.length;
          continue;
        }
      }
      if (char === "`") {
        const run = backtickRunLength(current, index);
        const closing = findClosingBackticks(current, index + run, run);
        if (closing === -1) {
          result += current.slice(index, index + run);
          index += run;
        } else {
          result += current.slice(index + run, closing);
          index = closing + run;
        }
        continue;
      }
      if (char === "!" && current[index + 1] === "[") {
        const image = parseLinkLike(current, index + 1);
        if (image !== null) {
          index = image.end;
          continue;
        }
      }
      if (char === "[") {
        const link = parseLinkLike(current, index);
        if (link !== null) {
          const rest = current.slice(link.end);
          if (rest.length > 0) {
            pending.push(rest);
          }
          if (link.inner.length > 0) {
            pending.push(link.inner);
          }
          index = current.length;
          continue;
        }
      }
      result += char;
      index += 1;
    }
  }
  return result;
}

function normalizeHeadingTitle(title: string): string {
  return extractInlineText(title)
    .replace(/[`*_~]/g, "")
    .replace(INVISIBLE_CHARACTER, "")
    .replace(BRAILLE_BLANK, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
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
    const quote = /^[ \t]*>[ \t]?/.exec(rest);
    if (quote !== null) {
      rest = rest.slice(quote[0].length);
      continue;
    }
    const list = /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(rest);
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
    if (FOOTNOTE_DEFINITION.test(stripped)) {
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
