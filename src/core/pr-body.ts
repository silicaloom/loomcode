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

type SectionKey = "implementation" | "acceptance";

const REQUIRED_SECTIONS: readonly { key: SectionKey; title: string }[] = [
  { key: "implementation", title: "Implementation notes" },
  { key: "acceptance", title: "Acceptance criteria mapping" },
];
const SECTION_BY_HEADING = new Map<string, SectionKey>([
  ["## Implementation notes", "implementation"],
  ["## Acceptance criteria mapping", "acceptance"],
]);
const GENERATED_SECTION = "Verification evidence";
const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029]/gu;
const INLINE_ESCAPE = /[\\`*_[\]<>#|~!&]/g;
const FENCE_OPENING = /^(`{3,}|~{3,})(.*)$/;
const FENCE_INFO = /^[A-Za-z0-9_+.-]*$/;
const BULLET_ITEM = /^([-*+])[ \t]+(.*)$/;
const ORDERED_ITEM = /^(\d{1,9})[.)][ \t]+(.*)$/;
const ORDERED_START = /^(\d{1,9})([.)])/;

interface ListItem {
  ordered: boolean;
  number: number;
  text: string;
}

type NotesBlock =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "list"; ordered: boolean; items: ListItem[] }
  | { kind: "code"; info: string; lines: string[] };

interface ParsedNotes {
  implementation: NotesBlock[];
  acceptance: NotesBlock[];
}

type ParseNotesResult = { ok: true; sections: ParsedNotes } | { ok: false; error: string };

function normalizeNotes(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length > 0 && (lines[0] as string).trim().length === 0) {
    lines.shift();
  }
  while (lines.length > 0 && (lines[lines.length - 1] as string).trim().length === 0) {
    lines.pop();
  }
  if (lines.length > 0) {
    lines[0] = (lines[0] as string).replace(/^([ \t]*)\ufeff+/, "$1");
  }
  return lines.join("\n");
}

function parseFenceOpening(
  trimmed: string,
): { char: "`" | "~"; length: number; info: string } | null {
  const match = FENCE_OPENING.exec(trimmed);
  if (match === null) {
    return null;
  }
  const marker = match[1] as string;
  return {
    char: marker[0] as "`" | "~",
    length: marker.length,
    info: (match[2] ?? "").trim(),
  };
}

function isClosingFence(trimmed: string, fence: { char: "`" | "~"; length: number }): boolean {
  const match = /^(`{3,}|~{3,})$/.exec(trimmed);
  if (match === null) {
    return false;
  }
  const marker = match[1] as string;
  return marker[0] === fence.char && marker.length >= fence.length;
}

function parseListLine(trimmed: string): ListItem | null {
  const bullet = BULLET_ITEM.exec(trimmed);
  if (bullet !== null) {
    return { ordered: false, number: 0, text: (bullet[2] as string).trim() };
  }
  const ordered = ORDERED_ITEM.exec(trimmed);
  if (ordered !== null) {
    return {
      ordered: true,
      number: Number.parseInt(ordered[1] as string, 10),
      text: (ordered[2] as string).trim(),
    };
  }
  return null;
}

function parseNotes(normalized: string): ParseNotesResult {
  const sections: ParsedNotes = { implementation: [], acceptance: [] };
  const seen = new Set<SectionKey>();
  const lines = normalized.length === 0 ? [] : normalized.split("\n");
  let current: SectionKey | null = null;
  let fence: {
    char: "`" | "~";
    length: number;
    info: string;
    section: SectionKey;
    lines: string[];
  } | null = null;
  let blankSinceLastBlock = true;

  for (const line of lines) {
    const trimmed = line.trim();
    if (fence !== null) {
      if (isClosingFence(trimmed, fence)) {
        sections[fence.section].push({
          kind: "code",
          info: fence.info,
          lines: fence.lines,
        });
        fence = null;
        blankSinceLastBlock = false;
      } else {
        fence.lines.push(line);
      }
      continue;
    }

    const headingKey = SECTION_BY_HEADING.get(trimmed);
    if (headingKey !== undefined) {
      if (seen.has(headingKey)) {
        const title = REQUIRED_SECTIONS.find((section) => section.key === headingKey)?.title;
        return {
          ok: false,
          error: `Notes must contain only one '## ${title}' section.`,
        };
      }
      seen.add(headingKey);
      current = headingKey;
      blankSinceLastBlock = true;
      continue;
    }

    const opening = parseFenceOpening(trimmed);
    if (opening !== null) {
      if (current === null) {
        return {
          ok: false,
          error:
            "Notes must start with '## Implementation notes' or '## Acceptance criteria mapping'.",
        };
      }
      if (!FENCE_INFO.test(opening.info)) {
        return {
          ok: false,
          error:
            "Notes contain an invalid fenced code block: the info string must be a simple language identifier.",
        };
      }
      fence = {
        char: opening.char,
        length: opening.length,
        info: opening.info,
        section: current,
        lines: [],
      };
      continue;
    }

    if (current === null) {
      if (trimmed.length === 0) {
        continue;
      }
      return {
        ok: false,
        error:
          "Notes must start with '## Implementation notes' or '## Acceptance criteria mapping'.",
      };
    }

    const blocks = sections[current];
    if (trimmed.length === 0) {
      blankSinceLastBlock = true;
      continue;
    }

    const item = parseListLine(trimmed);
    if (item !== null) {
      const last = blocks[blocks.length - 1];
      if (!blankSinceLastBlock && last?.kind === "list" && last.ordered === item.ordered) {
        last.items.push(item);
      } else {
        blocks.push({ kind: "list", ordered: item.ordered, items: [item] });
      }
      blankSinceLastBlock = false;
      continue;
    }

    const last = blocks[blocks.length - 1];
    if (!blankSinceLastBlock && last?.kind === "list" && /^[ \t]+/.test(line)) {
      const lastItem = last.items[last.items.length - 1] as ListItem;
      lastItem.text = `${lastItem.text} ${trimmed}`;
    } else if (!blankSinceLastBlock && last?.kind === "paragraph") {
      last.lines.push(trimmed);
    } else {
      blocks.push({ kind: "paragraph", lines: [trimmed] });
    }
    blankSinceLastBlock = false;
  }

  if (fence !== null) {
    return {
      ok: false,
      error:
        "Notes contain an unclosed fenced code block; close it so the generated verification evidence section renders.",
    };
  }

  for (const required of REQUIRED_SECTIONS) {
    if (!seen.has(required.key)) {
      return {
        ok: false,
        error: `Notes must contain a top-level '## ${required.title}' section.`,
      };
    }
    if (sections[required.key].length === 0) {
      return {
        ok: false,
        error: `Notes section '${required.title}' must not be empty.`,
      };
    }
  }

  return { ok: true, sections };
}

function escapeInlineText(text: string): string {
  return text.replace(INLINE_ESCAPE, "\\$&");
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

function maxBacktickRun(text: string): number {
  let max = 0;
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "`") {
      index += 1;
      continue;
    }
    const run = backtickRunLength(text, index);
    if (run > max) {
      max = run;
    }
    index += run;
  }
  return max;
}

function decodeCodeSpan(raw: string): string {
  if (raw.length >= 2 && raw.startsWith(" ") && raw.endsWith(" ") && !/^ +$/.test(raw)) {
    return raw.slice(1, -1);
  }
  return raw;
}

function renderCodeSpan(content: string): string {
  const delimiter = "`".repeat(maxBacktickRun(content) + 1);
  const allSpaces = /^ *$/.test(content);
  const needsPadding =
    !allSpaces &&
    (content.startsWith("`") ||
      content.endsWith("`") ||
      content.startsWith(" ") ||
      content.endsWith(" "));
  const body = needsPadding ? ` ${content} ` : content;
  return `${delimiter}${body}${delimiter}`;
}

function renderInline(text: string): string {
  let result = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] === "`") {
      const run = backtickRunLength(text, index);
      const closing = findClosingBackticks(text, index + run, run);
      if (closing !== -1) {
        result += renderCodeSpan(decodeCodeSpan(text.slice(index + run, closing)));
        index = closing + run;
        continue;
      }
      result += "\\`".repeat(run);
      index += run;
      continue;
    }
    let next = index;
    while (next < text.length && text[next] !== "`") {
      next += 1;
    }
    result += escapeInlineText(text.slice(index, next));
    index = next;
  }
  return result;
}

function escapeBlockStart(rendered: string): string {
  if (rendered.startsWith("-") || rendered.startsWith("+") || rendered.startsWith("=")) {
    return `\\${rendered}`;
  }
  const ordered = ORDERED_START.exec(rendered);
  if (ordered !== null) {
    return `${ordered[1]}\\${ordered[2]}${rendered.slice(ordered[0].length)}`;
  }
  return rendered;
}

function renderBlock(block: NotesBlock): string {
  if (block.kind === "paragraph") {
    return block.lines.map((line) => escapeBlockStart(renderInline(line))).join("\n");
  }
  if (block.kind === "list") {
    return block.items
      .map((item) => {
        const marker = item.ordered ? `${item.number}. ` : "- ";
        return `${marker}${escapeBlockStart(renderInline(item.text))}`;
      })
      .join("\n");
  }
  const maxRun = block.lines.reduce((max, line) => Math.max(max, maxBacktickRun(line)), 0);
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  const opening = block.info.length > 0 ? `${fence}${block.info}` : fence;
  return [opening, ...block.lines, fence].join("\n");
}

function renderSection(blocks: readonly NotesBlock[]): string {
  return blocks.map(renderBlock).join("\n\n");
}

export function validatePrNotes(notes: string): ValidatePrNotesResult {
  const normalized = normalizeNotes(notes);
  const parsed = parseNotes(normalized);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  return { ok: true, notes: normalized };
}

export interface RenderStoryPullRequestBodyInput {
  notes: string;
  evidence: VerificationEvidence;
}

function escapeEvidenceInline(text: string): string {
  return text.replace(CONTROL_CHARACTER, " ").trim().replace(INLINE_ESCAPE, "\\$&");
}

function renderEvidenceCode(value: string): string {
  return renderCodeSpan(value.replace(CONTROL_CHARACTER, " "));
}

export function renderStoryPullRequestBody(input: RenderStoryPullRequestBodyInput): string {
  const normalized = normalizeNotes(input.notes);
  const parsed = parseNotes(normalized);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  const lines = [
    "## Implementation notes",
    "",
    renderSection(parsed.sections.implementation),
    "",
    "## Acceptance criteria mapping",
    "",
    renderSection(parsed.sections.acceptance),
    "",
    `## ${GENERATED_SECTION}`,
    "",
    `- Commit: ${renderEvidenceCode(input.evidence.commit)}`,
    `- Config hash: ${renderEvidenceCode(input.evidence.configHash)}`,
    "- Checks:",
    ...input.evidence.checks.map(
      (check) =>
        `  - ${escapeBlockStart(escapeEvidenceInline(check.name))} (${escapeEvidenceInline(check.kind)}): ${formatCheckStatus(check)}`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}
