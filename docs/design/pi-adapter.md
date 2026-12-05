# The pi adapter

Thin TypeScript adapter for pi (`adapters/pi/`): translates native pi events
to `protocol: 1`, surfaces decisions back to pi, registers `/loom:*`
commands, and spawns the fresh read-only independent reviewer. It contains no
workflow rules of its own (R13, R16).

## Exports

`adapters/pi/index.ts` exports a default `loom(pi: PiApi, deps?: { runCore }):
void` function using only structural types so tests can run under `node --test`
with a fake `PiApi` and no pi runtime installed. The optional `deps` parameter
only injects the core runner for tests; production always uses the real core.
`PiApi` supplies `on`, `registerCommand`, and `sendUserMessage`; command
contexts add `isIdle()` so a stage can refuse while the agent is running,
`model.contextWindow` for context resolution, `newSession()` for a
replacement session, and `ui.confirm()` for the human confirmation before
one is started.

`adapters/pi/core.ts` exposes `runCore(args, { cwd, exec, timeoutMs, input })`,
resolving `scripts/loom.py` relative to the package root and passing the
target project's `cwd`. `input` feeds the hook event to the core's stdin, and
the default `exec` launches `python3` (or `$PYTHON`). Non-zero exits, timeouts,
or malformed output return structured results rather than throwing, so the
adapter never crashes a session; a child killed by its own time budget is
reported as `core timed out after Ns` rather than a bare exit code, and hook
output must be a well-formed protocol decision with no unknown fields.

## Self-hosting

This repository declares its own package in `.pi/settings.json`:

```json
{
  "packages": ["../adapters/pi"]
}
```

Local package paths resolve from the settings file's directory (`.pi/`), so
`../adapters/pi` loads the adapter from this working tree. Pi installs nothing
and copies nothing; commands and hooks follow the checked-out source, and the
project must be trusted before the declaration takes effect.

## Event mapping

| pi event | protocol event |
|---|---|
| `input` (`source: "interactive"`) | `human_prompt` with `source: "interactive"` |
| `input` (`source: "rpc"`) | `human_prompt` with `source: "rpc"` |
| `input` (`source: "extension"` or unknown) | `human_prompt` with `source: "agent"` |
| `tool_call` (`toolName: edit`/`write`/`bash`) | `tool_call` with `tool` normalized to `edit`, `write`, or `bash` and the native `input` preserved |
| `tool_call` for any other tool | no protocol event; adapter stays inert |
| `turn_end` | `turn_end` (`final: false`, `usage` extracted when present); an `inject` decision becomes a hidden `custom_message` stage block |
| `agent_settled` | `turn_end` (`final: true`) |
| `session_start` | `session_start` |

`turn_end` reads usage from the native assistant message
(`event.message.usage`), keeping `input`, `output`, `cacheRead`, `cacheWrite`,
and `reasoning` apart and taking the numeric total from the native `cost`
object. Absent metrics are omitted, not sent as zero. `agent_settled` closes
the step with `final: true` and no usage; the core reports the records already
in the ledger.

## Completion guard hooks

`input`, `tool_call`, and `session_start` hooks run on the short
`DEFAULT_TIMEOUT_MS` budget (10s) that quick commands such as `/loom:status`
also use. `turn_end` and `agent_settled` may run the project's full
`make check` through the core's completion guard, so the adapter gives them
`HOOK_TIMEOUT_MS` (900s) instead; a passing check still injects the stage
block and a failing one blocks with the failure tail.

The core stops a check still running after `CHECK_TIMEOUT` (600s) and returns
a `block` decision whose reason names the timeout and the slice, so a slow
check never surfaces as a bare `core exited 1`. If the core itself still
times out or otherwise fails, the adapter reports the reason to the human and
returns `{ block: true, reason }` for a guard hook, so the turn never ends
silently; every other hook stays inert after reporting (`input` continues and
`tool_call` returns nothing).

## Stage commands

`index.ts` registers `/loom:spec`, `/loom:design`, `/loom:build`, `/loom:fix`,
and `/loom:release` next to `/loom:status`, `/loom:explore`,
`/loom:context`, and `/loom:review`. A stage command:

1. refuses before doing anything when `ctx.isIdle()` is false, telling the
   human to wait for the agent to settle;
2. runs `stage <name> <free text>` through the core, which checks the
   prerequisite gates and renders `stages/<name>.md` with the package root
   substituted;
3. shows a core failure (a closed gate or unusable prompt) to the human and
   injects nothing; or
4. calls `pi.sendUserMessage(prompt)`, appending the user's free text to the
   rendered stage prompt.

The adapter never reads prompt files or decides prerequisites itself.

### Stage-aware thinking

`loom stage <name>` prints one report line before the rendered prompt:
`thinking: <level> (<source>)`, where the source is `.loom` when the stage is
mapped in the `thinking:` section and `default` when it falls back to
`medium`. `index.ts` exports `stageThinking(stdout)` to expose that resolved
level and return the prompt with the report line stripped; the stage command
injects only the stripped prompt.

Before injecting, the adapter asks the harness for the current level and
remembers the level present at `session_start` as the human's startup choice.
It then applies the resolved level through `pi.setThinkingLevel()`. When the
resolved level differs from the startup choice, the adapter shows the human
`[Loom] <stage> thinking <level> (<source>) differs from your startup
<level>; applying it` before applying it. If the current level no longer
matches either the startup choice or the level loom last applied, the adapter
treats it as a human change made during the session: it keeps that level,
reports that it is keeping it, and never rewrites it. The core names no
harness setting; only the adapter maps the level onto its own API (R16).

### Fresh session for a slice

A slice must not inherit a previous slice's accumulated context. When
`/loom:build` runs in a session that already has a prior step, the adapter
first asks the human to confirm. On confirmation it runs `status` for the
open gates and calls `ctx.newSession()`; only the replacement session's
context receives the slice prompt plus that gate report. A declined
confirmation starts nothing, and a session with no prior step injects the
prompt directly without asking. The adapter never starts a session underneath
a human who has not confirmed (R14, R16).

### Context policy command

`/loom:context` resolves the `.loom` context policy against
`ctx.model.contextWindow` through `loom context --window <tokens> --json`,
reports the trigger, keep-recent, their source, and the reserve before doing
anything else, and writes only when the human passes `--apply`. The write
merges `compaction.reserveTokens` (`window - trigger`) and
`compaction.keepRecentTokens` into `.pi/settings.json`, preserving every
other key such as the human's thinking or tool choices. Loading the package
or starting a session never writes harness settings; only the explicit
command does (R16).

Recorded native payloads live in `tests/adapters/fixtures/pi/`; each fixture
pairs a native pi event with the protocol event it becomes, the core decision
it earns, and the native result the adapter returns. `index.test.ts` proves
the translation and surfacing, and `tests/e2e/test_adapter_fixtures.py` proves
the real hook command returns the recorded decision.

Decisions map back as:
- `block` -> `{ block: true, reason }` on `tool_call`; on `input` the prompt is
  handled without reaching the agent and the reason is shown to the human
- `block` on `turn_end` -> `{ block: true, reason }`, stopping the turn with
  the check-failure tail and stage block visible to the agent
- `transform` -> `{ action: "transform", text }` prompt replacement
- `inject` on `input` -> `{ action: "transform", text }` for prompts (later
  injected as system/context text where the harness supports it)
- `inject` on `turn_end` -> `{ entries: [...event.entries, custom_message] }`,
  appending the `[Loom]` stage status block to the turn's context as a hidden
  `custom_message` with `customType: "loom-stage"`
- `report` -> `ctx.ui.notify(text, "info")` (human screen only, never agent context;
  a final `turn_end` report is thus displayed, never injected into the agent's
  context)

## Independent reviewer execution

The core assembles everything deterministic about the review: `loom review
Snn` checks the commit-keyed cache, runs the pre-review gate (`make check`,
`make e2e`, and `loom verify`), writes the path-only prompt to
`.git/loom/review-Snn-prompt.md`, reports its size and declared inputs, saves
the slice diff to `.git/loom/<slice>.diff`, and caches the returned review at
`.git/loom/review-Snn.md` keyed by commit.

Running the reviewer stays outside the core so it never names a harness. The
reviewer command comes from `LOOM_REVIEW_COMMAND` or `--command`; the core
feeds the prompt on stdin, captures the JSONL event stream at
`.git/loom/review-Snn.jsonl`, extracts the final review text and the reported
usage, and records it with role `reviewer` against the slice step. Without a
configured command `loom review` prints the prompt, so an adapter, a script,
or a human can pipe it into a fresh read-only session. `/loom:review Snn` runs
`review Snn --command <reviewerCommand()>` through the core and sends the
findings back to the session; the adapter still owns no review rules.
`index.ts` exports `reviewerCommand()` for the recommended command, which keeps
the reviewer independent and read-only and prefers the structured discovery
tools:

```sh
pi --mode json --no-session --no-extensions --tools read,grep,find
```

## Bounded exploration

`/loom:explore <question>` runs `explore -- <question>` through the core and
shows only the child's final summary to the human. It refuses while the agent
is busy and needs a non-empty bounded prompt. The core never names a harness:
the child command comes from `LOOM_EXPLORE_COMMAND`, which `index.ts` exports
through `exploreCommand()` as the same read-only, extension-free pi command.

## Declared tool surface

`.pi/settings.json` adds `+grep` and `+find` to the default `read`, `bash`,
`edit`, and `write` tools, so discovery uses structured search over shell
globbing. Both the reviewer and the explorer child run with the
`read,grep,find` surface only.
