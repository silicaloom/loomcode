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
const SHELL_VALUE_FLAGS = new Set([
  "-o",
  "+o",
  "-O",
  "+O",
  "--rcfile",
  "--init-file",
]);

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

const GIT_REPO_OVERRIDE_FLAGS = new Set(["-C", "--git-dir", "--work-tree"]);

const PUSH_VALUE_FLAGS = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

const BRANCH_MUTATING_SHORT_CHARS = new Set([
  "d",
  "D",
  "f",
  "m",
  "M",
  "c",
  "C",
]);

const BRANCH_RENAME_OR_COPY_CHARS = new Set(["m", "M", "c", "C"]);

const GLOB_RE = /[*?[]/;

function isMainRef(ref: string): boolean {
  return ref === "main" || ref === "refs/heads/main" || ref === "heads/main";
}

function isHeadRef(ref: string): boolean {
  return ref === "HEAD" || ref === "@";
}

function deny(reason: string): GuardDecision {
  return { decision: "deny", reason };
}

function checkEffectiveBranch(
  reasonIfMain: string,
  effectiveBranch: string | undefined,
  hasRepoOverride: boolean,
): ShellEvaluation {
  if (hasRepoOverride) {
    return deny(
      `${reasonIfMain} (repository override via -C/--git-dir/--work-tree cannot be checked against cwd)`,
    );
  }
  if (effectiveBranch === undefined) {
    return { decision: "needs-branch", reasonIfMain };
  }
  return isMainRef(effectiveBranch)
    ? deny(reasonIfMain)
    : { decision: "allow" };
}

function parseGitInvocation(
  args: readonly ShellToken[],
  initialRepoOverride: boolean,
):
  | {
      readonly subcommand: string;
      readonly subArgs: readonly ShellToken[];
      readonly hasRepoOverride: boolean;
    }
  | undefined {
  let i = 0;
  let hasRepoOverride = initialRepoOverride;
  while (i < args.length) {
    const val = args[i].value;
    if (val === "--") {
      i += 1;
      break;
    }
    if (GIT_GLOBAL_VALUE_FLAGS.has(val)) {
      if (GIT_REPO_OVERRIDE_FLAGS.has(val)) {
        hasRepoOverride = true;
      }
      i += 2;
      continue;
    }
    if (val.startsWith("-C") && val.length > 2) {
      hasRepoOverride = true;
      i += 1;
      continue;
    }
    if (val.startsWith("-c") && val.length > 2) {
      i += 1;
      continue;
    }
    if (val.startsWith("--git-dir=") || val.startsWith("--work-tree=")) {
      hasRepoOverride = true;
      i += 1;
      continue;
    }
    if (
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
  return {
    subcommand: args[i].value,
    subArgs: args.slice(i + 1),
    hasRepoOverride,
  };
}

type BranchSwitch =
  | { readonly kind: "none" }
  | { readonly kind: "unknown" }
  | { readonly kind: "branch"; readonly branch: string };

function classifySwitchTarget(
  target: string | undefined,
  hasExpansion: boolean,
): BranchSwitch {
  if (!target || hasExpansion || target === "-" || isHeadRef(target)) {
    return { kind: "unknown" };
  }
  return { kind: "branch", branch: target };
}

function resolveBranchSwitch(
  subcommand: "checkout" | "switch",
  subArgs: readonly ShellToken[],
): BranchSwitch {
  for (let i = 0; i < subArgs.length; i++) {
    const tok = subArgs[i];
    const val = tok.value;
    if (val === "--detach" || (subcommand === "switch" && val === "-d")) {
      return { kind: "unknown" };
    }
    if (
      val === "-b" ||
      val === "-B" ||
      val === "-c" ||
      val === "-C" ||
      val === "--create" ||
      val === "--force-create"
    ) {
      const target = subArgs[i + 1];
      return classifySwitchTarget(target?.value, target?.hasExpansion ?? false);
    }
    if (
      (val.startsWith("-b") ||
        val.startsWith("-B") ||
        val.startsWith("-c") ||
        val.startsWith("-C")) &&
      val.length > 2
    ) {
      return classifySwitchTarget(val.slice(2), tok.hasExpansion);
    }
    if (val.startsWith("--create=")) {
      return classifySwitchTarget(
        val.slice("--create=".length),
        tok.hasExpansion,
      );
    }
    if (val.startsWith("--force-create=")) {
      return classifySwitchTarget(
        val.slice("--force-create=".length),
        tok.hasExpansion,
      );
    }
    if (val === "--") {
      if (subcommand !== "switch") {
        return { kind: "none" };
      }
      const target = subArgs[i + 1];
      return classifySwitchTarget(target?.value, target?.hasExpansion ?? false);
    }
    if (val === "-") {
      return { kind: "unknown" };
    }
    if (val.startsWith("-")) continue;
    if (subcommand === "checkout" && subArgs[i + 1]?.value === "--") {
      return { kind: "none" };
    }
    return classifySwitchTarget(val, tok.hasExpansion);
  }
  return { kind: "none" };
}

function evaluatePush(
  subArgs: readonly ShellToken[],
  effectiveBranch: string | undefined,
  hasRepoOverride: boolean,
): ShellEvaluation {
  let isDelete = false;
  let hasRepoFlag = false;
  const positionals: ShellToken[] = [];

  for (let i = 0; i < subArgs.length; i++) {
    const tok = subArgs[i];
    const val = tok.value;
    if (val === "--") {
      positionals.push(...subArgs.slice(i + 1));
      break;
    }
    if (val === "--all" || val === "--branches" || val === "--mirror") {
      return deny(`Direct git push with ${val} can mutate main.`);
    }
    if (val === "--delete" || val === "-d") {
      isDelete = true;
      continue;
    }
    if (val === "--repo") {
      hasRepoFlag = true;
      i += 1;
      continue;
    }
    if (val.startsWith("--repo=")) {
      hasRepoFlag = true;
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

  const refspecs = hasRepoFlag ? positionals : positionals.slice(1);
  if (refspecs.length === 0) {
    return checkEffectiveBranch(
      "Direct push while on main is blocked.",
      effectiveBranch,
      hasRepoOverride,
    );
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
    if (stripped === ":") {
      dependsOnHead = true;
      continue;
    }
    const colon = stripped.indexOf(":");
    const target = colon === -1 ? stripped : stripped.slice(colon + 1);

    if (GLOB_RE.test(target)) {
      return deny(
        `Wildcard refspec "${refTok.value}" can mutate main and is blocked.`,
      );
    }
    if (isMainRef(target)) {
      return deny(
        isDelete
          ? "Deleting main on the remote is blocked."
          : "Direct push targeting main is blocked.",
      );
    }
    if (isHeadRef(target)) {
      dependsOnHead = true;
    }
  }

  if (dependsOnHead) {
    return checkEffectiveBranch(
      "Direct push of HEAD while on main is blocked.",
      effectiveBranch,
      hasRepoOverride,
    );
  }

  return { decision: "allow" };
}

function evaluateBranch(
  subArgs: readonly ShellToken[],
  effectiveBranch: string | undefined,
  hasRepoOverride: boolean,
): ShellEvaluation {
  let mutating = false;
  let renameOrCopy = false;
  const targets: ShellToken[] = [];

  for (const tok of subArgs) {
    const val = tok.value;
    if (
      val === "--delete" ||
      val === "--force" ||
      val === "--move" ||
      val === "--copy"
    ) {
      mutating = true;
      if (val === "--move" || val === "--copy") {
        renameOrCopy = true;
      }
      continue;
    }
    if (val.startsWith("-") && !val.startsWith("--") && val.length > 1) {
      for (const ch of val.slice(1)) {
        if (BRANCH_MUTATING_SHORT_CHARS.has(ch)) {
          mutating = true;
        }
        if (BRANCH_RENAME_OR_COPY_CHARS.has(ch)) {
          renameOrCopy = true;
        }
      }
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

  // Single-arg `git branch -m/-M/-c/-C <new>` or explicit HEAD/@ renames the current branch.
  if (
    renameOrCopy &&
    (targets.length === 1 || targets.some((t) => isHeadRef(t.value)))
  ) {
    return checkEffectiveBranch(
      "Renaming or copying main is blocked.",
      effectiveBranch,
      hasRepoOverride,
    );
  }

  return { decision: "allow" };
}

function evaluateUpdateRef(
  subArgs: readonly ShellToken[],
  effectiveBranch: string | undefined,
  hasRepoOverride: boolean,
): ShellEvaluation {
  let dependsOnHead = false;
  for (const tok of subArgs) {
    if (tok.value === "--stdin") {
      return deny(
        "git update-ref --stdin cannot be verified safe against mutating main.",
      );
    }
    if (tok.hasExpansion) {
      return deny(
        `Dynamic git update-ref argument "${tok.value}" cannot be proven safe for main.`,
      );
    }
    if (isMainRef(tok.value)) {
      return deny("Updating or deleting main via git update-ref is blocked.");
    }
    if (isHeadRef(tok.value)) {
      dependsOnHead = true;
    }
  }

  if (dependsOnHead) {
    return checkEffectiveBranch(
      "Updating HEAD via git update-ref while on main is blocked.",
      effectiveBranch,
      hasRepoOverride,
    );
  }
  return { decision: "allow" };
}

function evaluateTag(
  subArgs: readonly ShellToken[],
  effectiveBranch: string | undefined,
  hasRepoOverride: boolean,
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
    if (tok.hasExpansion) {
      return deny(
        `Dynamic tag target "${tok.value}" cannot be proven safe against tagging main.`,
      );
    }
    if (isMainRef(tok.value)) {
      return deny("Tagging main directly is blocked.");
    }
  }

  return checkEffectiveBranch(
    "Mutating tags while on main is blocked.",
    effectiveBranch,
    hasRepoOverride,
  );
}

function findShellScriptArg(
  args: readonly ShellToken[],
): ShellToken | undefined {
  for (let i = 0; i < args.length; i++) {
    const val = args[i].value;
    if (val === "--") {
      return undefined;
    }
    if (SHELL_VALUE_FLAGS.has(val)) {
      i += 1;
      continue;
    }
    if (val.startsWith("--rcfile=") || val.startsWith("--init-file=")) {
      continue;
    }
    if (
      val === "-c" ||
      (val.startsWith("-") && !val.startsWith("--") && val.includes("c"))
    ) {
      const next = args[i + 1];
      if (next?.value === "--") {
        return args[i + 2];
      }
      return next;
    }
    if (!val.startsWith("-") && !val.startsWith("+")) {
      // First positional is a script filename; flags after it belong to the script.
      return undefined;
    }
  }
  return undefined;
}

const MAX_INSPECT_DEPTH = 16;

interface InspectState {
  readonly evaluation: ShellEvaluation;
  readonly effectiveBranch: string | undefined;
  readonly sawPossibleMain: boolean;
  readonly sawBranchSwitch: boolean;
  readonly hasCwdChange: boolean;
}

function inspectState(
  command: string,
  initialBranch: string | undefined,
  initialRepoOverride = false,
  depth = 0,
): InspectState {
  if (depth > MAX_INSPECT_DEPTH) {
    return {
      evaluation: deny(
        "Nested shell command depth exceeded; cannot verify safe for main.",
      ),
      effectiveBranch: undefined,
      sawPossibleMain: true,
      sawBranchSwitch: true,
      hasCwdChange: initialRepoOverride,
    };
  }

  const parsed = parseShellCommand(command);
  if (!parsed.ok) {
    return {
      evaluation: deny(parsed.reason),
      effectiveBranch: initialBranch,
      sawPossibleMain: initialBranch !== undefined && isMainRef(initialBranch),
      sawBranchSwitch: false,
      hasCwdChange: initialRepoOverride,
    };
  }

  let effectiveBranch = initialBranch;
  let sawPossibleMain = initialBranch !== undefined && isMainRef(initialBranch);
  let sawBranchSwitch = false;
  let hasCwdChange = initialRepoOverride;
  let pendingBranchReason: string | undefined;

  const mergeResult = (res: ShellEvaluation): GuardDecision | undefined => {
    if (res.decision === "deny") return res;
    if (res.decision === "needs-branch" && pendingBranchReason === undefined) {
      pendingBranchReason = res.reasonIfMain;
    }
    return undefined;
  };

  const makeDeny = (reason: GuardDecision): InspectState => ({
    evaluation: reason,
    effectiveBranch,
    sawPossibleMain,
    sawBranchSwitch,
    hasCwdChange,
  });

  // Nested commands and shell -c scripts can change the shared repository
  // branch even though they run in a child shell. Propagate only the
  // conservative worst case — main is possible, or the branch is unknown —
  // so a following command is never judged against a stale branch.
  const mergeNestedBranchState = (
    added: InspectState,
    enteredBranch: string | undefined,
  ): void => {
    if (added.sawBranchSwitch) {
      sawBranchSwitch = true;
    }
    if (added.sawPossibleMain || added.effectiveBranch === "main") {
      sawPossibleMain = true;
      effectiveBranch = "main";
    } else if (
      added.effectiveBranch !== enteredBranch ||
      added.effectiveBranch === undefined
    ) {
      effectiveBranch = undefined;
    }
  };

  for (const seg of parsed.segments) {
    const segRepoOverride = hasCwdChange || seg.hasCwdOverride;

    // Inspect isolated nested substitutions at this segment's point in execution.
    for (const nested of seg.nestedCommands) {
      const enteredBranch = effectiveBranch;
      const sub = inspectState(
        nested,
        enteredBranch,
        segRepoOverride,
        depth + 1,
      );
      mergeNestedBranchState(sub, enteredBranch);
      const denied = mergeResult(sub.evaluation);
      if (denied) return makeDeny(denied);
    }

    // Inspect env -S scripts in-place, propagating branch/cwd state changes.
    for (const splitCmd of seg.envSplitCommands) {
      const sub = inspectState(
        splitCmd,
        effectiveBranch,
        segRepoOverride,
        depth + 1,
      );
      if (sub.sawPossibleMain) sawPossibleMain = true;
      if (sub.sawBranchSwitch) sawBranchSwitch = true;
      if (sub.hasCwdChange) hasCwdChange = true;
      if (sub.evaluation.decision === "deny") return makeDeny(sub.evaluation);
      mergeResult(sub.evaluation);
      effectiveBranch =
        seg.followedBy === "and" || seg.followedBy === "end"
          ? sub.effectiveBranch
          : sawPossibleMain
            ? "main"
            : undefined;
    }

    if (seg.executable === "cd" || seg.executable === "pushd") {
      hasCwdChange = true;
    } else if (seg.executable === "eval") {
      const evalArgs =
        seg.args[0]?.value === "--" && !seg.args[0].hasExpansion
          ? seg.args.slice(1)
          : seg.args;
      if (evalArgs.length > 0) {
        if (evalArgs.some((arg) => arg.hasExpansion)) {
          return makeDeny(
            deny("Dynamic eval invocation cannot be verified safe for main."),
          );
        }
        const script = evalArgs.map((arg) => arg.value).join(" ");
        const sub = inspectState(
          script,
          effectiveBranch,
          segRepoOverride,
          depth + 1,
        );
        if (sub.sawPossibleMain) sawPossibleMain = true;
        if (sub.sawBranchSwitch) sawBranchSwitch = true;
        if (sub.hasCwdChange) hasCwdChange = true;
        if (sub.evaluation.decision === "deny") return makeDeny(sub.evaluation);
        mergeResult(sub.evaluation);
        effectiveBranch =
          seg.followedBy === "and" || seg.followedBy === "end"
            ? sub.effectiveBranch
            : sawPossibleMain
              ? "main"
              : undefined;
      } else if (seg.followedBy !== "and" && seg.followedBy !== "end") {
        effectiveBranch = sawPossibleMain ? "main" : undefined;
      }
    } else if (SHELL_EXECUTABLES.has(seg.executable)) {
      const scriptTok = findShellScriptArg(seg.args);
      if (scriptTok) {
        if (scriptTok.hasExpansion) {
          return makeDeny(
            deny(
              `Dynamic ${seg.executable} -c invocation cannot be verified safe for main.`,
            ),
          );
        }
        const enteredBranch = effectiveBranch;
        const sub = inspectState(
          scriptTok.value,
          enteredBranch,
          segRepoOverride,
          depth + 1,
        );
        mergeNestedBranchState(sub, enteredBranch);
        const denied = mergeResult(sub.evaluation);
        if (denied) return makeDeny(denied);
      } else if (seg.precededBy === "pipe" || seg.hasInputRedirect) {
        return makeDeny(
          deny(
            `Piped or redirected input to ${seg.executable} cannot be verified safe for main.`,
          ),
        );
      }
    } else if (seg.executable === "git") {
      const invocation = parseGitInvocation(seg.args, segRepoOverride);
      if (invocation) {
        const { subcommand, subArgs, hasRepoOverride } = invocation;
        if (subcommand === "checkout" || subcommand === "switch") {
          const sw = resolveBranchSwitch(subcommand, subArgs);
          if (sw.kind !== "none") {
            sawBranchSwitch = true;
          }
          if (sw.kind === "unknown") {
            effectiveBranch = undefined;
          } else if (sw.kind === "branch") {
            if (isMainRef(sw.branch)) {
              sawPossibleMain = true;
              effectiveBranch = "main";
            } else if (seg.followedBy === "and" && !hasRepoOverride) {
              effectiveBranch = sw.branch;
            } else {
              // Cannot assume a non-main switch succeeded across ;, ||, |, or &.
              effectiveBranch = sawPossibleMain ? "main" : undefined;
            }
          }
          if (seg.followedBy !== "and" && sw.kind !== "none") {
            effectiveBranch = sawPossibleMain ? "main" : undefined;
          }
        } else if (subcommand === "push") {
          const denied = mergeResult(
            evaluatePush(subArgs, effectiveBranch, hasRepoOverride),
          );
          if (denied) return makeDeny(denied);
        } else if (subcommand === "branch") {
          const denied = mergeResult(
            evaluateBranch(subArgs, effectiveBranch, hasRepoOverride),
          );
          if (denied) return makeDeny(denied);
        } else if (subcommand === "update-ref") {
          const denied = mergeResult(
            evaluateUpdateRef(subArgs, effectiveBranch, hasRepoOverride),
          );
          if (denied) return makeDeny(denied);
        } else if (subcommand === "merge") {
          const denied = mergeResult(
            checkEffectiveBranch(
              "Merging directly on main is blocked.",
              effectiveBranch,
              hasRepoOverride,
            ),
          );
          if (denied) return makeDeny(denied);
        } else if (subcommand === "tag") {
          const denied = mergeResult(
            evaluateTag(subArgs, effectiveBranch, hasRepoOverride),
          );
          if (denied) return makeDeny(denied);
        }
      }
    }

    // Crossing a non-&& boundary resets any branch switch guaranteed only by &&.
    if (seg.followedBy !== "and" && seg.followedBy !== "end") {
      if (sawPossibleMain) {
        effectiveBranch = "main";
      } else if (sawBranchSwitch || effectiveBranch !== initialBranch) {
        effectiveBranch = undefined;
      }
    }
  }

  return {
    evaluation:
      pendingBranchReason !== undefined
        ? { decision: "needs-branch", reasonIfMain: pendingBranchReason }
        : { decision: "allow" },
    effectiveBranch,
    sawPossibleMain,
    sawBranchSwitch,
    hasCwdChange,
  };
}

export function inspectShellCommand(
  command: string,
  context?: GuardContext,
): ShellEvaluation {
  return inspectState(command, context?.currentBranch).evaluation;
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
