# Protocol

The single seam between a harness adapter and the core. An adapter translates
one native harness event into one protocol event and invokes
`scripts/loom.py hook`; the core evaluates the project's files and prints one
protocol decision; the adapter surfaces that decision natively. The core
never learns which harness called it.

Version: `1`. `loom/protocol.py` defines `PROTOCOL_VERSION = 1` and rejects
any event whose `protocol` differs, so mismatched adapters fail loudly.

## Events

One JSON object on stdin.

| `kind` | Fields | Sent when |
|---|---|---|
| `session_start` | `cwd` | The harness starts or resumes a session |
| `human_prompt` | `text`, `source` (`interactive`, `agent`, `rpc`), `cwd` | A prompt is submitted |
| `tool_call` | `tool` (`edit`, `write`, `bash`), `input` (native tool input), `cwd` | Before a tool executes |
| `turn_end` | `cwd`, `final` (boolean), `usage` (optional object) | An agent turn finishes |

`tool` is normalized to `edit`, `write`, or `bash`. `usage` keeps token
classes separate:

```json
{"protocol": 1, "kind": "turn_end", "cwd": "/project", "final": true,
 "usage": {"input": 12480, "output": 3902,
           "cacheRead": 96320, "cacheWrite": 4118,
           "reasoning": 1204, "cost": 0.0214}}
```

Any absent usage field is omitted rather than sent as `0`, and renders as
`n/a`. `reasoning` is displayed separately and never added to `output`. A
native settled event that closes a step without usage sends `final: true` and
no `usage`; the core appends a boundary marker and reports the step records it
already has.

## Decisions

One JSON object on stdout. Process exit code is always `0`; adapters that use
exit codes translate the decision themselves.

| `decision` | Fields | Adapter behavior |
|---|---|---|
| `allow` | optional `report` | Allow the event |
| `block` | `reason`, optional `report` | Stop the tool call or turn end, showing `reason` to the agent |
| `transform` | `text`, optional `report` | Replace the human's prompt with `text` before the agent sees it; approval transforms preserve the original message and append a `[Loom]` notice |
| `inject` | `text`, optional `report` | Inject `text` into agent context |

`report` is human-only output (e.g., usage tables or approval confirmations)
that never enters the agent's context.

An `inject` returned from a non-final `turn_end` carries the stage status block
(`[Loom] stage: ... | gate ... | next ...`). The adapter appends it as a hidden
`custom_message` so every turn sees the current stage without changing the
human's message or the project documents.

Core errors return `block` with a diagnostic `reason` instead of crashing the
session. When no `.loom` marker exists in `cwd` or its ancestors, `hook`
immediately returns `allow`.

## Rules behind the decisions

| Event | Rule | Decision |
|---|---|---|
| `human_prompt` (`source: "interactive"`) with standalone `approve` / `approved` (case-insensitive, optional surrounding whitespace or trailing punctuation) | Transition every pending `Draft` gated doc to `Approved` | `transform` preserving the message and appending a `[Loom]` notice that lists approved docs (or says none were waiting) |
| `human_prompt` (non-standalone or non-`interactive` source) | No change | `allow` |
| `tool_call` `edit`/`write` that would leave a gated doc `Approved` | Reopen-first: an `Approved` gated doc must transition to `Draft` before its body changes; only the human approves | `block` |
| `tool_call` `edit`/`write` that leaves a gated doc `Draft` (including reopening it) | Reopening is never approval | `allow` |
| `tool_call` `bash` whose command contains the approved status text | Only the human approves | `block` |
| `tool_call` `bash` committing on `main` | Protect `main`; `cd`, `git -C`, `git switch -c`, and `git checkout` earlier in the same command select the branch | `block` |
| `tool_call` `bash` pushing to `main` | Protect `main`; commits and pushes on feature branches are allowed | `block` |
| `tool_call` `bash` force-pushing (`--force`, `--force-with-lease`, `-f`, `+refspec`, `--mirror`) | Never rewrite published history | `block` |
| `turn_end` with slice `In progress`, dirty tree, and failing `make check` | Completion guard | `block` with tail of check output (after 3 consecutive failures: `inject` human handoff) |
| `turn_end` with slice `In progress` and a clean tree | Completion guard skips the check | `inject` stage status block, no `make check` |
| non-final `turn_end` | Inject the `[Loom]` stage status block | `inject` |
| `turn_end` with `final: true` | Record usage, close step, format table | `allow` with `report` |
| `session_start` | No workflow state change | `allow` |

## Recorded native payloads

`tests/adapters/fixtures/<harness>/<event>.json` stores recorded native
payloads alongside expected protocol events and decisions, enabling offline
adapter testing with zero harness runtime or model calls.
