/**
 * Phase 5: the built-ins still on are switched to their ports at start, once per account (plugins/ports.ts switchToPorts) — as *Switch to
 * the plugin* on a card does —, but one whose port isn't in the plugins folder, one whose port is on already, and Google Drive (its sign-in
 * needs your click). Skipped where the zeff-plugins repository isn't beside Zeff.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

setupTempData();
const skip = skipWithoutRepo("local-ai-ext") || skipWithoutRepo("google-drive-ext");

test("the built-ins still on switched to their ports: the port on, the built-in off — not Google Drive, not one whose port isn't there", { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-ports-switch-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  for (const id of ["local-ai-ext", "google-drive-ext"]) fs.cpSync(repoPlugin(id), path.join(dir, id), { recursive: true });
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  const { setInstalled, isInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "local-ai", "google-drive", "keep"] as const) setInstalled(id as never, true);
  await import("@/plugins/contributions");
  const { getDb, schema } = await import("@/db");
  const own = (id: string) => getDb().select().from(schema.plugins).all().find((x) => x.id === id)?.installed;
  const { switchToPorts } = await import("@/plugins/ports");
  const r = await switchToPorts();
  assert.deepEqual(r, { switched: ["local-ai"], failed: [] });
  assert.equal(own("local-ai"), false, "the built-in off");
  assert.equal(isInstalled("local-ai" as never), true, "(there through its port)");
  assert.equal(reg.isEnabled("local-ai-ext"), true);
  assert.equal(own("google-drive"), true, "Google Drive waits for your click");
  assert.equal(reg.isEnabled("google-drive-ext"), false);
  assert.equal(own("keep"), true, "its port isn't in the plugins folder");
  // (again: nothing more to do)
  assert.deepEqual(await switchToPorts(), { switched: [], failed: [] });
});
