import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateShellCommand,
  inspectShellCommand,
} from "../../src/core/guard/index.ts";

describe("evaluateShellCommand — main branch guard", () => {
  const deniedAlways: readonly { cmd: string; label: string }[] = [
    // Direct push / force-push / delete targeting main
    { cmd: "git push origin main", label: "direct push main" },
    { cmd: "git push origin +main", label: "force refspec +main" },
    { cmd: "git push origin HEAD:main", label: "push HEAD:main" },
    {
      cmd: "git push origin feat:refs/heads/main",
      label: "push feat:refs/heads/main",
    },
    {
      cmd: "git push origin +HEAD:refs/heads/main",
      label: "force push +HEAD:refs/heads/main",
    },
    { cmd: "git push -f origin main", label: "push -f main" },
    { cmd: "git push --force origin main", label: "push --force main" },
    {
      cmd: "git push --force-with-lease origin main",
      label: "push --force-with-lease main",
    },
    {
      cmd: "git push --force-if-includes origin main",
      label: "push --force-if-includes main",
    },
    { cmd: "git push origin :main", label: "delete :main" },
    {
      cmd: "git push origin :refs/heads/main",
      label: "delete :refs/heads/main",
    },
    { cmd: "git push --delete origin main", label: "push --delete main" },
    { cmd: "git push -d origin main", label: "push -d main" },
    { cmd: "git push --all", label: "push --all" },
    { cmd: "git push --branches", label: "push --branches" },
    { cmd: "git push --mirror", label: "push --mirror" },
    {
      cmd: "git push --repo origin main",
      label: "push --repo origin main",
    },
    {
      cmd: "git push --repo=origin main",
      label: "push --repo=origin main",
    },
    { cmd: "git push origin $BRANCH", label: "dynamic refspec $BRANCH" },
    {
      cmd: 'git push origin "${BRANCH}"',
      label: "dynamic quoted refspec ${BRANCH}",
    },
    {
      cmd: "git -C repo push origin main",
      label: "git -C global flag before push",
    },
    {
      cmd: "git --git-dir=.git push origin main",
      label: "git --git-dir= global flag before push",
    },
    {
      cmd: "/usr/bin/git push origin main",
      label: "absolute path to git binary",
    },
    { cmd: "GIT_TRACE=1 git push origin main", label: "env var prefix" },
    { cmd: "env git push origin main", label: "env wrapper" },
    { cmd: "command git push origin main", label: "command wrapper" },
    { cmd: "sudo git push origin main", label: "sudo wrapper" },
    { cmd: "exec git push origin main", label: "exec wrapper" },

    // Local deletion / force-move / rename of main
    { cmd: "git branch -d main", label: "branch -d main" },
    { cmd: "git branch -D main", label: "branch -D main" },
    { cmd: "git branch --delete main", label: "branch --delete main" },
    { cmd: "git branch -f main HEAD", label: "branch -f main" },
    { cmd: "git branch --force main HEAD", label: "branch --force main" },
    { cmd: "git branch -M feat main", label: "branch -M feat main" },
    { cmd: "git branch -m main backup", label: "branch -m main backup" },
    { cmd: "git branch -D $BRANCH", label: "branch -D dynamic ref" },
    {
      cmd: "git update-ref -d refs/heads/main",
      label: "update-ref delete main",
    },
    {
      cmd: "git update-ref refs/heads/main HEAD",
      label: "update-ref move main",
    },
    { cmd: "git update-ref $REF HEAD", label: "update-ref dynamic ref" },

    // Explicit tag targeting main
    { cmd: "git tag v0.1.0 main", label: "tag main" },
    { cmd: 'git tag -a v0.1.0 -m "v0.1.0" main', label: "annotated tag main" },
    {
      cmd: "git tag -f v0.1.0 refs/heads/main",
      label: "force tag refs/heads/main",
    },

    // Chaining, branch switch, substitutions, wrappers, eval
    { cmd: "echo ok && git push origin main", label: "chained with &&" },
    { cmd: "false || git push origin main", label: "chained with ||" },
    { cmd: "echo ok; git push origin main", label: "chained with ;" },
    { cmd: "echo ok | git push origin main", label: "chained with |" },
    { cmd: "echo ok\ngit push origin main", label: "newline separated" },
    { cmd: "echo $(git push origin main)", label: "command substitution $()" },
    { cmd: "echo `git push origin main`", label: "backtick substitution" },
    { cmd: 'bash -c "git push origin main"', label: "bash -c double quoted" },
    { cmd: "sh -c 'git branch -D main'", label: "sh -c single quoted" },
    { cmd: 'zsh -c "git tag v0.1.0 main"', label: "zsh -c double quoted" },
    { cmd: 'eval "git push origin main"', label: "eval static string" },
    { cmd: 'eval "$CMD"', label: "eval dynamic variable" },
    {
      cmd: 'bash -c "git push origin $BRANCH"',
      label: "bash -c dynamic refspec",
    },
    {
      cmd: 'bash -c "$CMD"',
      label: "bash -c dynamic script",
    },
    {
      cmd: 'bash -c -- "git push origin main"',
      label: "bash -c -- static script",
    },
    {
      cmd: 'echo "git push origin main" | bash',
      label: "piped command into bash",
    },
    {
      cmd: 'bash <<< "git push origin main"',
      label: "herestring into bash",
    },
    {
      cmd: 'env -S "git push origin main"',
      label: "env -S split string",
    },
    {
      cmd: 'env --split-string="git push origin main"',
      label: "env --split-string=",
    },
    {
      cmd: "(cd repo && git push origin main)",
      label: "subshell push main",
    },
    {
      cmd: "{ git push origin main; }",
      label: "brace group push main",
    },
    {
      cmd: "git push origin main>/dev/null",
      label: "attached output redirection on main",
    },
    {
      cmd: "cat <(git push origin main)",
      label: "process substitution push main",
    },
    {
      cmd: "if true; then git push origin main; fi",
      label: "if/then compound keyword",
    },
    {
      cmd: "! git push origin main",
      label: "negated git push main",
    },
    {
      cmd: "g\\\nit push origin main",
      label: "backslash-newline continuation",
    },
    {
      cmd: "git branch -Df main",
      label: "combined short flags branch -Df main",
    },
    {
      cmd: "git branch -fM feat main",
      label: "combined short flags branch -fM feat main",
    },
    {
      cmd: "git tag v0.1.0 $REF",
      label: "dynamic tag target $REF",
    },
    {
      cmd: "git update-ref --stdin",
      label: "update-ref --stdin",
    },
    {
      cmd: "git -C other merge feat",
      label: "git -C repo override on branch-dependent merge",
    },
    {
      cmd: "git --git-dir=/tmp/repo/.git push",
      label: "git --git-dir repo override on bare push",
    },
    {
      cmd: "git checkout main && git merge feat",
      label: "checkout main then merge",
    },
    {
      cmd: "git checkout main; git merge feat",
      label: "checkout main ; merge feat",
    },
    {
      cmd: "git checkout - && git merge feat",
      label: "checkout - makes branch unknown before merge",
    },
    {
      cmd: "git switch -c $BRANCH && git merge feat",
      label: "dynamic switch -c makes branch unknown before merge",
    },
    {
      cmd: "git checkout main && echo $(git merge feat)",
      label: "checkout main before command substitution merge",
    },
    {
      cmd: 'git checkout main && env -S "git merge feat"',
      label: "checkout main before env -S merge",
    },
    {
      cmd: 'env -S "git push" origin main',
      label: "env -S with trailing origin main args",
    },
    {
      cmd: 'env -S "git" push origin main',
      label: "env -S with split git executable and trailing args",
    },
    {
      cmd: 'env -iS "git push origin main"',
      label: "env combined short flag -iS",
    },
    {
      cmd: "env -P /usr/bin git push origin main",
      label: "env -P value flag before git",
    },
    {
      cmd: "env -C /tmp/other git merge feat",
      label: "env -C cwd override on branch-dependent merge",
    },
    {
      cmd: "sudo -D /tmp/other git merge feat",
      label: "sudo -D cwd override on branch-dependent merge",
    },
    {
      cmd: "git -C/tmp/other merge feat",
      label: "attached git -C<dir> override on merge",
    },
    {
      cmd: 'bash -o pipefail -c "git push origin main"',
      label: "bash -o pipefail before -c",
    },
    {
      cmd: 'bash -O extglob -c "git push origin main"',
      label: "bash -O extglob before -c",
    },
    {
      cmd: 'bash --rcfile /dev/null -c "git push origin main"',
      label: "bash --rcfile before -c",
    },
    {
      cmd: "git checkout -Bmain && git merge feat",
      label: "attached checkout -Bmain before merge",
    },
    {
      cmd: "git switch -Cmain && git merge feat",
      label: "attached switch -Cmain before merge",
    },
    {
      cmd: "git checkout --detach HEAD && git merge feat",
      label: "checkout --detach HEAD before merge",
    },
    {
      cmd: "git push origin 'refs/heads/*:refs/heads/*'",
      label: "wildcard refspec targeting all branches",
    },
    {
      cmd: "git push origin '+refs/heads/*:refs/heads/*'",
      label: "forced wildcard refspec targeting all branches",
    },
    {
      cmd: "git push origin {main,feat}",
      label: "brace expansion push {main,feat}",
    },
    {
      cmd: "git push origin refs/heads/{main,feat}",
      label: "brace expansion push refs/heads/{main,feat}",
    },
    {
      cmd: "git branch -D {main,old}",
      label: "brace expansion branch delete {main,old}",
    },
    {
      cmd: "git push origin heads/main",
      label: "push heads/main alias",
    },
    {
      cmd: "git push origin HEAD:heads/main",
      label: "push HEAD:heads/main alias",
    },
    {
      cmd: "cd /path/to/repo && git merge feat",
      label: "cd before branch-dependent merge",
    },
    {
      cmd: "cd /path/to/repo && git push",
      label: "cd before bare push",
    },
    {
      cmd: "cd /path/to/repo && git tag v0.1.0",
      label: "cd before mutating tag",
    },
    {
      cmd: "pushd /path/to/repo && git merge feat",
      label: "pushd before branch-dependent merge",
    },
    {
      cmd: "env -iC /tmp/other git merge feat",
      label: "env clustered -iC cwd override on merge",
    },
    {
      cmd: "env -iu FOO git push origin main",
      label: "env clustered -iu before git push main",
    },
    {
      cmd: "echo hi ># && git push origin main",
      label: "redirection target named # is not a comment",
    },
    {
      cmd: 'eval "git checkout main" && git merge feat',
      label: "eval checkout main propagates to subsequent merge",
    },
    {
      cmd: 'env -S "git checkout main" && git merge feat',
      label: "env -S checkout main propagates to subsequent merge",
    },
    {
      cmd: 'eval "cd /path/to/repo" && git merge feat',
      label: "eval cd propagates cwd override to subsequent merge",
    },
    {
      cmd: 'env -S "-i git push origin main"',
      label: "env -S leading -i option before push main",
    },
    {
      cmd: 'env -S "-- git push origin main"',
      label: "env -S leading -- option terminator before push main",
    },
    {
      cmd: 'env -S "-C /tmp/other git merge feat"',
      label: "env -S leading -C cwd override before merge",
    },
    {
      cmd: 'env -S "- git push origin main"',
      label: "env -S leading standalone - before push main",
    },
    {
      cmd: "env - git push origin main",
      label: "env standalone - before push main",
    },
    {
      cmd: "eval -- git push origin main",
      label: "eval -- option terminator before push main",
    },
    {
      cmd: "eval -- git checkout main && git merge feat",
      label: "eval -- checkout main then merge",
    },
    {
      cmd: 'env -S "-i git checkout main"; git merge feat',
      label: "env -S -i checkout main before ; merge",
    },
    {
      cmd: 'env -S "-- git checkout main"; git merge feat',
      label: "env -S -- checkout main before ; merge",
    },
    {
      cmd: "eval -- git checkout main; git merge feat",
      label: "eval -- checkout main before ; merge",
    },
    {
      cmd: `env -S '-S "git push origin main"'`,
      label: "nested env -S split string push main",
    },
    {
      cmd: "git checkout - && git checkout task/1-walking-skeleton && echo ok; git merge feat",
      label: "unknown checkout - invalidates trust across later ;",
    },
    {
      cmd: "git switch main && git tag v0.1.0",
      label: "switch main then tag",
    },

    // Malformed / unparseable shell syntax (fail closed)
    { cmd: "echo 'oops", label: "unclosed single quote" },
    { cmd: 'echo "oops', label: "unclosed double quote" },
    { cmd: "echo foo\\", label: "dangling backslash" },
  ];

  for (const { cmd, label } of deniedAlways) {
    it(`denies ${label}: ${cmd}`, () => {
      const result = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(result.decision, "deny");
      assert.ok(result.reason.length > 0);
    });
  }

  const branchDependent: readonly { cmd: string; label: string }[] = [
    { cmd: "git merge feat", label: "merge feat" },
    { cmd: "git merge --no-ff origin/release/v0.1.0", label: "merge --no-ff" },
    { cmd: "git push", label: "bare git push" },
    { cmd: "git push origin", label: "git push origin" },
    { cmd: "git push origin HEAD", label: "git push origin HEAD" },
    { cmd: "git tag v0.1.0", label: "lightweight tag v0.1.0" },
    { cmd: 'git tag -a v0.1.0 -m "msg"', label: "annotated tag v0.1.0" },
    { cmd: "git tag -d v0.1.0", label: "delete tag v0.1.0" },
    {
      cmd: "git checkout -- file.txt && git merge feat",
      label: "checkout pathspec leaves branch lookup active before merge",
    },
    {
      cmd: "git branch -m new-name",
      label: "single-arg branch -m renames current branch",
    },
    {
      cmd: "git branch -m HEAD backup",
      label: "two-arg branch -m HEAD renames current branch",
    },
    {
      cmd: "git branch -M @ backup",
      label: "two-arg branch -M @ renames current branch",
    },
    {
      cmd: "git push origin @",
      label: "push @ alias for HEAD",
    },
    {
      cmd: "git push origin :",
      label: "matching push refspec :",
    },
    {
      cmd: "git push origin +:",
      label: "forced matching push refspec +:",
    },
    {
      cmd: "git update-ref HEAD abc123",
      label: "update-ref HEAD depends on current branch",
    },
  ];

  for (const { cmd, label } of branchDependent) {
    it(`requests branch lookup for ${label}: ${cmd}`, () => {
      const evaluation = inspectShellCommand(cmd);
      assert.equal(evaluation.decision, "needs-branch");
      assert.ok(evaluation.reasonIfMain.length > 0);

      const onMain = evaluateShellCommand(cmd, { currentBranch: "main" });
      assert.equal(onMain.decision, "deny");
      assert.ok(onMain.reason.length > 0);

      const unknown = evaluateShellCommand(cmd);
      assert.equal(unknown.decision, "deny");
      assert.ok(unknown.reason.length > 0);

      const onTask = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(onTask.decision, "allow");
    });
  }

  const allowedAlways: readonly { cmd: string; label: string }[] = [
    { cmd: "ls -la", label: "ls" },
    { cmd: "npm run verify", label: "npm run verify" },
    { cmd: "git status", label: "git status" },
    { cmd: "git diff main..HEAD", label: "git diff main..HEAD" },
    { cmd: "git log main -n 5", label: "git log main" },
    { cmd: "git show main:README.md", label: "git show main" },
    { cmd: "git checkout -b task/1-walking-skeleton", label: "checkout -b" },
    { cmd: "git switch release/v0.1.0", label: "switch release branch" },
    { cmd: "git checkout main", label: "checkout main alone" },
    {
      cmd: 'git commit -m "protect main branch"',
      label: "commit message mentioning main",
    },
    {
      cmd: 'echo "git push origin main"',
      label: "quoted arg to echo",
    },
    {
      cmd: "git push origin task/1-walking-skeleton",
      label: "push non-main task branch",
    },
    {
      cmd: "git push -u origin release/v0.1.0",
      label: "push release branch",
    },
    {
      cmd: "git push origin HEAD:task/1-foo",
      label: "push HEAD to task branch",
    },
    {
      cmd: "git push -f origin task/1-foo",
      label: "force push task branch",
    },
    { cmd: "git tag", label: "list tags (no args)" },
    { cmd: "git tag -l", label: "list tags (-l)" },
    { cmd: "git tag --list 'v*'", label: "list tags (--list)" },
    { cmd: "git tag -v v0.1.0", label: "verify tag (-v)" },
    {
      cmd: "git checkout task/1-foo && git merge origin/release/v0.1.0",
      label: "switch to task branch then merge",
    },
    {
      cmd: "git checkout -b task/2-next && git merge origin/release/v0.1.0",
      label: "create task branch then merge",
    },
    {
      cmd: 'bash script.sh -c "git push origin main"',
      label: "script filename before -c argument",
    },
    {
      cmd: "cd src && npm test",
      label: "cd before ordinary command",
    },
    {
      cmd: "cd repo && git status",
      label: "cd before read-only git command",
    },
    {
      cmd: "cd repo && git push origin task/1-foo",
      label: "cd before explicit non-main push",
    },
    {
      cmd: "echo {a,b}",
      label: "brace expansion in ordinary command",
    },
  ];

  for (const { cmd, label } of allowedAlways) {
    it(`allows ${label}: ${cmd}`, () => {
      const result = evaluateShellCommand(cmd, { currentBranch: "main" });
      assert.equal(result.decision, "allow");
    });
  }

  it("does not trust non-&& branch switches when starting on main", () => {
    for (const cmd of [
      "false && git checkout task/1-foo; git merge feat",
      "git checkout nonexistent; git merge feat",
      "git checkout task/1-foo || git merge feat",
      "git checkout task/1-foo && echo ok; git merge feat",
      "git checkout task/1-walking-skeleton && git checkout -- file.txt; git merge feat",
    ]) {
      const onMain = evaluateShellCommand(cmd, { currentBranch: "main" });
      assert.equal(onMain.decision, "deny", `expected deny for: ${cmd}`);
      const unknown = evaluateShellCommand(cmd);
      assert.equal(
        unknown.decision,
        "deny",
        `expected deny (unknown) for: ${cmd}`,
      );
    }
  });

  it("fails closed across non-&& separators after eval/env -S while allowing && chains on a task branch", () => {
    for (const cmd of [
      'eval "echo ok"; git merge feat',
      'eval "echo ok" || git merge feat',
      'eval "echo ok" | git merge feat',
      'eval "echo ok" & git merge feat',
      'eval "echo ok"\ngit merge feat',
      "eval; git merge feat",
      'eval ""; git merge feat',
      "eval --; git merge feat",
      'env -S "echo ok"; git merge feat',
      'env -S "echo ok" || git merge feat',
      'env -S "echo ok" | git merge feat',
      'env -S "echo ok" & git merge feat',
      'env -S "echo ok"\ngit merge feat',
    ]) {
      const onTask = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(onTask.decision, "deny", `expected deny for: ${cmd}`);
      const onMain = evaluateShellCommand(cmd, { currentBranch: "main" });
      assert.equal(
        onMain.decision,
        "deny",
        `expected deny on main for: ${cmd}`,
      );
    }

    for (const cmd of [
      'eval "echo ok" && git merge feat',
      'env -S "echo ok" && git merge feat',
    ]) {
      const onTask = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(onTask.decision, "allow", `expected allow for: ${cmd}`);
      const onMain = evaluateShellCommand(cmd, { currentBranch: "main" });
      assert.equal(
        onMain.decision,
        "deny",
        `expected deny on main for: ${cmd}`,
      );
    }
  });

  it("does not trust branch switches inside eval/env -S across a non-&& separator", () => {
    for (const cmd of [
      'env -S "git checkout other"; git merge feat',
      'eval "git checkout other"; git merge feat',
      `eval "git checkout other" || git merge feat`,
      `eval "git checkout other" | git merge feat`,
      `eval "git checkout other" & git merge feat`,
      `eval "git checkout other"\ngit merge feat`,
      `env -S "git checkout other" || git merge feat`,
      `env -S "git checkout other" | git merge feat`,
      `env -S "git checkout other" & git merge feat`,
      `env -S "git checkout other"\ngit merge feat`,
    ]) {
      const onTask = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(onTask.decision, "deny", `expected deny for: ${cmd}`);
    }
  });

  it("does not preserve the initial branch when eval/env -S hides a branch switch in a nested command", () => {
    for (const cmd of [
      `eval "sh -c 'git checkout main'"; git merge feat`,
      `env -S "sh -c 'git checkout main'"; git merge feat`,
      `eval "bash -c 'git switch main'"; git merge feat`,
      `eval "sh -c 'git checkout other'"; git merge feat`,
      `env -S "sh -c 'git checkout main'" && git merge feat`,
      `env -S "git checkout other && git status"; git merge feat`,
    ]) {
      const onTask = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(onTask.decision, "deny", `expected deny for: ${cmd}`);
    }
  });

  it("propagates branch switches hidden in nested shell -c and command substitutions", () => {
    for (const cmd of [
      'sh -c "git checkout main"; git merge feat',
      'bash -c "git switch main"; git merge feat',
      "echo $(git checkout main); git merge feat",
      "echo `git checkout main`; git merge feat",
      'git checkout other && sh -c "git checkout main"; git merge feat',
      "echo $(git checkout other); git merge feat",
    ]) {
      const onTask = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(onTask.decision, "deny", `expected deny for: ${cmd}`);
    }
  });

  it("isolates child-shell cd from the parent shell while denying repo-override mutations inside the child", () => {
    for (const cmd of [
      'sh -c "cd /tmp" && git merge feat',
      'sh -c "cd /tmp"; git merge feat',
      "echo $(cd /tmp && pwd) && git merge feat",
    ]) {
      const onTask = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(onTask.decision, "allow", `expected allow for: ${cmd}`);
      const onMain = evaluateShellCommand(cmd, { currentBranch: "main" });
      assert.equal(
        onMain.decision,
        "deny",
        `expected deny on main for: ${cmd}`,
      );
    }

    for (const cmd of [
      'sh -c "cd /tmp && git merge feat"',
      'sh -c "cd /tmp && git checkout main"; git merge feat',
    ]) {
      const onTask = evaluateShellCommand(cmd, {
        currentBranch: "task/1-walking-skeleton",
      });
      assert.equal(onTask.decision, "deny", `expected deny for: ${cmd}`);
    }
  });

  it("fails closed when nested shell inspection depth is exceeded", () => {
    let cmd = "echo ok";
    for (let i = 0; i < 20; i++) {
      cmd = `eval "${cmd.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    }
    const result = evaluateShellCommand(cmd, {
      currentBranch: "task/1-walking-skeleton",
    });
    assert.equal(result.decision, "deny");
    assert.match(result.reason, /depth/i);
  });
});
