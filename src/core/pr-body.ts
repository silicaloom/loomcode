import type { VerificationEvidence } from "./evidence.ts";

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

function normalizeNotes(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""));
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

function headingsOf(lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: string | null = null;
  for (const [lineIndex, line] of lines.entries()) {
    const fenceMatch = /^\s{0,3}(```+|~~~+)/.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] as string;
      if (fence === null) {
        fence = marker;
      } else if (marker.startsWith(fence)) {
        fence = null;
      }
      continue;
    }
    if (fence !== null) {
      continue;
    }
    const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (match === null) {
      continue;
    }
    headings.push({
      lineIndex,
      level: (match[1] as string).length,
      title: (match[2] as string).trim(),
    });
  }
  return headings;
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
  const headings = headingsOf(lines);

  for (const heading of headings) {
    if (heading.level <= 2 && heading.title.toLowerCase() === GENERATED_SECTION.toLowerCase()) {
      return {
        ok: false,
        error: `Notes must not contain a '## ${GENERATED_SECTION}' section; it is generated from verification evidence.`,
      };
    }
  }

  for (const required of REQUIRED_SECTIONS) {
    const heading = headings.find(
      (candidate) => candidate.level === 2 && candidate.title === required,
    );
    if (heading === undefined) {
      return {
        ok: false,
        error: `Notes must contain a '## ${required}' section.`,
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

function checkStatus(exitCode: number | null): string {
  return exitCode === null ? "terminated by signal" : `exit ${exitCode}`;
}

export interface RenderStoryPullRequestBodyInput {
  notes: string;
  evidence: VerificationEvidence;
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
      (check) => `  - ${check.name} (${check.kind}): ${checkStatus(check.exitCode)}`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}
