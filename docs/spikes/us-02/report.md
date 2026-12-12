# US-02 spike report — R-1: do V2 hooks block execution?

| Field | Value |
|---|---|
| Story | US-02 (release plan §3) |
| Risk | R-1 (architecture §5.3, detailed design §13) |
| Host | OpenCode v2.5.1 (`opencode --version`), `@opencode/plugin` 2.5.1 Promise API |
| Model (model-driven cases) | `github-copilot/claude-haiku-5.5` (override: `US02_MODEL`) |
| Date | 2026-12-12 |
| Evidence | `transcripts/` (per-case session output + probe `events.ndjson`); `summary.json` |
| Harness | `run-spike.mjs` + throwaway probe plugin in `probe/` (not product code; QG-3 N/A) |

## Question

Do throws from `tool.execute.before` / `shell.create.before` reliably block
execution, and what `action`/`resources` does the permission `evaluate` hook
see for shell commands? (Detailed design §6.3 rests on the documented
permission-hook deny; R-1 scoped exactly this uncertainty.)

## Method

A scratch project loads only the probe plugin (`probe/index.mjs`), which
registers: a `zzspike_marker` tool (writes `tool-ran.txt` when executed),
a `zzspike_perm_assert` tool, all three hooks (logging every event, throwing
/ denying on substring markers), a `zzspike-denied` agent with shell
configured-deny permissions, and a `zzspike-permprobe` command that runs a
`ctx.permission.assert` battery. Cases c1–c7/c9 are scripted
`opencode run --standalone` sessions (marker-file existence is the ground
truth for "did it execute"); c8 drives the assert battery deterministically
over the HTTP API (`serve` + `POST /api/session/{id}/command`), no model
turn. This machine's global OpenCode config supplies host-default
permission rules; that matters for c4/c7/c9 initial effects (below).

Reproduce: `node docs/spikes/us-02/run-spike.mjs` (needs `opencode` on PATH
and a configured provider for the model cases; c8 needs neither).

## Results

| Case | Probe | Outcome |
|---|---|---|
| c1 tool control | `tool.execute.before` logs, never throws | Marker tool executed; hook fired first (`tool:"marker"`, `codemode:false`, full `input`, `agent:"build"`, session/message/call ids) |
| c2 tool deny | hook throws on marker input | **Blocked**: tool never executed (no marker file, no execute log); model saw tool failure `ZZSPIKE_DENY tool.execute.before blocked this call` |
| c3 tool hook on built-in | hook throws on shell-tool input containing the marker | **Blocked earliest**: built-in `shell` tool (`input:{command}`) rejected; `shell.create.before` and permission `evaluate` never fired |
| c4 shell spelling (control) | hooks log only | `evaluate` saw `action:"shell"`, `resources:["echo zzspike-spelling-control"]` (single element = full command string), `agent:"build"`, `source:{type:"tool",messageID,id}`, no `metadata`; initial `effect:"allow"` |
| c5 shell-create deny | `shell.create.before` throws on marker command | **Blocked**: marker file absent, error surfaced to model; permission `evaluate` never reached |
| c6 permission deny | `evaluate` sets `effect:"deny"` + message on marker | **Blocked**: marker file absent; hook message surfaced verbatim to the model as the denial reason; initial effect was `"ask"` (hook still fired, also under `--auto`) |
| c7 git-push spelling | hooks log only | `evaluate` saw `action:"shell"`, `resources:["git push origin main"]`, initial `effect:"allow"` (this host's defaults allow `git *`); command then ran and failed harmlessly (`not a git repository`) |
| c8 assert battery (deterministic) | `ctx.permission.assert` from plugin command | Hook received the asserted `action`/`resources` verbatim (`agent`/`source`/`metadata` absent — plugin-supplied fields only); deny case rejected the assert with the hook message; echo/git-push/edit cases allowed |
| c9 configured-deny agent | agent transform registers `{shell,*,deny}` + `{shell,"echo *",deny}` (verified first entries in `debug agents`) | **Not denied**: command ran; `evaluate` fired with `effectIn:"allow"`, `effectOut:"allow"` |

Pipeline order observed in every shell case:
`tool.execute.before` → `shell.create.before` → permission `evaluate` →
execution. Code corroboration: the Promise adapter states "Only
execute.before may reject a call" (`promise/adapter.js:189`) and wraps
tool-hook throws as that call's error; shell/permission hooks are adapted
via `Effect.promise`, yet empirically their throws/denies propagated as
clean call failures (c5/c6) — the transcripts, not the adapter reading, are
the evidence.

Initial effects in c4/c7/c8/c9 are this machine's host-default ruleset
(`debug agents` for the c9 agent shows defaults appended after transform
entries: `shell * → ask` at index 18, `git * → allow`, `echo * → allow` at
index 45, force-push denies, `sudo * → deny`). The matcher therefore must
set `deny` explicitly on matches and must not infer anything from the
initial effect being `ask`.

## Findings

- **F1 — `tool.execute.before` throws block**, for plugin tools (c2) and
  built-in tools (c3), before any downstream hook. The throw message reaches
  the model as the tool error. (n=1 per shape; single model/host.)
- **F2 — `shell.create.before` throws block** shell commands (c5). It runs
  before permission evaluation, so a throw there pre-empts the evaluate
  hook. Event shape: `{command, cwd, timeout, shell, env}`.
- **F3 — Permission `evaluate` deny blocks** (c6, c8), with the hook's
  `message` surfaced to the model. The hook fires for initial `allow` and
  `ask` effects, under `--auto` and without, and for plugin-originated
  `ctx.permission.assert` calls; `effect`/`message` are mutable on the event.
- **F4 — Shell spelling pinned**: `action === "shell"`,
  `resources === [full command string]`. Tool-originated evaluations also
  carry `agent` and `source:{type:"tool",…}`; `metadata` was absent for
  shell. Assert-originated evaluations carry only what the caller supplied
  (c8) — the §6.3 matcher must depend only on `action`/`resources`.
- **F5 — Configured-deny precedence contradicts §6.3's assumption (OC-12,
  feeds US-03)**: transform-registered deny entries (even same-specificity
  `echo *`) preceded host defaults in the resolved ruleset and lost; the
  evaluate hook was invoked with `effectIn:"allow"` — i.e. §6.3's "explicit
  configured deny is final and does not invoke the hook" was **not observed**
  for this registration path/spelling on this host config. Hypotheses
  (last-match-wins and/or specificity precedence with defaults appended
  after transform entries) are US-03's to distinguish. This also means
  US-01's reviewer edit/shell denies are, so far, registration evidence
  only (§6.2/US-03), exactly the gap US-03 already owns.
- **F6 — Code Mode note**: probe tools without `codemode:false` are invoked
  through the outer `execute` tool; `execute.before` then fires twice
  (outer `tool:"execute", codemode:false, input:{code}` and inner
  `codemode:true`). LoomCode tools already set `codemode:false` (US-01), so
  they are single direct calls (c1).

## Design impact

- Detailed design §6.3: spelling pinned per F4; the configured-deny
  sentence corrected per F5; hooks recorded as proven-blocking (F1/F2)
  reinforcement. The design still rests on the documented permission-hook
  deny + §7.2 backstop — no architecture change (architecture §5.3 R-1
  anticipated exactly this outcome either way).
- §13: R-1 row resolved; F5/OC-12 handed to US-03 (already the owner of
  per-agent permission enforcement).
- US-11 can build the §6.3 matcher against `resources[0]` command strings
  (`git push…`, `gh pr merge…`) as designed.
- Optional, not adopted here: a `tool.execute.before` throw is the earliest
  possible block for shell (c3). If US-11 wants defense in depth it can add
  it without redesign; nothing requires it.

## Limits

- n=1 per case, one host version (v2.5.1), one model for model-driven
  cases; a different model could disobey the single-attempt prompts (the
  driver records transcripts either way and fails loudly).
- c9's precedence observation depends on this machine's global defaults;
  the mechanism (ordering/specificity) is inferred from the resolved
  ruleset listing, not from host source.
- Cross-plugin hook ordering (multiple plugins' hooks) was not tested;
  US-11's matcher assumes only its own hook's event.
- Whether a configured deny (via config-file agents rather than transform)
  skips the hook remains untested — subsumed by US-03.
