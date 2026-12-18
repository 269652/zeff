import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { PLUGINS_REPO, repoPlugin } from "./plugins-repo";

setupTempData();

/**
 * Everything above the RSI layer is tested through and through (docs/rsi.md): every plugin of the plugins repository that offers or uses
 * building blocks, or brings tests, has a test for each of its functions, flows and blocks — and they all pass, run by the one report
 * (src/rsi/coverage.ts) the assistant and the install use too. One test per such plugin, found by its manifest.
 */
const strictIds = (): string[] => {
  const dir = path.join(PLUGINS_REPO, "plugins");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((id) => {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, id, "zeff-plugin.json"), "utf8"));
      return !!m.exports || Object.keys(m.uses ?? {}).length > 0 || !!m.tests;
    } catch {
      return false;
    }
  });
};

const ids = strictIds();
test("the plugins that offer or use building blocks are covered 100%, every test green", { skip: ids.length ? false : "needs the zeff-plugins repository" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-coverage-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  // (what they are built on first: their closure)
  const need = new Set<string>();
  const add = (id: string) => {
    if (need.has(id)) return;
    need.add(id);
    const m = JSON.parse(fs.readFileSync(path.join(repoPlugin(id), "zeff-plugin.json"), "utf8"));
    for (const u of Object.keys(m.uses ?? {})) add(u);
  };
  ids.forEach(add);
  for (const id of need) fs.cpSync(repoPlugin(id), path.join(dir, id), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  for (const id of need) reg.setEnabled(id, true);
  const life = await import("@/plugins/workspace/package-life");
  const { adoptPluginTests } = await import("@/rsi/change");
  const { testReport, reportText, missingTests, partRef } = await import("@/rsi/coverage");
  for (const id of need) {
    const pkg = await life.offeredPackage(id).catch(() => null);
    if (pkg && !life.getInstalled(id)) await life.installTracked(pkg, null, { allow: true });
  }
  for (const id of ids) {
    const files = new Map<string, string>();
    const walk = (rel: string) => {
      for (const e of fs.readdirSync(path.join(repoPlugin(id), rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r);
        else if (e.name.endsWith(".json")) files.set(r, fs.readFileSync(path.join(repoPlugin(id), r), "utf8"));
      }
    };
    walk("");
    assert.deepEqual(missingTests(files).map(partRef), [], `${id}: parts without a test`);
    await adoptPluginTests(id);
    const r = await testReport({ plugin: id });
    assert.ok(r.totals.parts > 0, `${id}: no parts found`);
    assert.deepEqual([r.totals.percent, r.totals.red, r.totals.uncovered], [100, 0, []], `${id}\n${reportText(r)}`);
  }
});
