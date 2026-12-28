import {
  createDefaultConfig,
  parseConfig,
  serializeConfig,
  validateChecks,
  type Check,
  type CheckInput,
  type LoomCodeConfig,
} from "../core/config.ts";
import { isGitHubRemoteUrl } from "../core/github-remote.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";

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

  const root = await git.getRepositoryRoot(cwd);
  if (root === null) {
    return {
      ok: false,
      message:
        "Not a Git repository (or any parent directory). Run /loomcode:init inside a Git repository.",
    };
  }

  const remoteUrls = await git.getRemoteUrls(root);
  if (!remoteUrls.some(isGitHubRemoteUrl)) {
    return {
      ok: false,
      message:
        "No GitHub remote found. LoomCode requires a Git repository with a GitHub remote (for example origin).",
    };
  }

  const validated = validateChecks(options.checks ?? []);
  if (!validated.ok) {
    return { ok: false, message: `Invalid check configuration: ${validated.error}` };
  }
  const incomingChecks = validated.checks;

  const configPath = `${root}/${CONFIG_FILE}`;
  let existingConfig: LoomCodeConfig | null = null;
  if (await fs.exists(configPath)) {
    const parsed = parseConfig(await fs.readFile(configPath));
    if (!parsed.ok) {
      return { ok: false, message: `Existing ${CONFIG_FILE} is invalid: ${parsed.error}` };
    }
    existingConfig = parsed.config;
  }

  if (existingConfig !== null && incomingChecks.length > 0 && existingConfig.checks.length > 0) {
    return {
      ok: false,
      message: `Existing ${CONFIG_FILE} already has checks; init will not replace existing checks.`,
    };
  }

  const created: string[] = [];
  const preserved: string[] = [];
  const updated: string[] = [];
  const recordedChecks: Check[] = [];

  if (existingConfig === null) {
    const config = { ...createDefaultConfig(), checks: incomingChecks };
    await fs.writeFile(configPath, serializeConfig(config));
    created.push(CONFIG_FILE);
    recordedChecks.push(...incomingChecks);
  } else if (incomingChecks.length > 0) {
    await fs.writeFile(configPath, serializeConfig({ ...existingConfig, checks: incomingChecks }));
    updated.push(CONFIG_FILE);
    recordedChecks.push(...incomingChecks);
  } else {
    preserved.push(CONFIG_FILE);
  }

  const directories: Array<[string, string]> = [
    [STATE_DIR, ".loomcode/"],
    [EVIDENCE_DIR, ".loomcode/evidence/"],
  ];
  for (const [relativePath, label] of directories) {
    const path = `${root}/${relativePath}`;
    if (await fs.exists(path)) {
      preserved.push(label);
    } else {
      await fs.mkdir(path);
      created.push(label);
    }
  }

  const gitignorePath = `${root}/${GITIGNORE_FILE}`;
  const gitignoreExists = await fs.exists(gitignorePath);
  const gitignore = gitignoreExists ? await fs.readFile(gitignorePath) : "";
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
}
