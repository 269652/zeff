import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * A plugin's app — the Workspace pages its package makes — set up in the account when the plugin is on without it: switched on (Browse, or
 * the switch under Plugins → Installed), or found so by an update (lib/ext/plugin-app.ts). Only then does its menu entry (an app's `page`)
 * have a page to open. An app removed here comes back only when the plugin is switched on, never by an update.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugin-app-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const ID = "garden-ext";

test("a plugin on without its app: set up on switch-on and by an update, a removed one only on switch-on — its menu entry opens it", async () => {
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.mkdirSync(path.join(dir, ID));
  fs.writeFileSync(path.join(dir, ID, "zeff-plugin.json"), JSON.stringify({ id: ID, name: "Garden", version: "1.0.0", apiVersion: 1, contributes: { workspacePackages: ["garden.package.json"], apps: [{ page: `@${ID}.i1`, label: "Garden", short: "Garden" }] } }));
  fs.writeFileSync(path.join(dir, ID, "garden.package.json"), JSON.stringify({ format: 1, id: ID, name: "Garden", version: "1.0.0", items: [{ id: "i1", kind: "page", title: "Garden" }, { id: "i2", kind: "page", title: "Beds", parent: "i1" }] }));
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace" as never, true);
  await import("@/plugins/contributions");
  const reg = await import("@/lib/ext/registry");
  const { setUpPluginApp, setUpOnSwitch } = await import("@/lib/ext/plugin-app");
  const { packagePage } = await import("@/plugins/workspace/package-refs");
  const { allApps } = await import("@/plugins/tabs");
  const { deletePage } = await import("@/plugins/workspace/store");
  const inMenu = () => allApps().find((a) => a.label === "Garden")?.href ?? null;
  reg.scanPlugins(true);

  assert.equal(await setUpPluginApp(ID), null, "off: nothing to set up");
  // Switched on the way the Installed switch did before: on, its app never made — the menu has nothing to open.
  reg.setEnabled(ID, true);
  assert.equal(packagePage(`@${ID}.i1`), null);
  assert.equal(inMenu(), null);

  // An update finds it so: its app set up, and the menu opens its page.
  assert.deepEqual(await setUpPluginApp(ID), { name: "Garden", version: "1.0.0" });
  const root = packagePage(`@${ID}.i1`)!;
  assert.ok(root > 0);
  assert.equal(inMenu(), `/workspace/${root}`);
  assert.equal(await setUpPluginApp(ID), null, "there: not made twice");
  assert.equal(await setUpOnSwitch(ID), "", "switched on again while it is there: nothing to say");

  // Removed here: an update leaves it removed; switching the plugin on makes it again.
  deletePage(root);
  assert.equal(await setUpPluginApp(ID), null);
  assert.match(await setUpOnSwitch(ID), /Garden/);
  const again = packagePage(`@${ID}.i1`)!;
  assert.ok(again > 0 && again !== root);
  assert.equal(inMenu(), `/workspace/${again}`);
});
