import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

const dir = setupTempData();
const id = "repair-monitor";

test("Repair monitor installs, returns only aggregates and renders without direct action grants", { skip: skipWithoutRepo(id) }, async () => {
  const plugins = path.join(dir, "ext-plugins");
  process.env.ZEFF_PLUGINS_DIR = plugins;
  fs.cpSync(repoPlugin(id), path.join(plugins, id), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled(id, true);
  const life = await import("@/plugins/workspace/package-life");
  const pkg = await life.offeredPackage(id);
  assert.ok(pkg);
  await life.installTracked(pkg, null, { allow: true });
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const { renderView } = await import("@/plugins/workspace/view-template");
  const p = await import("@/lib/problems");
  const template: string = JSON.parse(fs.readFileSync(path.join(repoPlugin(id), "monitor.package.json"), "utf8")).items[1].schema.views[0].template;
  assert.doesNotMatch(template, /\bdo\s*=/);
  const draw = (data: Record<string, unknown>) => {
    const r = renderView(template, { data, rows: [], props: [], titleName: "Name", state: {}, app: {}, db: { id: 0, title: "" } });
    assert.deepEqual(r.errors, []);
    return JSON.stringify(r.nodes);
  };
  draw({ m_loading: true });
  assert.match(draw({ m: { repairs: null } }), /unavailable/);
  const summary = async () => {
    const result = await runFlow("repair-monitor.summary", {});
    assert.equal(result.status, "done", JSON.stringify(result).slice(0, 500));
    assert.deepEqual(result.output, { repairs: p.repairMetrics() });
    return draw({ m: result.output });
  };
  assert.match(await summary(), /—/);
  const issue = p.recordProblem({ kind: "lambda", ref: "sample", title: "Sample", error: "Do not include in summary" })!;
  p.setProblemStatus(issue, "fixed", { at: new Date().toISOString(), undo: 1, countAtChange: 1 });
  p.partWentWell("lambda", "sample");
  assert.match(await summary(), /1 \/ 1/);
});
