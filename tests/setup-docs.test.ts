import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
const write = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

function repo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-setup-docs-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.org");
  git(dir, "config", "user.name", "T");
  write(dir, "README.md", "# The project\n");
  write(dir, "packages/search/README.md", "# search\n\n## Setup\n\nSite settings: `search.listPid: 123`, storage folder 111.\n");
  write(dir, "packages/search/Documentation/details.md", "more\n");
  write(dir, "packages/other/README.md", "# other\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

test("the setup the code describes for a change: the README of the packages its merge touched, read at the merge — not the root's, not an untouched package's", async () => {
  const { changedOnMain, setupDocsAt, setupDocLines } = await import("@/plugins/workspace/setup-docs");
  const dir = repo();
  git(dir, "checkout", "-q", "-b", "feature/AB-7-search");
  write(dir, "packages/search/Classes/List.php", "<?php\n");
  write(dir, "config/sites/web/settings.yaml", "search.listPid: 123\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "AB-7 list");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge branch 'feature/AB-7-search' into 'main'", "feature/AB-7-search");
  // (the working folder elsewhere: read at the merge, not from the files checked out)
  git(dir, "checkout", "-q", "-b", "elsewhere", "HEAD~1");
  fs.rmSync(path.join(dir, "packages/search/Classes"), { recursive: true, force: true });

  const ch = await changedOnMain(dir, { branch: "feature/AB-7-search", ticket: "AB-7" });
  assert.ok(ch);
  assert.deepEqual(ch.files.sort(), ["config/sites/web/settings.yaml", "packages/search/Classes/List.php"]);
  const docs = await setupDocsAt(dir, ch.ref, ch.files);
  assert.deepEqual(docs.map((d) => d.path), ["packages/search/README.md"]);
  assert.match(docs[0].text, /search\.listPid: 123/);
  assert.deepEqual(docs[0].more, ["packages/search/Documentation/details.md"]);
  const lines = setupDocLines(docs).join("\n");
  assert.match(lines, /### Einrichtung laut Code/);
  assert.match(lines, /#### packages\/search\/README\.md/);
  assert.deepEqual(setupDocLines([]), []);
});

test("no merge of the branch: the commits naming the ticket; nothing of the ticket on main: nothing", async () => {
  const { changedOnMain, setupDocsAt } = await import("@/plugins/workspace/setup-docs");
  const dir = repo();
  write(dir, "packages/other/x.ts", "x\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fix: CD-3 - other");
  const ch = await changedOnMain(dir, { branch: "feature/CD-3-gone", ticket: "CD-3" });
  assert.deepEqual(ch?.files, ["packages/other/x.ts"]);
  assert.deepEqual((await setupDocsAt(dir, ch!.ref, ch!.files)).map((d) => d.path), ["packages/other/README.md"]);
  assert.equal(await changedOnMain(dir, { branch: "feature/EF-1", ticket: "EF-1" }), null);
});

test("a job's setup docs come from its merge request's project — not the test system's project, when that is another folder", async () => {
  const { setupDocsForJob } = await import("@/plugins/workspace/setup-docs");
  const right = repo();
  git(right, "checkout", "-q", "-b", "feature/GH-2-list");
  write(right, "packages/search/a.ts", "a\n");
  git(right, "add", "-A");
  git(right, "commit", "-q", "-m", "GH-2 a");
  git(right, "checkout", "-q", "main");
  git(right, "merge", "-q", "--no-ff", "-m", "Merge branch 'feature/GH-2-list' into 'main'", "feature/GH-2-list");
  const old = repo();
  const projects = [
    { id: 1, path: old, gitlabProject: "team/old-platform" },
    { id: 2, path: right, gitlabProject: "team/new-platform" },
  ];
  const lines = (await setupDocsForJob({ projects, review: { project: "team/new-platform", source: "feature/GH-2-list" }, repoId: 1, ticket: "GH-2" })).join("\n");
  assert.match(lines, /packages\/search\/README\.md/);
  assert.deepEqual(await setupDocsForJob({ projects, review: null, repoId: 1, ticket: "GH-2" }), []);
});
