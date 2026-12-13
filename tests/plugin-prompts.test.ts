import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();
const PLUGINS = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugin-prompts-"));
process.env.ZEFF_PLUGINS_DIR = PLUGINS;
delete process.env.ZEFF_SAFE_MODE;

/**
 * A plugin's prompts (manifest `prompts`): pages of System → Prompts while it is on, made with the text of its file; the code reads
 * the page (your change) through prompts.fill; reset puts the file's text back; a key of Zeff's own stays Zeff's.
 */
const MANIFEST = {
  id: "asker",
  name: "Asker",
  apiVersion: 1,
  contributes: {
    prompts: [
      { key: "asker-plan", group: "Knowledge", title: "Asker: the plan", uses: "What to look up", file: "prompts/plan.md", vars: ["question"] },
      { key: "ticket-lage", group: "Knowledge", title: "Not Zeff's Lage", file: "prompts/plan.md" },
    ],
  },
};

test("a plugin's prompts: a page each while it is on, the file's text, your change read by the code, reset to the file", async () => {
  const reg = await import("@/lib/ext/registry");
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "knowledge"]) setInstalled(id, true);
  const { parseManifest } = await import("@/lib/ext/manifest");
  assert.ok(parseManifest(JSON.stringify(MANIFEST)).ok);
  assert.equal(parseManifest(JSON.stringify({ ...MANIFEST, contributes: { prompts: [{ key: "x", group: "Nowhere", title: "X", file: "x.md" }] } })).ok, false, "a group Zeff has");
  assert.equal(parseManifest(JSON.stringify({ ...MANIFEST, contributes: { prompts: [{ key: "x", group: "Knowledge", title: "X", file: "../x.md" }] } })).ok, false, "a file of the plugin's");

  fs.mkdirSync(path.join(PLUGINS, "asker", "prompts"), { recursive: true });
  fs.writeFileSync(path.join(PLUGINS, "asker", "zeff-plugin.json"), JSON.stringify(MANIFEST));
  fs.writeFileSync(path.join(PLUGINS, "asker", "prompts", "plan.md"), "Plane die Abfrage für: {{question}}\r\n");
  reg.scanPlugins(true);
  const p = await import("@/lib/prompts");
  const w = await import("@/plugins/workspace/store");
  const { markdownToDoc } = await import("@/plugins/workspace/doc");

  assert.equal((await p.systemPrompts()).some((x) => x.key === "asker-plan"), false, "off: not there");
  reg.setEnabled("asker", true);
  await p.ensureSystemPrompts();
  const all = await p.systemPrompts();
  const mine = all.find((x) => x.key === "asker-plan")!;
  assert.ok(mine?.pageId, "a page for it");
  assert.deepEqual([mine.group, mine.title, mine.uses, mine.vars, mine.modified], ["Knowledge", "Asker: the plan", "What to look up", ["question"], false]);
  assert.equal(w.getPage(w.getPage(mine.pageId!)!.parentId!)!.title, "Knowledge", "in its group");
  assert.equal(all.filter((x) => x.key === "ticket-lage").length, 1, "Zeff's key stays Zeff's");
  assert.notEqual(all.find((x) => x.key === "ticket-lage")!.title, "Not Zeff's Lage");

  // The code (a lambda, through prompts.fill) reads it: untouched, its own template; changed, the page.
  const TEMPLATE = "Plane die Abfrage für: {{question}}";
  assert.equal(p.fillPrompt("asker-plan", TEMPLATE, { question: "Wie viele?" }), "Plane die Abfrage für: Wie viele?");
  w.updatePage(mine.pageId!, { content: markdownToDoc("Nur Zahlen. Frage: {{question}}") });
  assert.equal(p.fillPrompt("asker-plan", TEMPLATE, { question: "Wie viele?" }), "Nur Zahlen. Frage: Wie viele?");
  assert.equal((await p.systemPrompts()).find((x) => x.key === "asker-plan")!.modified, true);
  await p.resetSystemPrompt(mine.pageId!);
  assert.equal((await p.systemPrompts()).find((x) => x.key === "asker-plan")!.modified, false, "reset: the file's text");
  assert.equal(p.fillPrompt("asker-plan", TEMPLATE, { question: "Wie viele?" }), "Plane die Abfrage für: Wie viele?", "untouched again: the template");

  reg.setEnabled("asker", false);
  assert.equal((await p.systemPrompts()).some((x) => x.key === "asker-plan"), false, "off again: gone from the list");
});
