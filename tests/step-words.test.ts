import assert from "node:assert/strict";
import test from "node:test";

/** What a chat's agent is doing, in words (src/lib/work/step-words.ts): what the chat box says while it works without a word to you. */
test("a tool call in words — Zeff's own by what it does, the program's by kind; an unknown one by its name", async () => {
  const { stepWords } = await import("@/lib/work/step-words");
  assert.equal(stepWords("mcp__zeff__workspace_save_flow"), "saving a flow");
  assert.equal(stepWords("zeff__workspace_flow_docs"), "reading how flows are made");
  assert.equal(stepWords("zeff__workspace_repro_test"), "testing it");
  assert.equal(stepWords("zeff__workspace_widget"), "building a widget");
  assert.equal(stepWords("zeff__workspace_create_database"), "making a database");
  assert.equal(stepWords("ToolSearch"), "looking for the right tool");
  assert.equal(stepWords("PowerShell"), "running a command");
  assert.equal(stepWords("WebFetch"), "reading a web page");
  assert.equal(stepWords("zeff__workspace_frobnicate_thing"), "frobnicate thing");
});
