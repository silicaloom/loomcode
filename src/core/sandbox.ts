import { isAbsolute, resolve, sep } from "node:path";

import { SandboxError } from "./errors.ts";

export const SANDBOX_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "CI",
  "NO_COLOR",
] as const;

export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
export const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const MAX_TIMEOUT_MS = 3_600_000;

export const DEFAULT_MAC_CREDENTIAL_TOOLS = [
  "/usr/bin/security",
  "/usr/bin/security-find-generic-password",
  "/usr/bin/security-find-certificates",
] as const;

export const DEFAULT_MAC_MACH_SERVICES = [
  "com.apple.securityd",
  "com.apple.SecurityServer",
  "com.apple.security.agent",
  "com.apple.securityd.xpc",
  "com.apple.securityd.system",
] as const;

export const DEFAULT_LINUX_CREDENTIAL_TOOLS = [
  "/usr/bin/secret-tool",
  "/usr/bin/gpg",
  "/usr/bin/gpg2",
  "/usr/bin/pass",
  "/usr/bin/op",
  "/usr/bin/bw",
  "/usr/bin/keepassxc-cli",
  "/usr/bin/kwallet-query",
  "/usr/bin/keyring",
] as const;

export interface SandboxRunRequestInput {
  argv: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface NormalizedSandboxRequest {
  argv: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
}

export interface MacSandboxProfileOptions {
  protectedPaths: string[];
  credentialTools?: string[];
  machServices?: string[];
}

export interface LinuxSandboxArgsOptions {
  cwd: string;
  sandboxHome: string;
  protectedPaths: string[];
  protectedFiles?: string[];
  baseTmpfsPaths?: string[];
  argv: string[];
  uid?: number;
  credentialTools?: string[];
}

const REDACTED = "[REDACTED]";
const SECRET_KEY_PATTERN = "(?:[A-Z][A-Z0-9_]*_)?(?:TOKEN|API_KEY|SECRET|PASSWORD)";
const SECRET_ASSIGNMENT_PATTERN = new RegExp(
  `(["']?\\b${SECRET_KEY_PATTERN}\\b["']?\\s*[:=]\\s*)(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"'\`,;]+)`,
  "gi",
);
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const GITHUB_TOKEN_PATTERN = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]+/g;
const GITHUB_PAT_PATTERN = /\bgithub_pat_[A-Za-z0-9_]+/g;
const SK_KEY_PATTERN = /\bsk-[A-Za-z0-9_-]{4,}/g;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const CHECK_NAME_PATTERN = /^[a-z0-9-]+$/;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const REQUEST_KEYS = new Set(["argv", "cwd", "timeoutMs", "maxOutputBytes", "signal"]);

function sandboxError(path: string, message: string): SandboxError {
  return new SandboxError(message, {
    path,
    nextAction: "Fix the sandbox request or platform configuration and retry verification.",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) as number;
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isSignalLike(value: unknown): value is AbortSignal {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<AbortSignal>;
  return (
    typeof candidate.aborted === "boolean" &&
    typeof candidate.addEventListener === "function" &&
    typeof candidate.removeEventListener === "function"
  );
}

export function redactSecrets(input: string): string {
  let redacted = input.replace(SECRET_ASSIGNMENT_PATTERN, (match, prefix: string) => {
    const value = match.slice(prefix.length);
    const first = value[0];
    if ((first === '"' || first === "'") && value.endsWith(first)) {
      return `${prefix}${first}${REDACTED}${first}`;
    }
    return `${prefix}${REDACTED}`;
  });
  redacted = redacted.replace(BEARER_PATTERN, `Bearer ${REDACTED}`);
  redacted = redacted.replace(GITHUB_TOKEN_PATTERN, REDACTED);
  redacted = redacted.replace(GITHUB_PAT_PATTERN, REDACTED);
  redacted = redacted.replace(SK_KEY_PATTERN, REDACTED);
  return redacted;
}

export interface OutputSummaryInput {
  output: string;
  timedOut: boolean;
  aborted: boolean;
  signal: string | null;
  truncated: boolean;
  maxOutputBytes: number;
}

export function summarizeSandboxOutput(input: OutputSummaryInput): string {
  const redacted = redactSecrets(input.output);
  const candidates: string[] = [];
  if (input.timedOut && !redacted.includes("[timed out]")) {
    candidates.push("[timed out]");
  }
  if (input.aborted && !redacted.includes("[aborted]")) {
    candidates.push("[aborted]");
  }
  if (input.signal !== null && !redacted.includes(`[signal ${input.signal}]`)) {
    candidates.push(`[signal ${input.signal}]`);
  }
  if (input.truncated && !redacted.includes("[truncated]")) {
    candidates.push("[truncated]");
  }
  if (candidates.length === 0) {
    return redacted.slice(0, input.maxOutputBytes);
  }
  let markerText = "";
  for (const candidate of candidates) {
    const next = markerText.length === 0 ? candidate : `${markerText} ${candidate}`;
    if (next.length <= input.maxOutputBytes) {
      markerText = next;
    }
  }
  if (markerText.length === 0) {
    return candidates[0].slice(0, input.maxOutputBytes);
  }
  if (redacted.length === 0) {
    return markerText;
  }
  if (redacted.length + 1 + markerText.length <= input.maxOutputBytes) {
    return `${redacted}\n${markerText}`;
  }
  const available = input.maxOutputBytes - markerText.length - 1;
  if (available <= 0) {
    return markerText;
  }
  return `${redacted.slice(0, available)} ${markerText}`;
}

function validateArgv(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw sandboxError(path, "argv must be a non-empty array of strings");
  }
  const argv: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (typeof entry !== "string" || entry.length === 0) {
      throw sandboxError(`${path}[${index}]`, "argv entries must be non-empty strings");
    }
    if (entry.includes("\0")) {
      throw sandboxError(`${path}[${index}]`, "argv entries must not contain NUL bytes");
    }
    argv.push(entry);
  }
  return argv;
}

function normalizeAbsolutePath(value: unknown, path: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    hasControlCharacters(value) ||
    !isAbsolute(value)
  ) {
    throw sandboxError(path, "must be a non-empty absolute path without control characters");
  }
  return resolve(value);
}

function normalizeOptionalPathList(value: unknown, path: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw sandboxError(path, "must be an array of absolute paths");
  }
  const seen = new Set<string>();
  const paths: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const normalized = normalizeAbsolutePath(value[index], `${path}[${index}]`);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      paths.push(normalized);
    }
  }
  return paths;
}

function normalizeProtectedPaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw sandboxError("sandbox.protectedPaths", "protectedPaths must be a non-empty array");
  }
  return normalizeOptionalPathList(value, "sandbox.protectedPaths");
}

function normalizeCredentialTools(value: unknown, path: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw sandboxError(path, "must be an array of absolute paths");
  }
  const seen = new Set<string>();
  const tools: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const normalized = normalizeAbsolutePath(value[index], `${path}[${index}]`);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      tools.push(normalized);
    }
  }
  return tools;
}

function normalizeMachServices(value: unknown): string[] {
  if (value === undefined) {
    return [...DEFAULT_MAC_MACH_SERVICES];
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw sandboxError("sandbox.machServices", "machServices must be a non-empty array");
  }
  const services: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (
      typeof entry !== "string" ||
      entry.length === 0 ||
      hasControlCharacters(entry) ||
      /\s/.test(entry)
    ) {
      throw sandboxError(
        `sandbox.machServices[${index}]`,
        "mach service names must be non-empty strings without whitespace or control characters",
      );
    }
    services.push(entry);
  }
  return services;
}

function schemeString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function validateSandboxRequest(request: unknown): NormalizedSandboxRequest {
  if (!isRecord(request)) {
    throw sandboxError("sandbox.request", "request must be an object");
  }
  for (const key of Object.keys(request)) {
    if (!REQUEST_KEYS.has(key)) {
      throw sandboxError(
        `sandbox.request.${key}`,
        `unsupported field ${key}; sandbox requests cannot extend environment or shell mode`,
      );
    }
  }
  const argv = validateArgv(request.argv, "sandbox.request.argv");
  const cwd = normalizeAbsolutePath(request.cwd, "sandbox.request.cwd");
  if (
    typeof request.timeoutMs !== "number" ||
    !Number.isInteger(request.timeoutMs) ||
    request.timeoutMs < 1 ||
    request.timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw sandboxError(
      "sandbox.request.timeoutMs",
      `timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}`,
    );
  }
  let maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES;
  if (request.maxOutputBytes !== undefined) {
    if (
      typeof request.maxOutputBytes !== "number" ||
      !Number.isInteger(request.maxOutputBytes) ||
      request.maxOutputBytes < 1 ||
      request.maxOutputBytes > MAX_OUTPUT_BYTES
    ) {
      throw sandboxError(
        "sandbox.request.maxOutputBytes",
        `maxOutputBytes must be an integer between 1 and ${MAX_OUTPUT_BYTES}`,
      );
    }
    maxOutputBytes = request.maxOutputBytes;
  }
  if (request.signal !== undefined && !isSignalLike(request.signal)) {
    throw sandboxError("sandbox.request.signal", "signal must be an AbortSignal");
  }
  const normalized: NormalizedSandboxRequest = {
    argv,
    cwd,
    timeoutMs: request.timeoutMs,
    maxOutputBytes,
  };
  if (request.signal !== undefined) {
    normalized.signal = request.signal;
  }
  return normalized;
}

export function buildSandboxEnvironment(
  baseEnv: Record<string, string | undefined>,
  sandboxHome: string,
): Record<string, string> {
  const home = normalizeAbsolutePath(sandboxHome, "sandbox.home");
  const env: Record<string, string> = {
    HOME: home,
    TMPDIR: home,
  };
  for (const key of SANDBOX_ENV_ALLOWLIST) {
    if (key === "HOME" || key === "TMPDIR") {
      continue;
    }
    const value = baseEnv[key];
    if (typeof value === "string") {
      env[key] = value;
    }
  }
  return env;
}

export function buildMacSandboxProfile(options: MacSandboxProfileOptions): string {
  if (!isRecord(options)) {
    throw sandboxError("sandbox.profile", "profile options must be an object");
  }
  const protectedPaths = normalizeProtectedPaths(options.protectedPaths);
  const credentialTools =
    options.credentialTools === undefined
      ? [...DEFAULT_MAC_CREDENTIAL_TOOLS]
      : normalizeCredentialTools(options.credentialTools, "sandbox.credentialTools");
  if (credentialTools.length === 0) {
    throw sandboxError("sandbox.credentialTools", "credentialTools must not be empty");
  }
  const machServices = normalizeMachServices(options.machServices);
  const lines = ["(version 1)", "(allow default)", "(deny network*)"];
  for (const path of protectedPaths) {
    const quoted = schemeString(path);
    lines.push(`(deny file-read* file-write* (literal ${quoted}) (subpath ${quoted}))`);
  }
  lines.push(
    `(deny mach-lookup ${machServices.map((service) => `(global-name ${schemeString(service)})`).join(" ")})`,
  );
  lines.push(
    `(deny process-exec ${credentialTools.map((tool) => `(literal ${schemeString(tool)})`).join(" ")})`,
  );
  return lines.join("\n");
}

function isUnderBasePath(candidate: string, base: string): boolean {
  return candidate === base || candidate.startsWith(`${base}${sep}`);
}

function collectBindParentDirs(targets: string[], baseTmpfsPaths: string[]): string[] {
  const dirs = new Set<string>();
  for (const target of targets) {
    let base: string | undefined;
    for (const candidate of baseTmpfsPaths) {
      if (target.startsWith(`${candidate}${sep}`)) {
        if (base === undefined || candidate.length > base.length) {
          base = candidate;
        }
      }
    }
    if (base === undefined) {
      continue;
    }
    const segments = target
      .slice(base.length + 1)
      .split(sep)
      .filter(Boolean);
    let current = base;
    for (const segment of segments) {
      current = `${current}${sep}${segment}`;
      dirs.add(current);
    }
  }
  return [...dirs].sort((left, right) => {
    const leftDepth = left.split(sep).filter(Boolean).length;
    const rightDepth = right.split(sep).filter(Boolean).length;
    if (leftDepth !== rightDepth) {
      return leftDepth - rightDepth;
    }
    return left.localeCompare(right);
  });
}

export function buildLinuxSandboxArgs(options: LinuxSandboxArgsOptions): string[] {
  if (!isRecord(options)) {
    throw sandboxError("sandbox.linux", "Linux sandbox options must be an object");
  }
  const cwd = normalizeAbsolutePath(options.cwd, "sandbox.linux.cwd");
  const sandboxHome = normalizeAbsolutePath(options.sandboxHome, "sandbox.linux.sandboxHome");
  const protectedPaths = normalizeOptionalPathList(
    options.protectedPaths,
    "sandbox.linux.protectedPaths",
  );
  const protectedFiles = normalizeOptionalPathList(
    options.protectedFiles,
    "sandbox.linux.protectedFiles",
  );
  const argv = validateArgv(options.argv, "sandbox.linux.argv");
  const credentialTools = normalizeCredentialTools(
    options.credentialTools,
    "sandbox.linux.credentialTools",
  );
  const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
  if (!Number.isInteger(uid) || uid < 0) {
    throw sandboxError("sandbox.linux.uid", "uid must be a non-negative integer");
  }

  const baseTmpfsPaths =
    options.baseTmpfsPaths === undefined
      ? ["/tmp", "/home", `/run/user/${uid}`, "/run/dbus"]
      : normalizeOptionalPathList(options.baseTmpfsPaths, "sandbox.linux.baseTmpfsPaths");
  const args = [
    "--die-with-parent",
    "--unshare-net",
    "--new-session",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
  ];
  for (const basePath of baseTmpfsPaths) {
    args.push("--tmpfs", basePath);
  }
  const rebindTargets = [cwd, sandboxHome];
  const deferredProtectedDirs: string[] = [];
  const deferredProtectedFiles: string[] = [];
  for (const path of protectedPaths) {
    if (rebindTargets.some((target) => isUnderBasePath(path, target))) {
      deferredProtectedDirs.push(path);
    } else if (!baseTmpfsPaths.some((base) => isUnderBasePath(path, base))) {
      args.push("--tmpfs", path);
    }
  }
  for (const path of protectedFiles) {
    if (rebindTargets.some((target) => isUnderBasePath(path, target))) {
      deferredProtectedFiles.push(path);
    } else if (!baseTmpfsPaths.some((base) => isUnderBasePath(path, base))) {
      args.push("--ro-bind", "/dev/null", path);
    }
  }
  for (const dir of collectBindParentDirs(rebindTargets, baseTmpfsPaths)) {
    args.push("--dir", dir);
  }
  args.push("--bind", cwd, cwd, "--bind", sandboxHome, sandboxHome);
  for (const path of deferredProtectedDirs) {
    args.push("--tmpfs", path);
  }
  for (const path of deferredProtectedFiles) {
    args.push("--ro-bind", "/dev/null", path);
  }
  for (const tool of credentialTools) {
    if ([...protectedPaths, ...protectedFiles].some((path) => isUnderBasePath(tool, path))) {
      continue;
    }
    if (rebindTargets.some((target) => isUnderBasePath(tool, target))) {
      args.push("--ro-bind", "/dev/null", tool);
      continue;
    }
    if (baseTmpfsPaths.some((base) => isUnderBasePath(tool, base))) {
      continue;
    }
    args.push("--ro-bind", "/dev/null", tool);
  }
  args.push("--", ...argv);
  return args;
}

export function isValidGitSha(value: unknown): value is string {
  return typeof value === "string" && SHA_PATTERN.test(value);
}

export function isValidCheckName(value: unknown): value is string {
  return typeof value === "string" && CHECK_NAME_PATTERN.test(value);
}

export function isValidRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID_PATTERN.test(value);
}
