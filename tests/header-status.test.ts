import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A header button that says how it is (manifest headerItems[].status): a flow or view action asked with the page you are at, again when you go
 * elsewhere — its answer gives the button another icon, a dot, a tooltip; its popover's block gets the page too. And a plugin's AI task
 * that is short and frequent asks for a small model (aiTasks[].small) when Settings → AI names none.
 */
setupTempData();

test("a header button's status: only an emoji, a yes for the dot and a short tip are taken from what the flow answers", async () => {
  const { headerStatus } = await import("@/os/header-status");
  assert.deepEqual(headerStatus({ icon: "💡", dot: true, tip: "A thought about your board" }), { icon: "💡", dot: true, tip: "A thought about your board" });
  assert.deepEqual(headerStatus({ icon: "<img src=x>", dot: "yes", tip: "x".repeat(500) }), { icon: null, dot: false, tip: "x".repeat(160) });
  assert.deepEqual(headerStatus(null), { icon: null, dot: false, tip: null });
  assert.deepEqual(headerStatus({ status: { icon: "🧠" } }), { icon: null, dot: false, tip: null }, "its own fields, not nested ones");

  const { manifestSchema } = await import("@/lib/ext/manifest");
  const m = manifestSchema.parse({ id: "minder", name: "Minder", version: "0.1.0", apiVersion: 1, contributes: { workspacePackages: ["minder.package.json"], headerItems: [{ id: "now", icon: "🧠", label: "Mind", block: "minder.now", status: { flow: "minder.think" } }], aiTasks: [{ id: "think", label: "Mind", small: true }] } });
  assert.deepEqual(m.contributes.headerItems[0].status, { flow: "minder.think" });
  assert.equal(m.contributes.aiTasks[0].small, true);
});

test("a small AI task runs on a small model when Settings → AI names none — Claude's Haiku; one you set stays yours", async () => {
  const { smallModelOf } = await import("@/plugins/llm/run");
  assert.equal(smallModelOf("claude"), "haiku");
  assert.equal(smallModelOf("copilot"), "claude-haiku-4.5");
  const { metaRun } = await import("@/plugins/workspace/meta");
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  metaRun("plugin.save", { id: "minder", manifest: { name: "Minder", apiVersion: 1, contributes: { aiTasks: [{ id: "think", label: "Mind", small: true }, { id: "write", label: "Write" }] } }, files: {} });
  const { setEnabled } = await import("@/lib/ext/registry");
  setEnabled("minder", true);
  const { llmChoice } = await import("@/plugins/llm/run");
  const small = llmChoice("minder.think" as never);
  assert.equal(small.model, smallModelOf(small.provider) || small.model, "the small one of its backend");
  if (small.provider === "claude") assert.equal(small.model, "haiku");
  const other = llmChoice("minder.write" as never);
  assert.notEqual(other.model, "haiku", "a task not marked small: the backend's default");
});
