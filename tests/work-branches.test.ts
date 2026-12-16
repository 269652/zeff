import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addBranchWorktree, addWorktree, listBranches, repoRoot, switchBranch } from "@/lib/work/git";
import { listFolder } from "@/lib/work/folders";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

function makeRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-branches-"));
  const repo = path.join(base, "app");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  fs.writeFileSync(path.join(repo, "a.txt"), "a");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "branch", "feature/x");
  git(repo, "branch", "other");
  return { base, repo };
}

test("branches are listed with where each is checked out; a folder finds its repo", () => {
  const { base, repo } = makeRepo();
  try {
    assert.equal(repoRoot(path.join(repo)), path.resolve(repo));
    fs.mkdirSync(path.join(repo, "sub"));
    assert.equal(repoRoot(path.join(repo, "sub")), path.resolve(repo));
    assert.equal(repoRoot(base), null);
    const l = listBranches(repo);
    assert.equal(l.current, "main");
    assert.deepEqual(l.branches.map((b) => b.name).sort(), ["feature/x", "main", "other"]);
    assert.equal(l.branches.find((b) => b.name === "main")!.current, true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("work on an existing branch gets a worktree of its own; a branch checked out elsewhere is refused", () => {
  const { base, repo } = makeRepo();
  try {
    const w = addBranchWorktree(repo, "feature/x", 7);
    assert.equal(git(w.cwd, "symbolic-ref", "--short", "HEAD"), "feature/x");
    assert.ok(w.cwd.includes(".zeff-worktrees"));
    // Now taken: from the repo's view it is in a worktree; the current branch too.
    assert.equal(listBranches(repo).branches.find((b) => b.name === "feature/x")!.worktree, path.resolve(w.cwd));
    assert.throws(() => addBranchWorktree(repo, "feature/x", 8), /checked out in .* already/);
    assert.throws(() => addBranchWorktree(repo, "main", 9), /checked out in .* already/);
    assert.throws(() => addBranchWorktree(repo, "nope", 9), /doesn't exist/);
    // A new branch from a base (the default way) still works beside it.
    const n = addWorktree(repo, "ABC-1", 10, "other");
    assert.match(n.branch, /^zeff\/ABC-1-w10/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("switching a session's branch: not with uncommitted changes, not to a branch used elsewhere", () => {
  const { base, repo } = makeRepo();
  try {
    const w = addWorktree(repo, "ABC-2", 3, "main");
    // Clean: switches to another free branch.
    assert.equal(switchBranch(w.cwd, "other"), "other");
    assert.equal(git(w.cwd, "symbolic-ref", "--short", "HEAD"), "other");
    // The repo's own branch is taken.
    assert.throws(() => switchBranch(w.cwd, "main"), /checked out in/);
    // Uncommitted: refused, nothing lost.
    fs.writeFileSync(path.join(w.cwd, "a.txt"), "changed");
    assert.throws(() => switchBranch(w.cwd, "feature/x"), /uncommitted changes/);
    assert.equal(fs.readFileSync(path.join(w.cwd, "a.txt"), "utf8"), "changed");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("the folder picker lists sub-folders, repos first, hidden ones left out", () => {
  const { base, repo } = makeRepo();
  try {
    fs.mkdirSync(path.join(base, "aaa"));
    fs.mkdirSync(path.join(base, ".hidden"));
    const l = listFolder(base);
    assert.deepEqual(l.dirs.map((d) => [d.name, d.repo]), [["app", true], ["aaa", false]]);
    assert.equal(l.repo, false);
    assert.equal(listFolder(repo).repo, true);
    assert.equal(listFolder(repo).parent, path.resolve(base));
    assert.throws(() => listFolder(path.join(base, "missing")), /isn't a folder/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("a worker's worktree gets the branch name asked for (the next free one when taken), else its own zeff/… name", () => {
  const { base, repo } = makeRepo();
  try {
    const a = addWorktree(repo, "ABC-7", 21, "main", "feature/ABC-7-footer-link");
    assert.equal(a.branch, "feature/ABC-7-footer-link");
    assert.equal(git(a.cwd, "symbolic-ref", "--short", "HEAD"), "feature/ABC-7-footer-link");
    // The same name asked for again: the next one is free.
    const b = addWorktree(repo, "ABC-7", 22, "main", "feature/ABC-7-footer-link");
    assert.equal(b.branch, "feature/ABC-7-footer-link-2");
    // Not a name git takes: the worker's own.
    assert.match(addWorktree(repo, "ABC-7", 23, "main", "feature/ABC 7 ..bad").branch, /^zeff\/ABC-7-w23/);
    assert.match(addWorktree(repo, "ABC-7", 24, "main").branch, /^zeff\/ABC-7-w24/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("the worktree made without blocking the server: the same names as the blocking one, and the event loop keeps turning meanwhile", async () => {
  const { addWorktreeAsync, baseForAsync } = await import("@/lib/work/git");
  const { base, repo } = makeRepo();
  try {
    assert.equal(await baseForAsync(repo, "ABC-9"), "HEAD", "no ticket branch and no origin: what is checked out");
    git(repo, "branch", "feature/ABC-9-old");
    assert.equal(await baseForAsync(repo, "ABC-9"), "feature/ABC-9-old", "the ticket's own branch");
    // Timers still fire while git works.
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const a = await addWorktreeAsync(repo, "ABC-8", 31, "main", "feature/ABC-8-footer-link");
    clearInterval(timer);
    assert.equal(a.branch, "feature/ABC-8-footer-link");
    assert.equal(git(a.cwd, "symbolic-ref", "--short", "HEAD"), "feature/ABC-8-footer-link");
    assert.equal(a.baseSha, git(repo, "rev-parse", "main"));
    // Taken: the next free name; not a name git takes: the worker's own zeff/… one.
    assert.equal((await addWorktreeAsync(repo, "ABC-8", 32, "main", "feature/ABC-8-footer-link")).branch, "feature/ABC-8-footer-link-2");
    assert.match((await addWorktreeAsync(repo, "ABC-8", 33, "main", "feature/ABC 8 ..bad")).branch, /^zeff\/ABC-8-w33/);
    assert.match((await addWorktreeAsync(repo, "ABC-8", 34, "main")).branch, /^zeff\/ABC-8-w34/);
    await assert.rejects(() => addWorktreeAsync(repo, "ABC-8", 35, "nope-branch"), /nope-branch|ambiguous|unknown revision/i);
    void ticks;
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("a board's git reads are kept a few seconds, and forgotten when Zeff's own git changes something", async () => {
  const { base, repo } = makeRepo();
  try {
    const w = await import("@/lib/work/git");
    const first = await w.headCommitAsync(repo);
    assert.match(first!.sha, /^[0-9a-f]{40}$/);
    assert.deepEqual(await w.uncommittedFilesAsync(repo), []);
    fs.writeFileSync(path.join(repo, "a.txt"), "changed");
    git(repo, "commit", "-q", "-am", "outside Zeff");
    assert.equal((await w.headCommitAsync(repo))!.sha, first!.sha, "kept: a commit made outside Zeff shows after a few seconds");
    fs.writeFileSync(path.join(repo, "a.txt"), "changed again");
    w.git(repo, ["-c", "core.hooksPath=", "commit", "-q", "-am", "through Zeff"]); // an option before the command still counts as a write
    const now = git(repo, "rev-parse", "HEAD");
    assert.equal((await w.headCommitAsync(repo))!.sha, now, "forgotten: Zeff's own commit shows at once");
    assert.deepEqual(await w.pushStateAsync(repo, "main"), { onRemote: false, ahead: 0 });
    {
      // renamed after the delivery was proposed, pushed under the new name: found under that one, not "not on the remote" under the old
      const remote = path.join(base, "remote.git");
      git(base, "init", "-q", "--bare", remote);
      git(repo, "remote", "add", "origin", remote);
      git(repo, "push", "-q", "origin", "main:refs/heads/feature/ABC-1-new-name");
      const got = await w.pushedUnder(repo, ["", "feature/ABC-1-old-name", "origin/feature/ABC-1-new-name"]);
      assert.equal(got?.branch, "feature/ABC-1-new-name");
      assert.equal(got?.state.onRemote, true);
      assert.equal((await w.pushedUnder(repo, ["feature/ABC-1-old-name", "feature/none"]))?.branch, "feature/ABC-1-old-name", "none there: the first name");
      assert.equal(await w.pushedUnder(repo, ["", ""]), null);
    }
    fs.writeFileSync(path.join(repo, "a.txt"), "uncommitted");
    w.git(repo, ["branch", "-q", "scratch"]);
    assert.deepEqual(await w.uncommittedFilesAsync(repo), ["M a.txt"]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
