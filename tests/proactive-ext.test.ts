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

test("a small model picks and names the steps — only among the pages the trail knows (an address it makes up is dropped), once per page and hour; the bar shows its picks", { skip: SKIP }, async () => {
  const { flowByName } = await import("@/plugins/workspace/flows/store");
  const f = flowByName("proactive.ideas")!;
  assert.ok(f, "the flow came with the package");
  assert.equal(f.permissions?.ai, true, "installed with what it asks: the AI");
  const { pluginAiTasks } = await import("@/plugins/llm/plugin-tasks");
  assert.equal(pluginAiTasks().find((x) => x.id === "proactive-ext.anticipate")?.idempotent, true, "an idempotent task: a repeat of the same prompt is answered from memory");

  const store = await import("@/plugins/workspace/store");
  const board = store.createPage({ title: "Board", icon: "📋" });
  const { recordUse } = await import("@/lib/usage");
  const t0 = Date.now() - 3 * 864e5;
  for (let d = 0; d < 3; d++) {
    recordUse({ kind: "page", name: "/heute" }, new Date(t0 + d * 864e5));
    recordUse({ kind: "page", name: "/workspace/[id]", ref: String(board) }, new Date(t0 + d * 864e5 + 60000));
    recordUse({ kind: "page", name: "/mail" }, new Date(t0 + d * 864e5 + 120000));
  }
  const { extensionPoint } = await import("@/lib/plugin-kit/extension-point");
  const { AI_ACTIONS } = await import("@/plugins/workspace/flows/ai-actions");
  const asked: { prompt: string; task: string }[] = [];
  const answer = { steps: [{ href: "/evil", label: "Somewhere else", why: "made up" }, { href: `/workspace/${board}`, label: "Plan the day", why: "You start here most mornings." }, { href: `/workspace/${board}`, label: "Twice", why: "" }] };
  extensionPoint("workspace.flowActions").contribute("core:ai", [...AI_ACTIONS.filter((x) => x.name !== "ai.json"), { name: "ai.json", group: "ai", label: "AI (test)", summary: "", input: [], output: "", run: async (i: Record<string, unknown>) => (asked.push({ prompt: String(i.prompt), task: String(i.task) }), answer) }] as never);
  try {
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const r = await runFlow("proactive.ideas", { path: "/heute" });
    assert.equal(r.status, "done", r.error ?? "");
    assert.deepEqual((r.output as { steps: { href: string; label: string; why: string }[] }).steps.map((s) => [s.href, s.label, s.why]), [[`/workspace/${board}`, "Plan the day", "You start here most mornings."]]);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].task, "proactive-ext.anticipate");
    assert.match(asked[0].prompt, new RegExp(`/workspace/${board} — 📋 Board`));
    assert.match(asked[0].prompt, /\/mail — Mail/);
    assert.match(asked[0].prompt, new RegExp(`, ${new Date().getHours()} o'clock`), "the hour: the same prompt — answered from memory — within it");
    assert.doesNotMatch(asked[0].prompt, /\/heute —/, "not where you are");
  } finally {
    extensionPoint("workspace.flowActions").contribute("core:ai", AI_ACTIONS as never);
  }

  const { getBlock } = await import("@/plugins/workspace/block-store");
  const block = getBlock("proactive.bar")!;
  const { renderView } = await import("@/plugins/workspace/view-template");
  const use = `<use block="proactive.bar" path="/heute"/>`;
  const first = JSON.stringify(renderView(use, { rows: [], props: [], state: {}, data: {} } as never, { blocks: [block] }).nodes);
  const ai = first.match(/"name":"(_[^"]*ai)"/)![1];
  const t = first.match(/"name":"(_[^"]*t)"/)![1];
  assert.match(first, /proactive\.ideas/);
  const picked = renderView(use, { rows: [], props: [], state: {}, data: { [ai]: { steps: [{ href: "/workspace/7", title: "📋 Board", kind: "next", label: "Plan the day", why: "You start here most mornings." }], count: 1 }, [t]: { steps: [{ kind: "next", href: "/mail", title: "Mail", n: 2 }], count: 1 } } } as never, { blocks: [block] });
  assert.deepEqual(picked.errors, [], JSON.stringify(picked.errors));
  const nodes = JSON.stringify(picked.nodes);
  assert.match(nodes, /Plan the day/);
  assert.match(nodes, /You start here most mornings/);
  assert.doesNotMatch(nodes, /\/mail/, "the model's picks instead of the trail's");
});

test("its page says what the strip is in plain words and shows what it has learned so far — or that it needs a few days", { skip: SKIP }, async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE, "proactive.package.json"), "utf8"));
  const page = JSON.stringify(pkg.items.find((i: { id: string }) => i.id === "i1").content);
  assert.match(page, /What is this\?/);
  assert.match(page, /proactive\.learned/);
  assert.match(page, /allow it to use the AI/);
  const block = pkg.blocks.find((b: { def: { name: string } }) => b.def.name === "proactive.learned").def;
  const { renderView } = await import("@/plugins/workspace/view-template");
  const use = `<use block="proactive.learned"/>`;
  const first = renderView(use, { rows: [], props: [], state: {}, data: {} } as never, { blocks: [block] });
  assert.deepEqual(first.errors, [], JSON.stringify(first.errors));
  assert.match(JSON.stringify(first.nodes), /Nothing yet/);
  const name = JSON.stringify(first.nodes).match(/"name":"(_[^"]*t)"/)![1];
  const learned = renderView(use, { rows: [], props: [], state: {}, data: { [name]: { steps: [], count: 0, often: [{ kind: "often", href: "/mail", title: "Mail", n: 5 }] } } } as never, { blocks: [block] });
  assert.deepEqual(learned.errors, []);
  assert.match(JSON.stringify(learned.nodes), /"href":"\/mail"/);
  assert.doesNotMatch(JSON.stringify(learned.nodes), /Nothing yet/);
});
