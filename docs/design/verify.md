# Deterministic Red-Before-Green Verification

Design for `loom/verify.py` and the `loom verify Snn` command (S09, R5, R6,
R14, R15). It is the deterministic gate the `build` stage runs before any
model-based review: every acceptance criterion must be proved by a test that
failed at the slice's red test commit and passes at `HEAD`, and no test,
lint rule, or coverage floor may have been weakened in between.

## Red test commit

A slice records the commit that holds only its failing tests, keyed by slice
id, at `.git/loom/verify` (`S01=<sha>`). `loom verify Snn --record
--test-commit <sha>` writes that marker; `--test-commit <sha>` on a one-off
run overrides it. Without a recorded or explicit commit, `verify` fails
naming the missing marker instead of guessing.

## What verify proves

`verify_slice(project, slice_id, *, test_commit=None)` reads the slice's
acceptance criteria from `backlog.slices`, the `(R<n>)` markers every proving
test carries from `trace.build`, and runs pytest twice in a temporary
`git worktree` (`git worktree add --detach`), removed on exit:

1. **Red.** At the test commit the proving test for each criterion must
   genuinely fail: pytest reports PASSED or FAILED, or the test's own file
   cannot import yet (the normal red state for a slice that adds a new
   module, reported as `ERROR <file>`). A test that passed there, or a node
   pytest never collected at all, proves nothing and is reported by name.
2. **Green.** At `HEAD` the same test must pass. A test that fails at `HEAD`
   is reported as such, naming the criterion.

A slice's proving tests are only the tests in test files it introduced at its
red commit or touched since (`<red>^..HEAD`); a pre-existing test that merely
shares a requirement marker never stands in for a criterion the slice must
prove. Because a criterion names a requirement rather than one test, a
criterion is proved by the slice's own tests carrying that marker that went
red and are green now; a candidate that already passed at the test commit is
never accepted as proof.

Each criterion gets one `Verdict(slice_id, criterion, requirement, test,
red, green)`, even a criterion with no proving test (it is reported with
`test=None` and a `no proving test` problem). `Result.ok` is true only when
there are no problems and every verdict is red-and-green.

`parse_test_ids` reads one passing or failing node id per pytest line,
tolerating pytest's absolute-path prefix, and ignores the trailing count line
so a summary never becomes a test id. `TestRun` keeps three outcomes apart —
`passing`, `failing`, and `errored` (the test's own module failed to import) —
plus `errors` for a node pytest never collected; only `failing` and `errored`
prove a red state, so "the test never ran" can never be read as "the test
failed".

## Anti-weakening

Between the test commit and `HEAD`, `_anti_weakening` fails when:

- a test file present at the test commit is gone at `HEAD`, or a test
  function present there is gone at `HEAD` (the trace of the checked-out test
  commit is compared with the trace at `HEAD`);
- a proving test was **skipped** (`skip`/`skipif`/`xfail` added to its
  decorators) or **loosened** to have no assertion left between the test
  commit and `HEAD`, compared function by function with `ast`. A mechanical
  check cannot judge whether a *rewritten* assertion is weaker, so it flags
  only the unambiguous case (an assertion that existed at the red commit and
  none now); swapping one assertion for another is the reviewer's call, not
  this gate's;
- the selected `ruff` lint rules shrank (the rule set at the test commit is
  compared with `HEAD`, not a fixed baseline, so a repository may start
  smaller but never get smaller during a slice);
- the `COVERAGE_FLOOR` in the `Makefile` was lowered.

`applied_test_dependencies` names the files (`Makefile`, `pyproject.toml`)
whose change could weaken the checks, for a caller that wants to warn
without failing.

## Command

`loom verify Snn [--test-commit <sha>] [--record]` prints one block per
criterion (`red: pass, green: pass` plus its proving test) and exits 1 with
every problem on stderr when anything is unproven or weakened. With `--record`
it first writes the test commit marker. It runs zero model calls and touches no network: it invokes only `git` and
`python3 -m pytest` locally (R15), so the gate is cheap enough to run before
the model-based review (R14). `loom review` runs `make check` and `make e2e`
itself and then calls `verify` as its second gate.

`loom review` calls `verify` as its second gate: a red tree reports the
failing check and never reaches the reviewer.
