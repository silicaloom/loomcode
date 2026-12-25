export interface ShellToken {
  readonly value: string;
  readonly hasExpansion: boolean;
}

export type SegmentSeparator = "start" | "and" | "or" | "seq" | "pipe" | "bg";

export interface ParsedSegment {
  readonly executable: string;
  readonly args: readonly ShellToken[];
  readonly rawTokens: readonly ShellToken[];
  readonly precededBy: SegmentSeparator;
  readonly followedBy: SegmentSeparator | "end";
  readonly hasInputRedirect: boolean;
  readonly hasCwdOverride: boolean;
  readonly nestedCommands: readonly string[];
}

export type ParseShellResult =
  | {
      readonly ok: true;
      readonly segments: readonly ParsedSegment[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_META_RE = /[\s"'\\;|&<>(){}`$]/;

const SHELL_KEYWORDS = new Set([
  "!",
  "if",
  "then",
  "else",
  "elif",
  "while",
  "until",
  "do",
  "fi",
  "done",
  "esac",
]);

const WRAPPER_VALUE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(["-u", "--unset", "-C", "--chdir", "-a", "--argv0", "-P"]),
  sudo: new Set([
    "-u",
    "--user",
    "-g",
    "--group",
    "-C",
    "-D",
    "-h",
    "-p",
    "-r",
    "-t",
    "-U",
  ]),
};

const WRAPPER_COMMANDS = new Set([
  "env",
  "command",
  "exec",
  "nohup",
  "time",
  "sudo",
]);

function readBalancedParen(
  input: string,
  startIndex: number,
  label: string,
):
  | { readonly ok: true; readonly content: string; readonly nextIndex: number }
  | { readonly ok: false; readonly reason: string } {
  // startIndex points at "("
  let i = startIndex + 1;
  let depth = 1;
  let inSingle = false;
  let inDouble = false;

  while (i < input.length) {
    const ch = input[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return {
          ok: true,
          content: input.slice(startIndex + 1, i),
          nextIndex: i + 1,
        };
      }
    }
    i += 1;
  }

  return {
    ok: false,
    reason: `Unclosed ${label} cannot be verified.`,
  };
}

function readBacktick(
  input: string,
  startIndex: number,
):
  | { readonly ok: true; readonly content: string; readonly nextIndex: number }
  | { readonly ok: false; readonly reason: string } {
  let i = startIndex + 1;
  let content = "";
  while (i < input.length) {
    const ch = input[i];
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return {
          ok: false,
          reason: "Dangling escape inside backtick command substitution.",
        };
      }
      content += input[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      return { ok: true, content, nextIndex: i + 1 };
    }
    content += ch;
    i += 1;
  }
  return {
    ok: false,
    reason: "Unclosed backtick command substitution cannot be verified.",
  };
}

function basename(cmdPath: string): string {
  const slash = cmdPath.lastIndexOf("/");
  return slash === -1 ? cmdPath : cmdPath.slice(slash + 1);
}

function formatTokenForResplit(tok: ShellToken): string {
  if (tok.hasExpansion) {
    return tok.value;
  }
  if (tok.value === "" || SHELL_META_RE.test(tok.value)) {
    return `'${tok.value.replace(/'/g, "'\\''")}'`;
  }
  return tok.value;
}

interface UnwrapResult {
  readonly executable: string;
  readonly args: readonly ShellToken[];
  readonly rawTokens: readonly ShellToken[];
  readonly extraNested: readonly string[];
  readonly hasCwdOverride: boolean;
  readonly denyReason?: string;
}

function unwrapCommand(
  rawTokens: readonly ShellToken[],
): UnwrapResult | undefined {
  let idx = 0;
  let hasCwdOverride = false;
  const extraNested: string[] = [];

  const finalizeSplitString = (
    splitVal: string | undefined,
    hasExpansion: boolean,
    restStart: number,
  ): UnwrapResult => {
    if (splitVal === undefined) {
      return {
        executable: "env",
        args: [],
        rawTokens,
        extraNested,
        hasCwdOverride,
        denyReason: "env -S invocation without script cannot be verified.",
      };
    }
    if (hasExpansion) {
      return {
        executable: "env",
        args: [],
        rawTokens,
        extraNested,
        hasCwdOverride,
        denyReason:
          "Dynamic env -S invocation cannot be verified safe for main.",
      };
    }
    const tail = rawTokens.slice(restStart).map(formatTokenForResplit);
    extraNested.push(
      tail.length > 0 ? `${splitVal} ${tail.join(" ")}` : splitVal,
    );
    return {
      executable: "env",
      args: [],
      rawTokens,
      extraNested,
      hasCwdOverride,
    };
  };

  while (idx < rawTokens.length) {
    const tok = rawTokens[idx];
    if (ENV_ASSIGN_RE.test(tok.value) || SHELL_KEYWORDS.has(tok.value)) {
      idx += 1;
      continue;
    }

    const base = basename(tok.value);
    if (!WRAPPER_COMMANDS.has(base)) {
      break;
    }

    idx += 1;
    const valueFlags = WRAPPER_VALUE_FLAGS[base];
    while (idx < rawTokens.length) {
      const argTok = rawTokens[idx];
      const arg = argTok.value;
      if (arg === "--") {
        idx += 1;
        break;
      }
      if (base === "env") {
        if (ENV_ASSIGN_RE.test(arg)) {
          idx += 1;
          continue;
        }
        if (
          arg === "-C" ||
          arg === "--chdir" ||
          arg.startsWith("--chdir=") ||
          (arg.startsWith("-C") && arg.length > 2)
        ) {
          hasCwdOverride = true;
          idx += arg === "-C" || arg === "--chdir" ? 2 : 1;
          continue;
        }
        if (arg.startsWith("--argv0=")) {
          idx += 1;
          continue;
        }
        if (arg === "-S" || arg === "--split-string") {
          const valTok = rawTokens[idx + 1];
          return finalizeSplitString(
            valTok?.value,
            valTok?.hasExpansion ?? false,
            idx + 2,
          );
        }
        if (arg.startsWith("--split-string=")) {
          return finalizeSplitString(
            arg.slice("--split-string=".length),
            argTok.hasExpansion,
            idx + 1,
          );
        }
        if (arg.startsWith("-") && !arg.startsWith("--")) {
          const sPos = arg.indexOf("S", 1);
          if (sPos !== -1) {
            if (sPos + 1 < arg.length) {
              return finalizeSplitString(
                arg.slice(sPos + 1),
                argTok.hasExpansion,
                idx + 1,
              );
            }
            const valTok = rawTokens[idx + 1];
            return finalizeSplitString(
              valTok?.value,
              valTok?.hasExpansion ?? false,
              idx + 2,
            );
          }
        }
      }
      if (
        base === "sudo" &&
        (arg === "-D" || (arg.startsWith("-D") && arg.length > 2))
      ) {
        hasCwdOverride = true;
        idx += arg === "-D" ? 2 : 1;
        continue;
      }
      if (arg.startsWith("-") && arg !== "-") {
        idx += 1;
        if (valueFlags?.has(arg) && idx < rawTokens.length) {
          idx += 1;
        }
        continue;
      }
      break;
    }
  }

  if (idx >= rawTokens.length) {
    return undefined;
  }

  return {
    executable: basename(rawTokens[idx].value),
    args: rawTokens.slice(idx + 1),
    rawTokens,
    extraNested,
    hasCwdOverride,
  };
}

export function parseShellCommand(command: string): ParseShellResult {
  const segments: ParsedSegment[] = [];

  let currentTokens: ShellToken[] = [];
  let currentNested: string[] = [];
  let tokenValue = "";
  let tokenActive = false;
  let tokenHasExpansion = false;
  let skipNextRedirTarget = false;
  let hasInputRedirect = false;
  let precededBy: SegmentSeparator = "start";

  let inSingle = false;
  let inDouble = false;

  const flushToken = (): void => {
    if (tokenActive) {
      if (skipNextRedirTarget) {
        skipNextRedirTarget = false;
      } else {
        currentTokens.push({
          value: tokenValue,
          hasExpansion: tokenHasExpansion,
        });
      }
      tokenValue = "";
      tokenActive = false;
      tokenHasExpansion = false;
    }
  };

  const flushSegment = (
    sep: SegmentSeparator | "end",
  ): { readonly ok: false; readonly reason: string } | undefined => {
    flushToken();
    skipNextRedirTarget = false;
    if (currentTokens.length > 0) {
      const unwrapped = unwrapCommand(currentTokens);
      if (unwrapped) {
        if (unwrapped.denyReason !== undefined) {
          return { ok: false, reason: unwrapped.denyReason };
        }
        segments.push({
          executable: unwrapped.executable,
          args: unwrapped.args,
          rawTokens: unwrapped.rawTokens,
          precededBy,
          followedBy: sep,
          hasInputRedirect,
          hasCwdOverride: unwrapped.hasCwdOverride,
          nestedCommands: [...currentNested, ...unwrapped.extraNested],
        });
      }
      currentTokens = [];
      currentNested = [];
    } else if (currentNested.length > 0) {
      segments.push({
        executable: "",
        args: [],
        rawTokens: [],
        precededBy,
        followedBy: sep,
        hasInputRedirect,
        hasCwdOverride: false,
        nestedCommands: currentNested,
      });
      currentNested = [];
    }
    hasInputRedirect = false;
    if (sep !== "end") {
      precededBy = sep;
    }
    return undefined;
  };

  let i = 0;
  while (i < command.length) {
    const ch = command[i];

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        tokenValue += ch;
      }
      i += 1;
      continue;
    }

    if (inDouble) {
      if (ch === "\\") {
        if (i + 1 >= command.length) {
          return {
            ok: false,
            reason: "Dangling backslash escape in command.",
          };
        }
        if (command[i + 1] === "\n") {
          i += 2;
          continue;
        }
        tokenValue += command[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        i += 1;
        continue;
      }
      if (ch === "$" && command[i + 1] === "(") {
        const sub = readBalancedParen(
          command,
          i + 1,
          "command substitution '$(...)'",
        );
        if (!sub.ok) return sub;
        currentNested.push(sub.content);
        tokenHasExpansion = true;
        tokenValue += `$(${sub.content})`;
        i = sub.nextIndex;
        continue;
      }
      if (ch === "`") {
        const sub = readBacktick(command, i);
        if (!sub.ok) return sub;
        currentNested.push(sub.content);
        tokenHasExpansion = true;
        tokenValue += `\`${sub.content}\``;
        i = sub.nextIndex;
        continue;
      }
      if (ch === "$") {
        tokenHasExpansion = true;
      }
      tokenValue += ch;
      i += 1;
      continue;
    }

    // Unquoted mode
    if (ch === "\\") {
      if (i + 1 >= command.length) {
        return { ok: false, reason: "Dangling backslash escape in command." };
      }
      if (command[i + 1] === "\n") {
        i += 2;
        continue;
      }
      tokenActive = true;
      tokenValue += command[i + 1];
      i += 2;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      tokenActive = true;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      tokenActive = true;
      i += 1;
      continue;
    }

    if (ch === "$" && command[i + 1] === "(") {
      const sub = readBalancedParen(
        command,
        i + 1,
        "command substitution '$(...)'",
      );
      if (!sub.ok) return sub;
      currentNested.push(sub.content);
      tokenActive = true;
      tokenHasExpansion = true;
      tokenValue += `$(${sub.content})`;
      i = sub.nextIndex;
      continue;
    }

    // Process substitutions <(cmd) and >(cmd)
    if ((ch === "<" || ch === ">") && command[i + 1] === "(") {
      flushToken();
      if (ch === "<") hasInputRedirect = true;
      const sub = readBalancedParen(
        command,
        i + 1,
        `process substitution '${ch}(...)'`,
      );
      if (!sub.ok) return sub;
      currentNested.push(sub.content);
      i = sub.nextIndex;
      continue;
    }

    if (ch === "`") {
      const sub = readBacktick(command, i);
      if (!sub.ok) return sub;
      currentNested.push(sub.content);
      tokenActive = true;
      tokenHasExpansion = true;
      tokenValue += `\`${sub.content}\``;
      i = sub.nextIndex;
      continue;
    }

    // Redirection operators (<, <<, <<<, >, >>, 2>&1, etc.)
    if (ch === ">" || ch === "<") {
      if (tokenActive && /^[0-9]+$/.test(tokenValue)) {
        tokenValue = "";
        tokenActive = false;
      } else {
        flushToken();
      }
      if (ch === "<") {
        hasInputRedirect = true;
      }
      if (ch === "<" && command[i + 1] === "<" && command[i + 2] === "<") {
        i += 3;
      } else if (
        (command[i + 1] === ch && ch === ">") ||
        (command[i + 1] === ch && ch === "<")
      ) {
        i += 2;
      } else if (command[i + 1] === "&") {
        i += 2;
      } else if (ch === ">" && command[i + 1] === "|") {
        i += 2;
      } else {
        i += 1;
      }
      skipNextRedirTarget = true;
      continue;
    }

    if (ch === "#" && !tokenActive) {
      const nl = command.indexOf("\n", i);
      if (nl === -1) break;
      const err = flushSegment("seq");
      if (err) return err;
      i = nl + 1;
      continue;
    }

    // Subshells and brace groups split segments conservatively
    if (ch === "(" || ch === ")" || ch === "{" || ch === "}") {
      const err = flushSegment("seq");
      if (err) return err;
      i += 1;
      continue;
    }

    if (ch === ";" || ch === "\n") {
      const err = flushSegment("seq");
      if (err) return err;
      i += 1;
      continue;
    }

    if (ch === "|") {
      const isOr = command[i + 1] === "|";
      const err = flushSegment(isOr ? "or" : "pipe");
      if (err) return err;
      i += isOr ? 2 : 1;
      continue;
    }

    if (ch === "&") {
      const isAnd = command[i + 1] === "&";
      const err = flushSegment(isAnd ? "and" : "bg");
      if (err) return err;
      i += isAnd ? 2 : 1;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      flushToken();
      i += 1;
      continue;
    }

    if (ch === "$") {
      tokenHasExpansion = true;
    }
    tokenActive = true;
    tokenValue += ch;
    i += 1;
  }

  if (inSingle) {
    return { ok: false, reason: "Unclosed single quote in command." };
  }
  if (inDouble) {
    return { ok: false, reason: "Unclosed double quote in command." };
  }

  const err = flushSegment("end");
  if (err) return err;
  return { ok: true, segments };
}
