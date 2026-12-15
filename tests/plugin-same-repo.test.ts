import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { setupTempData } from "./helpers";

/**
 * One repository under two addresses — your clone on this computer (../zeff-plugins) and the repository it was cloned from (its GitHub):
 * a plugin installed from the clone gets the 🔔's update note when the newer version is only in the other (pushed there, not pulled here),
 * one note when both have it, and the Update takes it from there, merged against the version installed from the clone. A plugin of the
 * same name in another repository is no update of it. Real git repositories in a temporary folder.
 */
setupTempData();
before(async () => void (await import("@/plugins/contributions")));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-same-repo-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", ...args], { cwd, stdio: "pipe" }).toString();
const manifest = (id: string, version: string) => JSON.stringify({ id, name: id, version, apiVersion: 1 }, null, 2);
function commit(dir: string, files: Record<string, string>, msg: string) {
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", msg);
}

test("repository identity: the ways of writing one address are one repository; a clone is the repository it came from", async () => {
  const { repoIdentity } = await import("@/lib/ext/git");
  for (const u of ["https://github.com/acme/kit", "https://github.com/Acme/Kit.git", "git@github.com:acme/kit.git", "ssh://git@github.com/acme/kit", "https://user@github.com/acme/kit/"]) assert.equal(repoIdentity(u), "github.com/acme/kit", u);
  assert.notEqual(repoIdentity("https://github.com/acme/other"), "github.com/acme/kit");
  const clone = path.join(tmp, "id-clone");
  fs.mkdirSync(clone);
  git(clone, "init", "-q", "-b", "main");
  git(clone, "remote", "add", "origin", "git@github.com:acme/kit.git");
  assert.equal(repoIdentity(clone), "github.com/acme/kit", "a clone: its origin");
  assert.equal(repoIdentity(path.join(tmp, "no-such-folder")), null);
});

test("an update only in the repository your clone came from: noted in the 🔔, once, and taken from there", async () => {
  const src = await import("@/lib/ext/sources");
  const sync = await import("@/lib/ext/packages-sync");
  const reg = await import("@/lib/ext/registry");
  // The repository (as on GitHub) and your clone of it (as ../zeff-plugins); a repository of someone else with a plugin of the same name.
  const upstream = path.join(tmp, "upstream");
  fs.mkdirSync(upstream);
  git(upstream, "init", "-q", "-b", "main");
  commit(upstream, { "plugins/hello/zeff-plugin.json": manifest("hello", "1.0.0"), "plugins/hello/fn/hi.js": "line1\nline2\nline3\n" }, "first");
  const mine = path.join(tmp, "mine");
  // (kept as written: this computer's git may turn line endings into CRLF on checkout, and pull would then see changes)
  execFileSync("git", ["clone", "-q", "-c", "core.autocrlf=false", upstream, mine], { stdio: "pipe" });
  const other = path.join(tmp, "other");
  fs.mkdirSync(other);
  git(other, "init", "-q", "-b", "main");
  commit(other, { "hello/zeff-plugin.json": manifest("hello", "9.0.0") }, "someone else's hello");
  assert.ok(src.sameRepository(mine, upstream), "your clone and the repository it came from");
  assert.ok(!src.sameRepository(mine, other));

  const fromMine = src.addSource(mine);
  const fromUpstream = src.addSource(upstream);
  src.addSource(other);
  await src.installFromSource(fromMine.id, "hello");
  assert.equal(src.origin("hello")!.url, mine);
  const dir = path.join(reg.pluginsRoot(), "hello");
  fs.writeFileSync(path.join(dir, "fn", "hi.js"), "line1 (mine)\nline2\nline3\n");

  // Published there, not pulled here: before, no note (only the clone counted) — now one, from there; someone else's 9.0.0 is none.
  commit(upstream, { "plugins/hello/zeff-plugin.json": manifest("hello", "1.1.0"), "plugins/hello/fn/hi.js": "line1\nline2\nline3 (theirs)\n" }, "hello: a better last line");
  let notes = await sync.checkForUpdates();
  assert.deepEqual(notes.map((n) => [n.id, n.from, n.to, n.sourceId]), [["hello", "1.0.0", "1.1.0", fromUpstream.id]]);
  assert.deepEqual(sync.storedUpdates().updates.map((n) => n.id), ["hello"], "in the 🔔");

  // Pulled into the clone too: both have 1.1.0 — one note, from where it was installed.
  git(mine, "pull", "-q", "--ff-only");
  notes = await sync.checkForUpdates();
  assert.deepEqual(notes.map((n) => [n.id, n.to, n.sourceId]), [["hello", "1.1.0", fromMine.id]]);

  // Newer there again: the newer one. Update takes it from there, merged with what was changed here (the base read from the clone).
  commit(upstream, { "plugins/hello/zeff-plugin.json": manifest("hello", "1.2.0") }, "hello 1.2.0");
  notes = await sync.checkForUpdates();
  assert.deepEqual(notes.map((n) => [n.id, n.to, n.sourceId]), [["hello", "1.2.0", fromUpstream.id]]);
  const r = await src.installFromSource(notes[0].sourceId, "hello");
  assert.deepEqual([r.to, r.conflicts], ["1.2.0", []]);
  assert.equal(fs.readFileSync(path.join(dir, "fn", "hi.js"), "utf8"), "line1 (mine)\nline2\nline3 (theirs)\n");
  assert.deepEqual(await sync.checkForUpdates(), [], "had: nothing more");
});
