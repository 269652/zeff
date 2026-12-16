import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { setupTempData } from "./helpers";

/**
 * A plugin installed with no recorded origin (put there by a port, or an older Zeff) is offered its update in the 🔔 and by "Update all"
 * when Zeff's own plugins repository (or a clone of it) has a newer version — before, only its card said so, and it stayed old for ever.
 * Another repository's plugin of the same id is still no update of it.
 */
setupTempData();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-no-origin-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", ...args], { cwd, stdio: "pipe" }).toString();
const manifest = (version: string) => JSON.stringify({ id: "hello", name: "hello", version, apiVersion: 1 });
function repo(name: string, version: string, origin?: string): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, "plugins", "hello"), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  if (origin) git(dir, "remote", "add", "origin", origin);
  fs.writeFileSync(path.join(dir, "plugins", "hello", "zeff-plugin.json"), manifest(version));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", version);
  return dir;
}

test("no recorded origin: a newer version in Zeff's own repository (a clone of it) is offered; one in another repository is not", async () => {
  const src = await import("@/lib/ext/sources");
  const reg = await import("@/lib/ext/registry");
  // (installed by hand, no origin)
  const dir = path.join(reg.pluginsRoot(), "hello");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "zeff-plugin.json"), manifest("1.0.0"));
  reg.scanPlugins(true);
  assert.equal(src.origin("hello"), null);
  const other = repo("other", "9.0.0");
  const ours = repo("ours", "1.1.0", src.DEFAULT_PLUGIN_SOURCE);
  const fromOther = src.addSource(other);
  const fromOurs = src.addSource(ours);
  assert.deepEqual(await src.updatesOffered(), [{ id: "hello", sourceId: fromOurs.id }], "Zeff's own repository's, not someone else's 9.0.0");
  assert.notEqual(fromOther.id, fromOurs.id);

  // The 🔔 asks without a check of its own: no check yet — one is made behind the answer, and the note is there the next time.
  const { pluginUpdatesAction } = await import("@/lib/ext/source-actions");
  const sync = await import("@/lib/ext/packages-sync");
  assert.equal(sync.storedUpdates().at, null, "no check made yet");
  await pluginUpdatesAction(false);
  for (let i = 0; i < 100 && !sync.storedUpdates().at; i++) await new Promise((r) => setTimeout(r, 100));
  const r = await pluginUpdatesAction(false);
  assert.ok(r.ok);
  assert.deepEqual(r.ok ? r.updates.map((u) => [u.id, u.from, u.to]) : [], [["hello", "1.0.0", "1.1.0"]], "the update is in the 🔔 without anyone opening Plugins");
});
