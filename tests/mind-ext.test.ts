import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

/**
 * Mind (zeff-plugins/plugins/mind-ext): 🧠 in the header — what you seem to be doing right now, one thought, quick steps; a current state
 * that changes as you work, thought by a small AI model. Built of the kit: a header item with a status flow and a popover block.
 */
setupTempData();
const PLUGINS = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
process.env.ZEFF_PLUGINS_DIR = PLUGINS;
const SOURCE = repoPlugin("mind-ext");
const SKIP = skipWithoutRepo("mind-ext");

before(async () => void (await import("@/plugins/contributions")));
after(() => fs.rmSync(PLUGINS, { recursive: true, force: true }));

test("the plugin folder is valid; on, 🧠 is in the header with its status flow, and its AI task is small and answered from memory", { skip: SKIP }, async () => {
  fs.cpSync(SOURCE, path.join(PLUGINS, "mind-ext"), { recursive: true });
  const { checkPluginFolder } = await import("@/lib/ext/check");
  const checked = checkPluginFolder(path.join(PLUGINS, "mind-ext"));
  assert.deepEqual(checked.errors, [], checked.errors.join("; "));
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos"]) setInstalled(id as never, true);
  const { setEnabled } = await import("@/lib/ext/registry");
  setEnabled("mind-ext", true);
  const { shownHeaderItems } = await import("@/os/header-items");
  const item = (await shownHeaderItems()).find((i) => i.plugin === "mind-ext")!;
  assert.deepEqual([item.icon, item.block, item.status], ["🧠", "mind.now", { flow: "mind.think" }]);
  const { pluginAiTasks } = await import("@/plugins/llm/plugin-tasks");
  const task = pluginAiTasks().find((x) => x.id === "mind-ext.think")!;
  assert.deepEqual([task.small, task.idempotent], [true, true]);
  const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE, "mind.package.json"), "utf8"));
  assert.equal(pkg.blocks[0].def.template.trim(), fs.readFileSync(path.join(SOURCE, "blocks", "now.html"), "utf8").trim());
});

test("it thinks from where you are, your usual next pages and what is due — titles only; its quick steps are only addresses it was given; without the AI it says where you are", { skip: SKIP }, async () => {
  const life = await import("@/plugins/workspace/package-life");
  const pkg = (await life.findOffered("mind-ext"))!;
  assert.deepEqual(life.checkRequirements(pkg), []);
  assert.ok((await life.installTracked(pkg, null, { allow: true })).remembered);
  const { flowByName } = await import("@/plugins/workspace/flows/store");
  assert.equal(flowByName("mind.think")?.permissions?.ai, true);

  const store = await import("@/plugins/workspace/store");
  const board = store.createPage({ title: "Board", icon: "📋", markdown: "Geheimer Inhalt der Seite" } as never);
  const { recordUse } = await import("@/lib/usage");
  const t0 = Date.now() - 3 * 864e5;
  for (let d = 0; d < 3; d++) {
    recordUse({ kind: "page", name: "/heute" }, new Date(t0 + d * 864e5));
    recordUse({ kind: "page", name: "/workspace/[id]", ref: String(board) }, new Date(t0 + d * 864e5 + 60000));
  }
  const { addNoteTodo } = await import("@/lib/todos/store");
  const today = new Date().toLocaleDateString("sv-SE");
  addNoteTodo({ ticket: "", text: "Angebot an die Werkstatt schicken", kind: "task", owner: "me", refs: [], runId: null, due: today });

  const { extensionPoint } = await import("@/lib/plugin-kit/extension-point");
  const { AI_ACTIONS } = await import("@/plugins/workspace/flows/ai-actions");
  const asked: { prompt: string; task: string }[] = [];
  let answer: unknown = { focus: "Du planst deinen Tag", thought: "Schick zuerst das Angebot — es ist heute fällig.", actions: [{ href: "https://evil.example", label: "Weg" }, { href: `/workspace/${board}`, label: "Board ansehen" }] };
  const fake = (r: () => unknown) => extensionPoint("workspace.flowActions").contribute("core:ai", [...AI_ACTIONS.filter((x) => x.name !== "ai.json"), { name: "ai.json", group: "ai", label: "AI (test)", summary: "", input: [], output: "", run: async (i: Record<string, unknown>) => (asked.push({ prompt: String(i.prompt), task: String(i.task) }), r()) }] as never);
  fake(() => answer);
  try {
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const r = await runFlow("mind.think", { path: "/heute" });
    assert.equal(r.status, "done", r.error ?? "");
    const out = r.output as { focus: string; thought: string; actions: { href: string; label: string }[]; ai: boolean; icon: string; dot: boolean; tip: string };
    assert.deepEqual([out.focus, out.thought, out.ai, out.icon, out.dot], ["Du planst deinen Tag", "Schick zuerst das Angebot — es ist heute fällig.", true, "💡", false]);
    assert.deepEqual(out.actions, [{ href: `/workspace/${board}`, label: "Board ansehen" }], "an address it wasn't given is dropped");
    assert.equal(out.tip, out.thought);
    assert.equal(asked[0].task, "mind-ext.think");
    assert.match(asked[0].prompt, /They are at: Heute \(\/heute\)/);
    assert.match(asked[0].prompt, /Angebot an die Werkstatt schicken — a todo, due today/);
    assert.match(asked[0].prompt, new RegExp(`/workspace/${board} — 📋 Board — where they stopped last time`), "the last page of the sitting before: offered first");
    assert.match(asked[0].prompt, /, \d\d:(00|15|30|45)\./, "the quarter hour: the same prompt — answered from memory — within it");
    assert.doesNotMatch(asked[0].prompt, /Geheimer Inhalt/, "titles only, never what a page says");

    // The AI fails: where you are and what is due, the usual next pages as steps
    answer = undefined;
    fake(() => {
      throw new Error("no AI");
    });
    const plain = (await runFlow("mind.think", { path: "/heute" })).output as { focus: string; ai: boolean; icon: string; actions: { href: string }[] };
    assert.deepEqual([plain.focus, plain.ai, plain.icon], ["On Heute · 1 due today", false, "🧠"]);
    assert.ok(plain.actions.some((a) => a.href === `/workspace/${board}`));
  } finally {
    extensionPoint("workspace.flowActions").contribute("core:ai", AI_ACTIONS as never);
  }

  // The popover: thinking while it loads, then the state — only actions a view may do
  const { getBlock } = await import("@/plugins/workspace/block-store");
  const block = getBlock("mind.now")!;
  const { renderView } = await import("@/plugins/workspace/view-template");
  const use = `<use block="mind.now" path="/heute"/>`;
  const first = renderView(use, { rows: [], props: [], state: {}, data: {} } as never, { blocks: [block] });
  assert.deepEqual(first.errors, [], JSON.stringify(first.errors));
  assert.match(JSON.stringify(first.nodes), /Thinking about what you are doing/);
  const name = JSON.stringify(first.nodes).match(/"name":"(_[^"]*m)"/)![1];
  const shown = renderView(use, { rows: [], props: [], state: {}, data: { [name]: { focus: "Du planst deinen Tag", thought: "Schick zuerst das Angebot.", actions: [{ href: "/workspace/7", label: "Board ansehen" }], ai: true } } } as never, { blocks: [block] });
  assert.deepEqual(shown.errors, [], JSON.stringify(shown.errors));
  const nodes = JSON.stringify(shown.nodes);
  for (const s of ["Du planst deinen Tag", "Schick zuerst das Angebot", "Board ansehen", "/workspace/7"]) assert.ok(nodes.includes(s), s);
  assert.doesNotMatch(nodes, /Without the AI/);
  const { whyNot } = await import("@/os/rights");
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  for (const n of [...new Set([...block.template.matchAll(/\bdo="([\w.-]+)"/g)].map((x) => x[1]))]) assert.equal(whyNot({ kind: "click" }, flowAction(n) ?? n), null, n);
});
