/**
 * The built-in Lookups left Zeff's code for its port (zeff-plugins/plugins/lookups-ext; its sources' tests: tests/lookups.test.ts): an
 * account that had it on gets the plugin, its keys carried over (encrypted), the built-in's row and preference gone — and waits while
 * the plugin isn't in the plugins folder. The plugin's TMDB key has a Try button (a setting's `try`). Skipped where the zeff-plugins
 * repository isn't beside Zeff.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

setupTempData();
const skip = skipWithoutRepo("lookups-ext");

test("the built-in Lookups moved to its plugin: on where you had it, the keys along (encrypted), waiting while the plugin isn't there", { skip }, async () => {
  const { getDb, schema } = await import("@/db");
  const { getPref, setPref } = await import("@/lib/prefs");
  const reg = await import("@/lib/ext/registry");
  const { moveRetiredToPorts } = await import("@/plugins/retired-ports");
  // (the built-in on, its keys kept as it kept them)
  getDb().insert(schema.plugins).values({ id: "lookups", installed: true, changedAt: "2026-01-01T00:00:00.000Z" }).run();
  setPref("lookups.config", { tmdbKey: "tmdb-123456", googleKey: " goog-abcdef " });
  // (no plugin in the plugins folder: nothing moves — asked again at the next start)
  process.env.ZEFF_PLUGINS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-lookups-none-"));
  reg.scanPlugins(true);
  assert.equal(await moveRetiredToPorts(), false);
  assert.ok(getDb().select().from(schema.plugins).all().some((r) => r.id === "lookups"), "the built-in's row waits");
  assert.ok(getPref("lookups.config", null), "and its keys");
  // (the plugin there)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-lookups-move-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("lookups-ext"), path.join(dir, "lookups-ext"), { recursive: true });
  fs.cpSync(repoPlugin("questions-ext"), path.join(dir, "questions-ext"), { recursive: true });
  reg.scanPlugins(true);
  assert.equal(await moveRetiredToPorts(), true);
  assert.equal(reg.isEnabled("lookups-ext"), true);
  const ps = await import("@/lib/ext/plugin-settings");
  const v = ps.pluginSettings("lookups-ext", reg.getPlugin("lookups-ext")!.manifest);
  assert.deepEqual([v.TMDB_KEY, v.GOOGLE_KEY], ["tmdb-123456", "goog-abcdef"]);
  assert.equal(getPref("lookups.config", null), null, "the built-in's preference gone");
  assert.ok(!getDb().select().from(schema.plugins).all().some((r) => r.id === "lookups"), "and its row");
  // (a key the plugin has already stays; switched off by you: stays off)
  ps.saveSettings("lookups-ext", reg.getPlugin("lookups-ext")!.manifest, { TMDB_KEY: "mine-7890" });
  reg.setEnabled("lookups-ext", false);
  getDb().insert(schema.plugins).values({ id: "lookups", installed: false, changedAt: "2026-01-01T00:00:00.000Z" }).run();
  setPref("lookups.config", { tmdbKey: "old-1111" });
  assert.equal(await moveRetiredToPorts(), true);
  assert.equal(getPref("lookups.config", null) !== null, true, "once done, never again");
  (await import("@/db")).getSqlite().prepare("delete from migrations_done where key like 'plugins.retired%'").run();
  assert.equal(await moveRetiredToPorts(), true);
  assert.equal(reg.isEnabled("lookups-ext"), false, "you had switched the built-in off");
  assert.equal(ps.pluginSettings("lookups-ext", reg.getPlugin("lookups-ext")!.manifest).TMDB_KEY, "mine-7890");
});

test("a setting's try: the TMDB key's button searches as your click and says what came of it — titles, nothing found, or the error", { skip }, async () => {
  const reg = await import("@/lib/ext/registry");
  reg.setEnabled("lookups-ext", true);
  const ps = await import("@/lib/ext/plugin-settings");
  const m = reg.getPlugin("lookups-ext")!.manifest;
  ps.saveSettings("lookups-ext", m, { TMDB_KEY: "0123456789abcdef0123456789abcdef" });
  const tmdbSetting = ps.settingsView("lookups-ext", m).find((s) => s.key === "TMDB_KEY")!;
  assert.deepEqual([tmdbSetting.isSet, tmdbSetting.try?.label], [true, "Try TMDB"], "shown once the key is set");
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  const { tryExtPluginSettingAction } = await import("@/lib/ext/actions");
  const real = globalThis.fetch;
  let results: unknown[] = [{ id: 1, title: "Dune", release_date: "2021-09-16" }, { id: 2, title: "Dune: Part Two", release_date: "2024-02-28" }];
  globalThis.fetch = (async (url: string) => {
    const u = new URL(String(url));
    return u.hostname === "api.themoviedb.org" ? Response.json({ results }) : new Response("no", { status: 404 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await tryExtPluginSettingAction("lookups-ext", "TMDB_KEY"), { ok: true, message: "It works: Dune · Dune: Part Two" });
    results = [];
    assert.deepEqual(await tryExtPluginSettingAction("lookups-ext", "TMDB_KEY"), { ok: false, message: "No results — the key works, the search found nothing." });
    assert.equal((await tryExtPluginSettingAction("lookups-ext", "GOOGLE_KEY")).ok, false, "a setting without a try");
  } finally {
    globalThis.fetch = real;
  }
});
