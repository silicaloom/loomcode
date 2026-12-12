# US-03 spike report — skill precedence, reviewer mechanics, caller identity, per-agent permissions

| Field | Value |
|---|---|
| Story | US-03 (release plan §3) |
| Scope | Detailed design §6.1/§6.2/§6.3/§9/§13 and §2.2 table; architecture §7/§10; OC-12/OC-13 |
| Host | OpenCode v2.5.1 (`opencode --version`), `@opencode/plugin` 2.5.1 Promise API |
| Model (model-driven cases) | `opencode/mimo-v2.6-flash-free` — OpenCode free model per developer rule (spike/e2e model calls use free models, not paid/quota providers); override: `US03_MODEL` |
| Date | 2026-12-12 |
| Evidence | `transcripts/` (serve suites `serve-main.txt`/`serve-clean.txt`, skill listings, agent listings, model cases m1–m7, `summary.json` provenance index) |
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
`zz03-permbattery` (26 deterministic `ctx.permission.assert` cases: agents ×
actions × session-permission variants incl. session **allow** side,
plugin-tool action names, `subagent` action, and session-vs-project-config
ranking; each raced at 2.5 s so `ask` outcomes record as pending and are
then rejected via `permission.list`/`reply`), `zz03-skillprobe`
(`ctx.skill.list()` snapshot), and `zz03-reviewmech` (steps A–E: wait-on-
idle; create → switchAgent → prompt → wait → context with a direct-call
instruction; create-with-agent control; **step D**: same flow with a *plain*
prompt; **step E**: reviewer session created *with* permissions, shell
attempt + submit). The scratch project's `opencode.jsonc` also defines two
config-file agents (`zz03-cfgshell`: shell deny; `zz03-cfgxform`: shell
allow under a transform deny) and local skills at four candidate discovery
locations, one colliding with the plugin-registered id.

Each serve suite ran **twice**: in this machine's normal config environment
(`serve-main`, user global config present — the US-02 c9 conditions) and
with `OPENCODE_CONFIG_DIR` pointed at an empty scratch directory
(`serve-clean`, host builtins only; data/auth untouched). Resolved agent
rulesets were captured via `opencode debug agents` in both environments
(`debug-agents-main.json` filtered by the driver to shell/edit/zz03-action
entries **with their original array indices preserved** — indices 1–14 in
main listings are external-directory/read entries the filter drops;
`debug-agents-clean.json` full entries, it is short). Seven scripted
`opencode run --standalone` model cases (m1–m7) cross-check the battery
against real model tool calls; marker files are ground truth.

**Run provenance (fix pass).** The serve suites/listings above are from the
final driver run. The m1–m7 transcripts are from the immediately preceding
run of the same driver (probe since extended with battery cases and steps
D/E, which do not touch m-case prompts/tools/agents; transcripts unchanged
from commit `e2fcd7c`): the final run reached the OpenCode **free-usage
limit** before its m-cases produced any model turn (probe setup events
only), so those case transcripts were restored rather than committed as
quota failures. `summary.json` is a provenance index over both runs; the
per-case transcripts are the evidence. The driver hard-asserts the
load-bearing outcomes on rerun (collision winner = local; session-deny and
session-allow battery cases; exactly one step-B submit; all five agents
listed) — a rerun flipping any of those exits nonzero; m2–m7 remain
OBSERVED by design (model behavior).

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
| reviewmech step B (both envs) | create → switchAgent → prompt (direct-call instruction) → wait → context; exactly one `zz03_submit` instructed | **Worked both envs**: `prompt` acked in 2–4 ms (inbox only), `wait` resolved after the turn (12.9 s main / 7.4 s clean in the preceding run; resolved both envs final run), submit executed **exactly once** with ctx `sessionID` == created session and `agent:"zz03-reviewlike"`; idle-session `wait` resolved in ≤1 ms. Step C (create-with-agent, DONE-only prompt): create return carries `agent:"zz03-reviewlike"` and prompt+wait complete — but with no tool call, no execute ctx confirms the agent drove that turn (Nit-level asymmetry; switch+agent is the fully-proven path) |
| reviewmech step D (plain prompt, final run) | same flow, prompt without direct-call instruction | Main: model called `zz03_submit` **directly**, exactly once. Clean: model searched the Code Mode catalog repeatedly (including failed attempts to call `zz03_submit` *inside* Code Mode), submitted **nothing**, wait hit the probe's 60 s race. Elicitation is prompt/model-sensitive; n=1 per cell (F10) |
| reviewmech step E (session permissions, final run) | session created with deny edit/shell/subagent/guarded + allow submit/read; prompt: shell touch, then submit | Shell marker **absent both envs** and no shell-tool call in either E session (main: Code Mode searches only, wait timed out at 60 s; clean: turn produced no tool events — quota-era turn). Submissions 0 both envs: step E does **not** demonstrate submit-under-session-permissions; it is consistent with shell confinement but confounded (combined prompt, elicitation failure, quota). The battery below carries the session-layer claims |
| m2/m3 reviewer-like shell (main env) | transform `shell * deny` agent runs shell commands | **Ran**: final effect `ask` (global layer's `shell * ask` is later in the array) auto-approved under `--auto`; marker files created (m3's write went via shell `printf` — the model-case edit-via-write-tool path was not exercised; edit evidence is the battery's) |
| m7 reviewer-like shell (clean env) | same agent, isolated config | Model found **no shell tool** in its catalog (searched Code Mode in vain) and delegated to a `zz03-cfgxform` subagent, whose config allow ran the command (`effectIn:"allow"`, agent `zz03-cfgxform`). Consistent with deny-final hiding the shell tool; the delegation escape itself is directly observed (F9) |
| m4/m5 `options.permission` tool | `guarded` (`permission:"zz03_guarded"`) prompted under deny-final `zz03-reviewlike` (m4) vs `build` (m5) | m5: executed under build. m4: **not executed** — the model searched via Code Mode (where codemode:false tools are absent regardless, OC-03) and gave up without a direct call attempt; m4 therefore cannot distinguish host-side filtering of a deny-final tool from the model choosing the wrong discovery path. Battery (deterministic): assert `zz03_guarded` under reviewlike = final deny pre-hook; under build = allow. Under the optionless `marker` (m6, agents tested build + reviewlike) and `submit` (reviewmech — despite reviewlike's ruleset denying a `zz03_submit` *action* the optionless tool never consults) the tool is callable; no `evaluate` event ever fired for any plugin-tool call |
| Permission battery (26 cases × 2 envs) | `ctx.permission.assert` matrix | Pattern below (F4/F5). Outcomes differ main↔clean in exactly 5 of 26 cases — the five global-layer-dependent shell cases (`wild-echo`, `wild-git`, `specific-echo`, `reviewlike-echo`, `session-agent-wild-echo`: allow in main, deny in clean); the other 21 are env-invariant, as F4 predicts |
| `evaluate` hook on plugin tools | all model cases | **Never fired** for plugin-tool calls (m1/m4/m5/m6, reviewmech submit); fired for built-in shell/subagent calls and for asserts whose final effect is allow/ask |

Battery pattern (main env → clean env):

- Transform `shell * deny`: lost to later global allow/ask (echo/git → allow);
  final in clean env (→ denied, pre-hook). Transform `edit * deny`: final
  deny in **both** envs (no later layer has an `edit *` rule on this machine).
- Transform *specific* deny `echo zz03specific *`: still lost to global
  `echo *` allow (main) — specificity does not rescue an earlier entry.
- Project-**config** agent `shell * deny`: final deny in both envs (its
  entry is the **last matching shell rule** in the resolved array — idx 95
  of 98 in main, after every global shell rule; 96–97 are browser/skill
  entries the main-env listing filter drops, visible in clean).
- Config `shell * allow` under transform deny: allow wins both envs.
- **Session permissions**: deny side final in both envs over agent ruleset
  and over project-config allow (`sessdeny-shell-agentcfgxform`), including
  when the assert named a different agent (`agent:"build"`), on a
  **plugin-tool action** (`sessdeny-guarded-agentbuild`), and on the
  **`subagent` action** (`sessdeny-subagent`). **Allow side** also wins:
  session `zz03_guarded` allow over reviewlike's agent deny resolved
  `allow` (with and without an agent param), as did session `read` allow
  over the unmatched-`ask` baseline. Session layer ranks above agent and
  above project-config layers (assert-observed; see Limits).
- Unmatched actions on transform-created agents (edit under wild, `read`
  under reviewlike, `zz03_marker`): final effect `ask` in both envs (assert
  pends; `permission.reply reject` clears it). Shell under builtin `build`
  resolved `allow` in both envs (battery `build-echo`/`build-guarded-action`
  outcomes; the `build` agent's own listing was not captured — only the
  five `zz03-*` agents were — so this rests on battery outcomes, while
  config-defined `zz03-cfgshell`'s clean listing does show a builtin
  `* * allow` wildcard entry that transform-created agents lack).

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
  `wait()`. (b) `wait({sessionID})` resolves when the session goes idle
  (≤1 ms on an already-idle session; after the turn otherwise, including a
  turn that submits nothing — step C and step D-clean both ended without a
  submission and the wait still settled by turn end/race) but takes **no
  timeout parameter** — types reading: `ExperimentalSessionWaitInput` is
  `{sessionID}` only (`@opencode/client` promise generated types in the
  installed 2.5.1 dependency tree; not itself transcribed). §6.1 therefore
  races `wait` against a plugin-side bounded timeout and then reads
  `context({sessionID})` (messages array) to confirm the verdict — the
  pre-designed §13 fallback shape. Create-with-`agent` sets the field at
  creation (step C return value; turn-level ctx confirmation only exists
  for the switch path, step B); `create`'s return omits `agent` when
  created bare.
- **F4 — OC-12 mechanism inferred: array order + layer order, last match
  wins.** Resolved ruleset = `[transform entries][host/global config
  entries][project-config agent entries]`, evaluated last-matching-rule-
  wins across the whole array; **session permissions evaluate above the
  agent ruleset and above project-config** (battery, both directions —
  deny over config allow, allow over agent deny). This model is consistent
  with all 52 battery outcomes (26 × 2 envs) and with the tool-originated
  effectIn values in m2/m7; it is **inferred** from listings + outcomes,
  not host-source-verified, and layer boundaries are not labeled in
  `debug agents` output (segmentation read off indices/known config).
  Specificity does not override order (specific-echo main: deny idx0 lost
  to `echo *` allow idx45).
- **F5 — A final deny never reaches the `evaluate` hook (assert-observed).**
  Every deny-final battery case (config, session, uncontested transform)
  shows no hook event and an immediate `Permission denied: <action>`;
  every allow/ask-final case fires the hook with `effectIn` set. No
  tool-originated deny-final plugin-tool call was directly attempted
  (m4 never got there — F7), so for tool-originated calls the boundary is
  observed only from the allow/ask side (m2/m7 hook firings; plugin tools
  never fire it at all). This retro-explains US-02 c9 (global `echo *
  allow` was final, so the hook fired with `effectIn:"allow"`) and refines
  §6.3: the matcher governs only what rulesets let through — the design
  conclusion holds at this weaker, accurate strength.
- **F6 — Registration paths ranked by evidence.** (a) Transform denies:
  environment-dependent (final only where no later layer matches) —
  registration evidence, never sufficient alone. (b) Project-config agent
  permissions: final in both envs (last agent-array layer), but they live
  in the project's `opencode.jsonc`, which LoomCode does not own — not a
  plugin-controlled path. (c) **`session.create` permissions: final in
  both envs, plugin-controlled at reviewer-session creation, and now
  battery-pinned on both sides** (deny over agent/global/config, allow
  over agent deny, on shell/edit/plugin-tool/subagent actions — F4) — the
  pinned primary path for §6.2 deny/allow lists. Remaining extrapolation,
  recorded honestly: session permissions were exercised tool-originated
  only in step E, where the shell marker stayed absent but elicitation
  failed and the clean turn produced no tool events (quota-era) — US-10
  must demonstrate a successful submit inside a permissions-carrying
  reviewer session end-to-end.
- **F7 — Plugin-tool gating is assert-proven, call-site-unseparated.**
  A tool with `options.permission` participates in ruleset evaluation:
  battery asserts against its action deny/allow exactly as the ruleset
  dictates (deterministic, both envs), and the guarded tool ran under
  `build` (m5) but was not called under deny-final `zz03-reviewlike`
  (m4 — model searched Code Mode, where codemode:false tools are absent
  anyway, and gave up without a direct attempt; m4's prompt also differed
  from m5's). Catalog-filtering vs call-time assertion is **not separable**
  from these transcripts, and no `evaluate` event ever fires for plugin
  tools either way. An optionless tool (`marker`, `submit`) is callable
  under the agents tested (build, zz03-reviewlike) regardless of ruleset
  entries naming its would-be action — reviewmech's submit executed under
  reviewlike despite its idx-3 `zz03_submit` deny, because the tool sets
  no `options.permission`. Design consequence (§6.2): permission-name
  every loomcode tool (layer 1 visibility/assertion), keep the F2
  executor caller check primary (layer 2), session permissions above
  both (F6c).
- **F8 — Unmatched is `ask`, and `ask` stalls headless sessions.** On
  transform-created agents, actions with no matching rule resolve `ask`
  (battery: read/edit/zz03_marker rows, both envs). A plugin-created
  reviewer session has no user to answer — US-10's session permissions must
  explicitly allow the read-class actions the reviewer legitimately uses
  (session `read` allow verified in battery; exact action names for
  glob/grep-class tools were not pinned here; `read` was) and
  `loomcode_submit_review` (session allow over agent deny verified on the
  analogous `zz03_guarded` action).
- **F9 — Subagent delegation escapes agent-local denies.** In m7 the
  reviewer-like agent, without a shell tool, spawned a subagent whose own
  ruleset allowed the command. The subagent call itself evaluated
  (`action:"subagent"`, `effectIn:"ask"` under reviewlike; battery:
  session-deny on `subagent` is final) — so the reviewer session
  permissions deny the `subagent` action as well (F6 list). §6.2's
  required-effect table gains this row.
- **F10 — Submit elicitation is prompt/model-sensitive (n=1 per cell;
  transcripts now committed for both shapes).** Plain prompt (step D):
  main env — model called `zz03_submit` directly, exactly once; clean env
  — model searched the Code Mode catalog repeatedly (codemode:false tools
  are absent there, OC-03), tried calling it *inside* Code Mode (failed),
  submitted nothing within the 60 s race. Direct-call instruction
  (step B): exactly one submission in both envs, both runs. Earlier
  development observations of the same failure shape (untranscribed) are
  superseded by step D. `wait` settled correctly in every cell (by turn
  end or by the probe's bounded race — clean step D timed out at 60 s
  while the model was still searching), and zero-submission outcomes were
  countable as zero — the §6.1
  failed-round path works mechanically either way. The §6.1 template
  keeps the direct-call instruction; US-10's e2e must prove elicitation
  for its model rather than assume it.

## Design impact

No architecture change (architecture §5.3 layers unchanged; every outcome
lands on a pre-designed §13 fallback or the primary design). Detailed
design updates in this PR:

- **§6.1**: caller check confirmed primary (F2); session construction =
  create-with-agent (or create+switch — both work at the API level; only
  the switch path carries turn-level ctx confirmation, F3), prompt ack ≠
  completion, `wait` raced against a plugin-side bounded timeout (no host
  timeout parameter, F3), then context confirmation; template gains the
  direct-call instruction (F10). Exact-one counting parses context message
  tool-call parts (US-10 implements; probe ground-truthed executions).
- **§6.2**: enforcement = transform registration **plus** session-create
  permissions as the layer that wins on both sides (F4–F6, battery-pinned;
  tool-originated submit-under-session-perms is US-10's to demonstrate);
  every loomcode tool gets `options.permission` (F7, at the assert-proven
  strength stated there); reviewer session perms deny
  edit/shell/subagent + all write-capable loomcode actions, allow
  `submit_review` + read-class actions (F6/F8/F9). Transform-only denies
  recorded as environment-dependent (main-env shell evidence m2/m3).
- **§6.3**: hook-fires-only-on-nonfinal-deny boundary recorded at
  assert-observed strength (F5); matcher unchanged.
- **§9**: local shadowing confirmed real (F1) → `loomcode_status` warns
  when the listed entry for our skill id has a foreign `path` (guard owned
  by US-07's status tool); discovery locations pinned.
- **§13**: US-03 row resolved → this report; fallbacks selected as above.
- Release plan §6: OC-12 resolved (mechanism F4); OC-02's permission-
  spellings remainder narrowed (glob/grep-class names → US-10); new OC-13
  (skill shadowing) with its owner.

US-01's registered reviewer deny entries stand as registration evidence
(F6a) exactly as OC-12 already framed them; US-10 wires the session layer.

## Limits

- n=1 per model-driven shape, one host (v2.5.1), one model; elicitation
  outcomes are model behavior (F10), battery outcomes deterministic
  (identical across repeated suites except the five predicted
  global-layer-dependent cases, and cross-checked against m2/m7
  tool-originated effectIn values — m5 has no evaluate event, by F7's
  point, and cross-checks nothing about effectIn).
- Main-env outcomes depend on this machine's global config; both listings
  are committed so the layer positions are inspectable, and the clean-env
  suite isolates host builtins. The last-match/layer mechanism is inferred
  from listings + outcomes, not host source (F4) — strength wording is
  aligned to that everywhere.
- `ctx.permission.assert` is plugin-originated; its agreement with
  model-driven shell/subagent evaluations (m2/m7) supports it as the
  battery instrument, but a tool-originated call is the ground truth where
  they could differ (plugin tools never reach the hook — F7; step E's
  tool-originated session-permissions attempt elicited no submit —
  F6c/F10). Battery `assertCase` slices the shared hook log after a 2.5 s
  race without settling the raced promise first — clean in these
  transcripts (reject-pending drains stragglers), fragile in principle on
  rerun; the driver's hard asserts (Method) catch outcome flips.
- Context confirmation was probed by string markers over the returned
  messages plus execute-log ground truth; parsing exact tool-call counts
  out of `SessionMessageInfo` structures is US-10 work.
- Reruns cannot byte-match transcripts (scratch paths, ids, timestamps,
  model wording vary); stable evidence is outcomes, effectIn values,
  listing indices, and marker files. The final run's free-model quota
  exhaustion (Method provenance) is the reason m1–m7 are the preceding
  run's transcripts.
