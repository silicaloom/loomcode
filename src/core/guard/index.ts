import { parseShellCommand, type ShellToken } from "./shell.ts";

export type GuardDecision =
  | { readonly decision: "allow" }
  | { readonly decision: "deny"; readonly reason: string };

export type ShellEvaluation =
  | GuardDecision
  | { readonly decision: "needs-branch"; readonly reasonIfMain: string };

export interface ShellToolCall {
  readonly kind: "shell";
  readonly command: string;
  readonly cwd?: string;
}

export type ToolCall = ShellToolCall;

export interface GuardContext {
  readonly currentBranch?: string;
}

const SHELL_EXECUTABLES = new Set(["sh", "bash", "zsh"]);

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--exec-path",
  "--config-env",
]);

const PUSH_VALUE_FLAGS = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

function isMainRef(ref: string): boolean {
  return ref === "main" || ref === "refs/heads/main";
}

function deny(reason: string): GuardDecision {
  return { decision: "deny", reason };
}

function needsBranch(reasonIfMain: string): ShellEvaluation {
  return { decision: "needs-branch", reasonIfMain };
}

function parseGitInvocation(
  args: readonly ShellToken[],
):
  | { readonly subcommand: string; readonly subArgs: readonly ShellToken[] }
  | undefined {
  let i = 0;
  while (i < args.length) {
    const val = args[i].value;
    if (val === "--") {
      i += 1;
      break;
    }
    if (GIT_GLOBAL_VALUE_FLAGS.has(val)) {
      i += 2;
      continue;
    }
    if (
      val.startsWith("--git-dir=") ||
      val.startsWith("--work-tree=") ||
      val.startsWith("--namespace=") ||
      val.startsWith("--super-prefix=") ||
      val.startsWith("--exec-path=") ||
      val.startsWith("--config-env=")
    ) {
      i += 1;
      continue;
    }
    if (val.startsWith("-") && val !== "-") {
      i += 1;
      continue;
    }
    break;
  }

  if (i >= args.length) return undefined;
  return { subcommand: args[i].value, subArgs: args.slice(i + 1) };
}

function resolveBranchSwitch(
  subcommand: "checkout" | "switch",
  subArgs: readonly ShellToken[],
): string | undefined {
  for (let i = 0; i < subArgs.length; i++) {
    const val = subArgs[i].value;
    if (
      val === "-b" ||
      val === "-B" ||
      val === "-c" ||
      val === "-C" ||
      val === "--create"
    ) {
      return subArgs[i + 1]?.value;
    }
    if (val === "--") {
      return subcommand === "switch" ? subArgs[i + 1]?.value : undefined;
    }
    if (val.startsWith("-")) continue;
    if (subcommand === "checkout" && subArgs[i + 1]?.value === "--") {
      return undefined;
    }
    return val;
  }
  return undefined;
}

function evaluatePush(
  subArgs: readonly ShellToken[],
  effectiveBranch: string | undefined,
): ShellEvaluation {
  let isDelete = false;
  const positionals: ShellToken[] = [];

  for (let i = 0; i < subArgs.length; i++) {
    const tok = subArgs[i];
    const val = tok.value;
    if (val === "--") {
      positionals.push(...subArgs.slice(i + 1));
      break;
    }
    if (val === "--all" || val === "--mirror") {
      return deny(`Direct git push with ${val} can mutate main.`);
    }
    if (val === "--delete" || val === "-d") {
      isDelete = true;
      continue;
    }
    if (PUSH_VALUE_FLAGS.has(val)) {
      i += 1;
      continue;
    }
    if (val.startsWith("-")) {
      continue;
    }
    positionals.push(tok);
  }

  const refspecs = positionals.slice(1);
  if (refspecs.length === 0) {
    if (effectiveBranch === undefined) {
      return needsBranch("Direct push on main is blocked.");
    }
    return isMainRef(effectiveBranch)
      ? deny("Direct push while on main is blocked.")
      : { decision: "allow" };
  }

  let dependsOnHead = false;
  for (const refTok of refspecs) {
    if (refTok.hasExpansion) {
      return deny(
        `Dynamic refspec "${refTok.value}" cannot be proven safe against mutating main.`,
      );
    }
    const stripped = refTok.value.startsWith("+")
      ? refTok.value.slice(1)
      : refTok.value;
    const colon = stripped.indexOf(":");
    const target = colon === -1 ? stripped : stripped.slice(colon + 1);

    if (isMainRef(target)) {
      return deny(
        isDelete
          ? "Deleting main on the remote is blocked."
          : "Direct push targeting main is blocked.",
      );
    }
    if (target === "HEAD") {
      dependsOnHead = true;
    }
  }

  if (dependsOnHead) {
    if (effectiveBranch === undefined) {
      return needsBranch("Direct push of HEAD while on main is blocked.");
    }
    return isMainRef(effectiveBranch)
      ? deny("Direct push of HEAD while on main is blocked.")
      : { decision: "allow" };
  }

  return { decision: "allow" };
}

function evaluateBranch(subArgs: readonly ShellToken[]): GuardDecision {
  let mutating = false;
  const targets: ShellToken[] = [];

  for (const tok of subArgs) {
    const val = tok.value;
    if (
      val === "-d" ||
      val === "-D" ||
      val === "--delete" ||
      val === "-f" ||
      val === "--force" ||
      val === "-m" ||
      val === "-M" ||
      val === "--move" ||
      val === "-c" ||
      val === "-C" ||
      val === "--copy"
    ) {
      mutating = true;
      continue;
    }
    if (val.startsWith("-")) continue;
    targets.push(tok);
  }

  if (!mutating) return { decision: "allow" };

  for (const target of targets) {
    if (target.hasExpansion) {
      return deny(
        `Dynamic branch mutation target "${target.value}" cannot be proven safe for main.`,
      );
    }
    if (isMainRef(target.value)) {
      return deny("Mutating, renaming, or deleting main is blocked.");
    }
  }

  return { decision: "allow" };
}

function evaluateUpdateRef(subArgs: readonly ShellToken[]): GuardDecision {
  for (const tok of subArgs) {
    if (tok.hasExpansion) {
      return deny(
        `Dynamic git update-ref argument "${tok.value}" cannot be proven safe for main.`,
      );
    }
    if (isMainRef(tok.value)) {
      return deny("Updating or deleting main via git update-ref is blocked.");
    }
  }
  return { decision: "allow" };
}

function evaluateTag(
  subArgs: readonly ShellToken[],
  effectiveBranch: string | undefined,
): ShellEvaluation {
  let readOnly = false;
  let mutatingFlag = false;
  const positionals: ShellToken[] = [];

  for (let i = 0; i < subArgs.length; i++) {
    const tok = subArgs[i];
    const val = tok.value;
    if (
      val === "-l" ||
      val === "--list" ||
      val === "-v" ||
      val === "--verify"
    ) {
      readOnly = true;
      continue;
    }
    if (
      val === "-m" ||
      val === "--message" ||
      val === "-F" ||
      val === "--file"
    ) {
      mutatingFlag = true;
      i += 1;
      continue;
    }
    if (
      val === "-a" ||
      val === "--annotate" ||
      val === "-s" ||
      val === "--sign" ||
      val === "-f" ||
      val === "--force" ||
      val === "-d" ||
      val === "--delete"
    ) {
      mutatingFlag = true;
      continue;
    }
    if (val.startsWith("-")) continue;
    positionals.push(tok);
  }

  if (readOnly || (!mutatingFlag && positionals.length === 0)) {
    return { decision: "allow" };
  }

  for (const tok of positionals) {
    if (isMainRef(tok.value)) {
      return deny("Tagging main directly is blocked.");
    }
  }

  if (effectiveBranch === undefined) {
    return needsBranch("Mutating tags while on main is blocked.");
  }
  return isMainRef(effectiveBranch)
    ? deny("Mutating tags while on main is blocked.")
    : { decision: "allow" };
}

function inspectRecursive(
  command: string,
  initialBranch: string | undefined,
): ShellEvaluation {
  const parsed = parseShellCommand(command);
  if (!parsed.ok) {
    return deny(parsed.reason);
  }

  let effectiveBranch = initialBranch;
  let pendingBranchReason: string | undefined;

  const mergeResult = (res: ShellEvaluation): GuardDecision | undefined => {
    if (res.decision === "deny") return res;
    if (res.decision === "needs-branch" && pendingBranchReason === undefined) {
      pendingBranchReason = res.reasonIfMain;
    }
    return undefined;
  };

  for (const nested of parsed.nestedCommands) {
    const denied = mergeResult(inspectRecursive(nested, effectiveBranch));
    if (denied) return denied;
  }

  for (const seg of parsed.segments) {
    if (seg.executable === "eval") {
      if (seg.args.length === 0) continue;
      if (seg.args.some((arg) => arg.hasExpansion)) {
        return deny(
          "Dynamic eval invocation cannot be verified safe for main.",
        );
      }
      const script = seg.args.map((arg) => arg.value).join(" ");
      const denied = mergeResult(inspectRecursive(script, effectiveBranch));
      if (denied) return denied;
      continue;
    }

    if (SHELL_EXECUTABLES.has(seg.executable)) {
      const cIdx = seg.args.findIndex(
        (arg) =>
          arg.value === "-c" ||
          (arg.value.startsWith("-") &&
            !arg.value.startsWith("--") &&
            arg.value.includes("c")),
      );
      if (cIdx !== -1) {
        const scriptTok = seg.args[cIdx + 1];
        if (!scriptTok) continue;
        const denied = mergeResult(
          inspectRecursive(scriptTok.value, effectiveBranch),
        );
        if (denied) return denied;
        continue;
      }
    }

    if (seg.executable !== "git") continue;

    const invocation = parseGitInvocation(seg.args);
    if (!invocation) continue;

    const { subcommand, subArgs } = invocation;
    if (subcommand === "checkout" || subcommand === "switch") {
      const nextBranch = resolveBranchSwitch(subcommand, subArgs);
      if (nextBranch !== undefined) effectiveBranch = nextBranch;
      continue;
    }

    if (subcommand === "push") {
      const denied = mergeResult(evaluatePush(subArgs, effectiveBranch));
      if (denied) return denied;
    } else if (subcommand === "branch") {
      const denied = mergeResult(evaluateBranch(subArgs));
      if (denied) return denied;
    } else if (subcommand === "update-ref") {
      const denied = mergeResult(evaluateUpdateRef(subArgs));
      if (denied) return denied;
    } else if (subcommand === "merge") {
      if (effectiveBranch === undefined) {
        const denied = mergeResult(
          needsBranch("Merging directly on main is blocked."),
        );
        if (denied) return denied;
      } else if (isMainRef(effectiveBranch)) {
        return deny("Merging directly on main is blocked.");
      }
    } else if (subcommand === "tag") {
      const denied = mergeResult(evaluateTag(subArgs, effectiveBranch));
      if (denied) return denied;
    }
  }

  if (pendingBranchReason !== undefined) {
    return needsBranch(pendingBranchReason);
  }
  return { decision: "allow" };
}

export function inspectShellCommand(
  command: string,
  context?: GuardContext,
): ShellEvaluation {
  return inspectRecursive(command, context?.currentBranch);
}

export function evaluateShellCommand(
  command: string,
  context?: GuardContext,
): GuardDecision {
  const result = inspectShellCommand(command, context);
  if (result.decision === "needs-branch") {
    return deny(result.reasonIfMain);
  }
  return result;
}
