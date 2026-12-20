import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

/**
 * Quick steps (zeff-plugins/plugins/proactive-ext): a strip under the header on every page (manifest bars) with where you usually go next
 * from the page you are at, and where you stopped (trail.next). One block of the view language, nothing else.
 */
setupTempData();
const PLUGINS = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
process.env.ZEFF_PLUGINS_DIR = PLUGINS;
const SOURCE = repoPlugin("proactive-ext");
const SKIP = skipWithoutRepo("proactive-ext");

before(async () => void (await import("@/plugins/contributions")));
after(() => fs.rmSync(PLUGINS, { recursive: true, force: true }));

test("the plugin folder is valid; on, its strip is shown under the header — the block written in blocks/bar.html", { skip: SKIP }, async () => {
  fs.cpSync(SOURCE, path.join(PLUGINS, "proactive-ext"), { recursive: true });
  const { checkPluginFolder } = await import("@/lib/ext/check");
  const checked = checkPluginFolder(path.join(PLUGINS, "proactive-ext"));
  assert.deepEqual(checked.errors, [], checked.errors.join("; "));
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const { setEnabled } = await import("@/lib/ext/registry");
  setEnabled("proactive-ext", true);
  const { shownBars } = await import("@/os/bars");
  assert.deepEqual(await shownBars(), [{ plugin: "proactive-ext", id: "next", block: "proactive.bar" }]);
  const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE, "proactive.package.json"), "utf8"));
  assert.equal(pkg.blocks[0].def.template.trim(), fs.readFileSync(path.join(SOURCE, "blocks", "bar.html"), "utf8").trim());
});

test("installed: the bar draws a chip for each step (↩ for where you stopped), nothing without a habit — only actions a view may do", { skip: SKIP }, async () => {
  const life = await import("@/plugins/workspace/package-life");
  const pkg = (await life.findOffered("proactive-ext"))!;
  assert.deepEqual(life.checkRequirements(pkg), []);
  const r = await life.installTracked(pkg, null, { allow: true });
  assert.ok(r.remembered);
  const { getBlock } = await import("@/plugins/workspace/block-store");
  const block = getBlock("proactive.bar")!;
  assert.ok(block, "the block is there once installed");
  assert.deepEqual(block.params.map((p) => [p.name, p.required]), [["path", true]]);

  const { renderView } = await import("@/plugins/workspace/view-template");
  // (drawn as the strip draws it: <use block> with the address you are at; inside, its data has the block's prefix)
  const use = `<use block="proactive.bar" path="/heute"/>`;
  const first = renderView(use, { rows: [], props: [], state: {}, data: {} } as never, { blocks: [block] });
  assert.deepEqual(first.errors, [], JSON.stringify(first.errors));
  const name = JSON.stringify(first.nodes).match(/"name":"(_[^"]*t)"/)![1];
  assert.match(JSON.stringify(first.nodes), /\/heute/, "it asks trail.next for the page you are at");
  const draw = (t: unknown) => renderView(use, { rows: [], props: [], state: {}, data: { [name]: t } } as never, { blocks: [block] });
  const steps = [
    { kind: "resume", href: "/mail", title: "Mail", n: 1, share: "" },
    { kind: "next", href: "/workspace/7", title: "📋 Board", n: 3, share: "75 %" },
  ];
  const on = draw({ steps, count: 2 });
  assert.deepEqual(on.errors, [], JSON.stringify(on.errors));
  const nodes = JSON.stringify(on.nodes);
  assert.match(nodes, /\/workspace\/7/);
  assert.match(nodes, /📋 Board/);
  assert.match(nodes, /↩ Mail/);
  const off = draw({ steps: [], count: 0 });
  assert.deepEqual(off.errors, []);
  assert.doesNotMatch(JSON.stringify(off.nodes), /button/, "no habit yet: nothing");

  const { whyNot } = await import("@/os/rights");
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  for (const name of [...new Set([...block.template.matchAll(/\bdo="([\w.-]+)"/g)].map((x) => x[1]))]) assert.equal(whyNot({ kind: "click" }, flowAction(name) ?? name), null, name);
});
