# US-03 spike report — skill precedence, reviewer mechanics, caller identity, per-agent permissions

| Field | Value |
|---|---|
| Story | US-03 (release plan §3) |
| Scope | Detailed design §6.1/§6.2/§9/§13; architecture §7/§10; OC-12 |
| Host | OpenCode v2.5.1 (`opencode --version`), `@opencode/plugin` 2.5.1 Promise API |
| Model (model-driven cases) | `opencode/mimo-v2.6-flash-free` — OpenCode free model per developer rule (spike/e2e model calls use free models, not paid/quota providers); override: `US03_MODEL` |
| Date | 2026-12-12 |
| Evidence | `transcripts/` (serve suites `serve-main.txt`/`serve-clean.txt`, skill listings, agent listings, model cases m1–m7, `summary.json`) |
| Harness | `run-spike.mjs` + throwaway probe plugin in `probe/` (not product code; QG-3 N/A) |

## Questions

1. Does a project-local skill with our id override the plugin registration?
   (§9 — guard needed?)
2. Can tool executors identify the calling agent/session? (§6.1 caller check)
3. Does `ctx.session.wait` reliably await reviewer completion? (§6.1)
4. Are per-agent permission rulesets enforced as §6.2 requires — including
   OC-12's open precedence question (transform denies lost on this host
   config: why, and which registration path actually wins)?

## Method

The probe plugin registers tools (`marker` optionless, `guarded` with
`options.permission`, `submit`), agents (`zz03-denied-wild`,
`zz03-denied-specific`, `zz03-cfgxform`, `zz03-reviewlike` — all via
transform), one skill (`zz03-skill`) plus a duplicate-id pair, a log-only
permission `evaluate` hook (never changes effects), and three commands:
`zz03-permbattery` (20 deterministic `ctx.permission.assert` cases: agents ×
actions × session-permission variants, each raced at 2.5 s so `ask` outcomes
record as pending and are then rejected via `permission.list`/`reply`),
`zz03-skillprobe` (`ctx.skill.list()` snapshot), and `zz03-reviewmech`
(create → switchAgent / create-with-agent → prompt → wait → context, plus a
wait-on-idle case). The scratch project's `opencode.jsonc` also defines two
config-file agents (`zz03-cfgshell`: shell deny; `zz03-cfgxform`: shell allow
under a transform deny) and local skills at four candidate discovery
locations, one colliding with the plugin-registered id.

Each serve suite ran **twice**: in this machine's normal config environment
(`serve-main`, user global config present — the US-02 c9 conditions) and with
`OPENCODE_CONFIG_DIR` pointed at an empty scratch directory (`serve-clean`,
host builtins only; data/auth untouched). Resolved agent rulesets were
captured via `opencode debug agents` in both environments
(`debug-agents-main.json` filtered to relevant entries with original
indices; `debug-agents-clean.json` full — it is short). Seven scripted
`opencode run --standalone` model cases (m1–m7) cross-check the battery
against real model tool calls; marker files are ground truth.

Reproduce: `node docs/spikes/us-03/run-spike.mjs` (needs the `opencode`
binary on PATH and a configured provider for the model/reviewer cases; the
batteries need no model turn).

## Results

| Case | Probe | Outcome |
|---|---|---|
| Skill collision | plugin `editor.add` id `zz03-skill` vs local `.opencode/skills/zz03-skill/SKILL.md` | **Local wins** in both environments: `/api/skill` and `ctx.skill.list()` return the local path/content (`LOCAL_COLLISION_MARKER`); the plugin entry is shadowed silently (`skill-listing-*.json`) |
| Skill discovery locations | distinct ids at four locations | Discovered: `.opencode/skills/<id>/SKILL.md`, `.opencode/skill/<id>/SKILL.md`, `.opencode/skills/<id>.md`. **Not** discovered: project-root `skills/<id>/SKILL.md` (LoomCode's own `skills/` loads only via its plugin registration) |
| Duplicate `editor.add` | same id added twice in one transform | No error; **last add wins** (`DUP_SECOND_MARKER`), already visible in `editor.list()` inside the transform |
| m1 caller identity (build) | `zz03_marker` execute context vs `execute.before` hook | **Match**: ctx `{sessionID, agent:"build", messageID, id, signal, progress, tool}` equals the hook's session/agent/call ids |
| reviewmech (both envs) | create → switchAgent → prompt → wait → context; exactly one `zz03_submit` instructed | **Worked both envs**: `prompt` acked in 2–4 ms (inbox only), `wait` resolved after the turn (12.9 s main / 7.4 s clean), submit executed **exactly once** with ctx `sessionID` == created session and `agent:"zz03-reviewlike"`; idle-session `wait` resolved in ≤1 ms; create-with-agent (`stepC`) also sets the agent at creation |
| m2/m3 reviewer-like shell (main env) | transform `shell * deny` agent runs shell commands | **Ran**: final effect `ask` (global layer's `shell * ask` is later in the array) auto-approved under `--auto`; marker files created. Transform deny alone does **not** confine shell on this config |
| m7 reviewer-like shell (clean env) | same agent, isolated config | **No shell tool offered** to the model (it searched the Code Mode catalog in vain) and delegated to a `zz03-cfgxform` subagent, whose config allow ran the command (`effectIn:"allow"`, agent `zz03-cfgxform`) — subagent delegation is an escape hatch unless the `subagent` action is denied |
| m4/m5 `options.permission` tool | `guarded` (`permission:"zz03_guarded"`) under deny-final `zz03-reviewlike` (m4) vs `build` (m5) | m4: model could not find/call it (Code Mode searches, then refused to substitute) — never executed. m5: executed under build. Battery: assert `zz03_guarded` under reviewlike = final deny (pre-hook); under build = allow. Under the optionless `marker` (m6, and `submit` in reviewmech) the tool is callable under **any** agent |
| Permission battery (20 cases × 2 envs) | `ctx.permission.assert` matrix | Pattern below (F4/F5); identical outcomes across both runs of the deterministic battery |
| `evaluate` hook on plugin tools | all model cases | **Never fired** for plugin-tool calls (m1/m4/m5/m6, reviewmech submit); fired for built-in shell/subagent calls and for asserts whose final effect is allow/ask |

Battery pattern (main env → clean env):

- Transform `shell * deny`: lost to later global allow/ask (echo/git → allow);
  final in clean env (→ denied, pre-hook). Transform `edit * deny`: final
  deny in **both** envs (no later layer has an `edit *` rule on this machine).
- Transform *specific* deny `echo zz03specific *`: still lost to global
  `echo *` allow (main) — specificity does not rescue an earlier entry.
- Project-**config** agent `shell * deny`: final deny in both envs (its entry
  is **last** in the resolved array, idx 95/98 main, after every global rule).
- Config `shell * allow` under transform deny: allow wins both envs.
- **Session permissions** (`session.create({permissions:[shell/edit deny]})`):
  final deny in both envs, including when the assert named a *different*
  agent (`agent:"build"`) — the session layer sits above the agent ruleset.
- Unmatched actions on transform-created agents (edit under wild, `read`
  under reviewlike, `zz03_marker`): final effect `ask` in both envs (assert
  pends; `permission.reply reject` clears it). Shell under builtin `build`
  resolved `allow` (builtin wildcard allowance config-defined/builtin agents
  carry and transform-created ones lack — cf. clean listings).

## Findings

- **F1 — Skill shadowing is real and silent.** A project-local skill with the
  same id (`.opencode/skills/<id>/SKILL.md` et al.) replaces the plugin's
  registration in every listing; nothing warns. Detection is feasible:
  `ctx.skill.list()` returns the winning entry with `path` and `content`, so
  `loomcode_status` can flag `path ≠` the plugin's own SKILL.md (the §13
  fallback — now selected, not optional). Duplicate adds inside one
  transform are last-wins with no error.
- **F2 — Caller identity is reliable (both directions).** Tool execute `ctx`
  exposes `sessionID`/`agent`/`messageID`/`id`; in reviewmech they equalled
  the plugin-created session id and the switched agent. The §6.1 executor
  check for `loomcode_submit_review` is primary mechanism, not fallback.
- **F3 — Session mechanics work, with two sharp edges.** (a) `prompt()`
  returns an inbox ack in milliseconds — completion must be awaited via
  `wait()`. (b) `wait({sessionID})` has **no timeout parameter** (types:
  `{sessionID}` only) and resolves when the session goes idle (≤1 ms on an
  already-idle session; after the turn otherwise, including a turn that ends
  without submitting). §6.1 therefore races `wait` against a plugin-side
  bounded timeout and then reads `context({sessionID})` (messages array) to
  confirm the verdict — the pre-designed §13 fallback shape. Create-with-
  `agent` and create+`switchAgent` both work; `create`'s return omits
  `agent` until a switch (or create-with-agent) sets it.
- **F4 — OC-12 mechanism pinned: array order + layer order, last match wins.**
  Resolved ruleset = `[transform entries][host/global config entries]
  [project-config agent entries]`, evaluated last-matching-rule-wins across
  the whole array (listings `debug-agents-*.json` + 40 battery outcomes are
  consistent; specificity does not override order — F4 battery rows above).
  **Session permissions evaluate above the agent ruleset** (deny held even
  for `agent:"build"` asserts in a session carrying deny permissions).
- **F5 — A final deny never reaches the `evaluate` hook.** Every
  pre-hook `Permission denied: <action>` battery case (config deny, session
  deny, uncontested transform deny) shows no hook event; the hook fires only
  when the resolved effect is `allow`/`ask` (`effectIn` set). This retro-
  explains US-02 c9 (the winning rule there was global `echo * allow`, so
  the hook fired with `effectIn:"allow"`; the §6.3 "configured deny is
  final" sentence was right about *effective* denies, wrong only in
  assuming transform registration produces them) and refines §6.3: the
  matcher only ever sees commands the rulesets did not already deny —
  exactly the documented layering, now with the boundary observed.
- **F6 — Registration paths ranked by evidence.** (a) Transform denies:
  environment-dependent (final only where no later layer matches) —
  registration evidence, never sufficient alone. (b) Project-config agent
  permissions: final in both envs (last layer of the agent array), but they
  live in the project's `opencode.jsonc`, which LoomCode does not own —
  not a plugin-controlled path. (c) **`session.create` permissions: final
  in both envs and plugin-controlled at reviewer-session creation — the
  pinned primary path for §6.2** (deny edit/shell/subagent and every
  write-capable loomcode action; explicitly allow `loomcode_submit_review`
  and the read-class actions, since unmatched ⇒ `ask` would stall a
  headless reviewer session — F8).
- **F7 — Permission-named plugin tools are gated; optionless tools are not.**
  A tool with `options.permission` participates in ruleset evaluation
  (battery deny/allow + m4/m5 call outcomes; a deny-final tool was not
  discoverable by the model under that agent). A tool without it (`marker`,
  `submit`) is callable under every agent tested and produces no
  `evaluate` event. Whether gating acts at model-visible-catalog filtering,
  call-time assertion, or both is not separable from these transcripts
  (the hook never fires for plugin tools either way) — so §6.2 keeps the
  executor caller check (F2) as the enforcement backstop and treats
  permission-naming as the visibility/assertion layer. The `options.
  permission` string is the plugin's own choice of action name (probe used
  `zz03_guarded`; battery asserts against that name behaved as the ruleset
  dictates).
- **F8 — Unmatched is `ask`, and `ask` stalls headless sessions.** On
  transform-created agents, actions with no matching rule resolve `ask`
  (battery: read/edit/zz03_marker rows, both envs). A plugin-created
  reviewer session has no user to answer — US-10's session permissions must
  explicitly allow the read-class actions the reviewer legitimately uses
  (exact action names for glob/grep-class tools were not pinned here;
  `read` was) and `loomcode_submit_review`.
- **F9 — Subagent delegation escapes agent-local denies.** In m7 the
  reviewer-like agent, denied shell visibility, spawned a subagent whose
  own ruleset allowed the command. The subagent call itself evaluated
  (`action:"subagent"`, `effectIn:"ask"` under reviewlike) — so the
  reviewer session permissions must deny the `subagent` action as well
  (F6 list). §6.2's required-effect table gains this row.
- **F10 — Model elicitation of the submit tool is prompt-sensitive
  (observed, n=1 per shape).** With a plain "call zz03_submit" prompt the
  main-env reviewmech model hunted the Code Mode catalog (codemode:false
  tools are absent there, OC-03) and submitted nothing in 24 s; with the
  explicit "call it directly, do not use execute/search" instruction the
  identical flow submitted exactly once in both envs. The §6.1 fixed
  template must carry that direct-call instruction (it now does, via this
  spike's design update); US-10's e2e must prove elicitation for its model
  rather than assume it. Note `wait` still resolved correctly at turn end
  in the failed-elicitation run, and submissions were countable as zero —
  the failed-round path (§6.1) works mechanically either way.

## Design impact

No architecture change (architecture §5.3 layers unchanged; every outcome
lands on a pre-designed §13 fallback or the primary design). Detailed
design updates in this PR:

- **§6.1**: caller check confirmed primary (F2); session construction =
  create-with-agent (or create+switch — both proven), prompt ack ≠
  completion, `wait` raced against a plugin-side bounded timeout (no host
  timeout parameter, F3), then context confirmation; template gains the
  direct-call instruction (F10). Exact-one counting parses context message
  tool-call parts (US-10 implements; probe ground-truthed executions).
- **§6.2**: enforcement = transform registration **plus** session-create
  permissions as the layer that actually wins (F4–F6); every loomcode tool
  gets `options.permission` (F7); reviewer session perms deny
  edit/shell/subagent + all write-capable loomcode actions, allow
  `submit_review` + read-class actions (F6/F8/F9). Transform-only denies
  recorded as environment-dependent (main-env shell evidence m2/m3).
- **§6.3**: hook-fires-only-on-nonfinal-deny boundary recorded (F5);
  matcher unchanged.
- **§9**: local shadowing confirmed real (F1) → `loomcode_status` warns
  when the listed entry for our skill id has a foreign `path` (guard owned
  by US-07's status tool); discovery locations pinned.
- **§13**: US-03 row resolved → this report; fallbacks selected as above.
- Release plan §6: OC-12 resolved (mechanism F4); new OC-13 (skill
  shadowing) with its owner.

US-01's registered reviewer deny entries stand as registration evidence
(F6a) exactly as OC-12 already framed them; US-10 wires the session layer.

## Limits

- n=1 per model-driven shape, one host (v2.5.1), one model; elicitation
  outcomes are model behavior (F10), battery outcomes deterministic
  (identical across the two serve suites' perm cases, and cross-checked
  against m2/m5/m7 effectIn values).
- Main-env outcomes depend on this machine's global config; both listings
  are committed so the layer positions are inspectable, and the clean-env
  suite isolates host builtins. The last-match/layer mechanism is inferred
  from listings + outcomes, not host source.
- `ctx.permission.assert` is plugin-originated; its agreement with
  model-driven shell/subagent evaluations (m2/m5/m7) supports using it as
  the battery instrument, but a tool-originated call is the ground truth
  where they could differ (plugin tools never reach the hook — F7).
- Context confirmation was probed by string markers over the returned
  messages plus execute-log ground truth; parsing exact tool-call counts
  out of `SessionMessageInfo` structures is US-10 work.
- Reruns cannot byte-match transcripts (scratch paths, ids, timestamps,
  model wording vary); stable evidence is outcomes, effectIn values,
  listing indices, and marker files.
