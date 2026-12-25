export interface ShellToken {
  readonly value: string;
  readonly hasExpansion: boolean;
}

export interface ParsedSegment {
  readonly executable: string;
  readonly args: readonly ShellToken[];
  readonly rawTokens: readonly ShellToken[];
}

export type ParseShellResult =
  | {
      readonly ok: true;
      readonly segments: readonly ParsedSegment[];
      readonly nestedCommands: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

const WRAPPER_VALUE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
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

function readDollarParen(
  input: string,
  startIndex: number,
):
  | { readonly ok: true; readonly content: string; readonly nextIndex: number }
  | { readonly ok: false; readonly reason: string } {
  // startIndex points at "(" in "$("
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
    reason: "Unclosed command substitution '$(...)' cannot be verified.",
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

function unwrapCommand(
  rawTokens: readonly ShellToken[],
): ParsedSegment | undefined {
  let idx = 0;

  while (idx < rawTokens.length) {
    const tok = rawTokens[idx];
    if (ENV_ASSIGN_RE.test(tok.value)) {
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
      const arg = rawTokens[idx].value;
      if (arg === "--") {
        idx += 1;
        break;
      }
      if (ENV_ASSIGN_RE.test(arg) && base === "env") {
        idx += 1;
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
  };
}

export function parseShellCommand(command: string): ParseShellResult {
  const segments: ParsedSegment[] = [];
  const nestedCommands: string[] = [];

  let currentTokens: ShellToken[] = [];
  let tokenValue = "";
  let tokenActive = false;
  let tokenHasExpansion = false;

  let inSingle = false;
  let inDouble = false;

  const flushToken = (): void => {
    if (tokenActive) {
      currentTokens.push({
        value: tokenValue,
        hasExpansion: tokenHasExpansion,
      });
      tokenValue = "";
      tokenActive = false;
      tokenHasExpansion = false;
    }
  };

  const flushSegment = (): void => {
    flushToken();
    if (currentTokens.length > 0) {
      const seg = unwrapCommand(currentTokens);
      if (seg) segments.push(seg);
      currentTokens = [];
    }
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
        const sub = readDollarParen(command, i + 1);
        if (!sub.ok) return sub;
        nestedCommands.push(sub.content);
        tokenHasExpansion = true;
        tokenValue += `$(${sub.content})`;
        i = sub.nextIndex;
        continue;
      }
      if (ch === "`") {
        const sub = readBacktick(command, i);
        if (!sub.ok) return sub;
        nestedCommands.push(sub.content);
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
      const sub = readDollarParen(command, i + 1);
      if (!sub.ok) return sub;
      nestedCommands.push(sub.content);
      tokenActive = true;
      tokenHasExpansion = true;
      tokenValue += `$(${sub.content})`;
      i = sub.nextIndex;
      continue;
    }

    if (ch === "`") {
      const sub = readBacktick(command, i);
      if (!sub.ok) return sub;
      nestedCommands.push(sub.content);
      tokenActive = true;
      tokenHasExpansion = true;
      tokenValue += `\`${sub.content}\``;
      i = sub.nextIndex;
      continue;
    }

    if (ch === "#" && !tokenActive) {
      const nl = command.indexOf("\n", i);
      if (nl === -1) break;
      i = nl + 1;
      flushSegment();
      continue;
    }

    if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") {
      flushSegment();
      if ((ch === "|" || ch === "&") && command[i + 1] === ch) {
        i += 2;
      } else {
        i += 1;
      }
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

  flushSegment();
  return { ok: true, segments, nestedCommands };
}
