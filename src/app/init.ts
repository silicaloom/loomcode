import {
  createDefaultConfig,
  parseConfig,
  serializeConfig,
  validateChecks,
  type Check,
  type CheckInput,
  type LoomCodeConfig,
} from "../core/config.ts";
import type { FsEntryKind, FsPort } from "../ports/fs.ts";
import type { GitPort, GitRemote } from "../ports/git.ts";
import { selectGitHubRemote } from "./github-remote.ts";

export interface InitDeps {
  fs: FsPort;
  git: GitPort;
}

export interface InitOptions {
  checks?: CheckInput[];
}

export interface InitSuccess {
  ok: true;
  root: string;
  created: string[];
  preserved: string[];
  updated: string[];
  recordedChecks: Check[];
  gitignoreUpdated: boolean;
}

export interface InitFailure {
  ok: false;
  message: string;
}

export type InitResult = InitSuccess | InitFailure;

const CONFIG_FILE = "loomcode.config.json";
const STATE_DIR = ".loomcode";
const EVIDENCE_DIR = ".loomcode/evidence";
const GITIGNORE_FILE = ".gitignore";
const IGNORE_ENTRY = ".loomcode/";
const IGNORE_VARIANTS = new Set([".loomcode/", ".loomcode", "/.loomcode/", "/.loomcode"]);

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string): InitFailure {
  return { ok: false, message };
}

function isLoomcodeIgnored(gitignore: string): boolean {
  return gitignore.split(/\r?\n/).some((line) => IGNORE_VARIANTS.has(line.trim()));
}

function appendIgnoreEntry(gitignore: string): string {
  if (gitignore.length === 0) {
    return `${IGNORE_ENTRY}\n`;
  }
  const separator = gitignore.endsWith("\n") ? "" : "\n";
  return `${gitignore}${separator}${IGNORE_ENTRY}\n`;
}

export async function initProject(
  deps: InitDeps,
  cwd: string,
  options: InitOptions = {},
): Promise<InitResult> {
  const { fs, git } = deps;

  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      "Not a Git repository (or any parent directory). Run /loomcode:init inside a Git repository.",
    );
  }

  let remotes: GitRemote[];
  try {
    remotes = await git.getRemotes(root);
  } catch (error) {
    return fail(`Cannot read Git remotes: ${errorDetail(error)}`);
  }
  const selectedRemote = selectGitHubRemote(remotes);
  if (!selectedRemote.ok) {
    return fail(selectedRemote.message);
  }

  const validated = validateChecks(options.checks ?? []);
  if (!validated.ok) {
    return fail(`Invalid check configuration: ${validated.error}`);
  }
  const incomingChecks = validated.checks;

  const configPath = `${root}/${CONFIG_FILE}`;
  let existingConfig: LoomCodeConfig | null = null;
  try {
    const configKind = await fs.entryKind(configPath);
    if (configKind === "file") {
      const parsed = parseConfig(await fs.readFile(configPath));
      if (!parsed.ok) {
        return fail(`Existing ${CONFIG_FILE} is invalid: ${parsed.error}`);
      }
      existingConfig = parsed.config;
    } else if (configKind !== "missing") {
      return fail(`Existing ${CONFIG_FILE} must be a regular file (found ${configKind}).`);
    }
  } catch (error) {
    return fail(`Cannot inspect ${CONFIG_FILE}: ${errorDetail(error)}`);
  }

  if (existingConfig !== null && incomingChecks.length > 0 && existingConfig.checks.length > 0) {
    return fail(
      `Existing ${CONFIG_FILE} already has checks; init will not replace existing checks.`,
    );
  }

  let stateDirKind: FsEntryKind;
  let evidenceDirKind: FsEntryKind;
  try {
    stateDirKind = await fs.entryKind(`${root}/${STATE_DIR}`);
    if (stateDirKind !== "missing" && stateDirKind !== "directory") {
      return fail(`Invalid ${STATE_DIR}: expected a directory but found ${stateDirKind}.`);
    }
    evidenceDirKind =
      stateDirKind === "directory" ? await fs.entryKind(`${root}/${EVIDENCE_DIR}`) : "missing";
    if (evidenceDirKind !== "missing" && evidenceDirKind !== "directory") {
      return fail(`Invalid ${EVIDENCE_DIR}: expected a directory but found ${evidenceDirKind}.`);
    }
  } catch (error) {
    return fail(`Cannot inspect ${STATE_DIR} layout: ${errorDetail(error)}`);
  }

  const gitignorePath = `${root}/${GITIGNORE_FILE}`;
  let gitignoreKind: FsEntryKind;
  let gitignore = "";
  try {
    gitignoreKind = await fs.entryKind(gitignorePath);
    if (gitignoreKind !== "missing" && gitignoreKind !== "file") {
      return fail(`Invalid ${GITIGNORE_FILE}: expected a regular file but found ${gitignoreKind}.`);
    }
    if (gitignoreKind === "file") {
      gitignore = await fs.readFile(gitignorePath);
    }
  } catch (error) {
    return fail(`Cannot inspect ${GITIGNORE_FILE}: ${errorDetail(error)}`);
  }

  const created: string[] = [];
  const preserved: string[] = [];
  const updated: string[] = [];
  const recordedChecks: Check[] = [];

  try {
    if (existingConfig === null) {
      const config = { ...createDefaultConfig(), checks: incomingChecks };
      await fs.writeFile(configPath, serializeConfig(config));
      created.push(CONFIG_FILE);
      recordedChecks.push(...incomingChecks);
    } else if (incomingChecks.length > 0) {
      await fs.writeFile(
        configPath,
        serializeConfig({ ...existingConfig, checks: incomingChecks }),
      );
      updated.push(CONFIG_FILE);
      recordedChecks.push(...incomingChecks);
    } else {
      preserved.push(CONFIG_FILE);
    }

    const directories: Array<[string, string, FsEntryKind]> = [
      [STATE_DIR, ".loomcode/", stateDirKind],
      [EVIDENCE_DIR, ".loomcode/evidence/", evidenceDirKind],
    ];
    for (const [relativePath, label, kind] of directories) {
      if (kind === "directory") {
        preserved.push(label);
      } else {
        await fs.mkdir(`${root}/${relativePath}`);
        created.push(label);
      }
    }

    let gitignoreUpdated = false;
    if (!isLoomcodeIgnored(gitignore)) {
      await fs.writeFile(gitignorePath, appendIgnoreEntry(gitignore));
      gitignoreUpdated = true;
    }

    return {
      ok: true,
      root,
      created,
      preserved,
      updated,
      recordedChecks,
      gitignoreUpdated,
    };
  } catch (error) {
    return fail(`Failed to initialize LoomCode layout: ${errorDetail(error)}`);
  }
}
