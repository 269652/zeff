import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * The agents' tools: a plugin's tool that keeps failing in a run is a problem Zeff offers to repair (🔔, 🩹); an agent may write itself a
 * tool — a plugin with an MCP server — which stays off until the person switches it on, and is asked for in the 🔔 until then; every
 * worker is told the tools it has and how it gets one of its own.
 */

type Res = { isError?: boolean; content: { text: string }[] };
const text = (r: Res) => r.content.map((c) => c.text).join("\n");

async function setup() {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const { registerWorkspaceTools } = await import("@/plugins/workspace/mcp");
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  const server = { registerTool: (name: string, _def: unknown, h: (...a: unknown[]) => unknown) => void handlers.set(name, h) };
  const ok = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });
  const run = async (fn: () => unknown) => {
    try {
      return await fn();
    } catch (e) {
      return fail(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  registerWorkspaceTools(server as never, { run, ok, fail } as never);
  return (name: string, args: unknown) => handlers.get(name)!(args, {}) as Promise<Res>;
}

/** A run's log as Claude writes it: calls of a tool, and what each answered. */
function runLog(tool: string, answers: { ok: boolean; text: string }[]): string {
  return answers
    .flatMap((a, i) => [
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${i}`, name: tool, input: { text: "Suche starten", n: i } }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, is_error: !a.ok, content: [{ type: "text", text: a.text }] }] } }),
    ])
    .join("\n");
}

const manifest = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: "Shop tools",
  version: "1.0.0",
  apiVersion: 1,
  description: "The shop backend's orders for the agents.",
  permissions: ["exec"],
  contributes: { workerMcpServers: { shop: { command: "node", args: ["./server.mjs"] } }, ...extra },
});

test("a plugin's tool that keeps failing in a run is a problem offered for repair; one failure is not; going well ends it", async () => {
  process.env.ZEFF_PLUGINS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
  const { pluginToolUses, noteToolFailures } = await import("@/rsi/tool-failures");
  const p = await import("@/lib/problems");
  const tool = "mcp__ext-browser-mcp-browser__browser_click";

  const uses = pluginToolUses(runLog(tool, [{ ok: false, text: "Fehler: Timeout 4000ms" }, { ok: true, text: "ok" }, { ok: false, text: "Fehler: Timeout 4000ms" }]));
  assert.deepEqual(uses.map((u) => [u.server, u.tool, u.calls, u.fails]), [["ext-browser-mcp-browser", "browser_click", 3, 2]]);
  assert.match(uses[0].failures[0].input, /Suche starten/);
  // (Zeff's own tools and the CLI's are not a plugin's)
  assert.deepEqual(pluginToolUses(runLog("mcp__zeff__workspace_read", [{ ok: false, text: "x" }, { ok: false, text: "x" }])), []);

  assert.deepEqual(await noteToolFailures(1, runLog(tool, [{ ok: false, text: "Timeout" }, { ok: true, text: "ok" }])), [], "once is not again and again");
  const [id] = await noteToolFailures(2, runLog(tool, [{ ok: false, text: "Timeout 4000ms" }, { ok: false, text: "intercepts pointer events" }]));
  const prob = p.getProblem(id)!;
  assert.equal(prob.kind, "tool");
  assert.match(prob.ref, /browser_click$/);
  assert.match(prob.detail.logs!.join("\n"), /browser_click\(.*Suche starten.*\) → intercepts pointer events/);
  assert.equal(prob.href, "/work?run=2");

  const [again] = await noteToolFailures(3, runLog(tool, [{ ok: false, text: "something else" }, { ok: false, text: "and else" }]));
  assert.equal(again, id, "the same tool failing in the next run counts up the same problem");
  assert.equal(p.getProblem(id)!.count, 2);

  const { lookFor } = await import("@/rsi/repair");
  assert.match(lookFor(p.getProblem(id)!), /workspace_plugin_source[\s\S]*workspace_save_plugin[\s\S]*switched off/);

  await import("@/rsi/server");
  const { osAttention } = await import("@/os/notifications");
  const notice = (await osAttention()).find((a) => a.key.startsWith(`tool-failing:${id}`));
  assert.ok(notice, "the 🔔 offers the repair");
  assert.equal(notice.href, `/problems#problem-${id}`);

  await noteToolFailures(4, runLog(tool, [{ ok: true, text: "ok" }, { ok: true, text: "ok" }]));
  assert.equal(p.getProblem(id)!.status, "gone", "it went well again");
});

test("an agent may write itself a tool — an MCP server, no hooks — saved switched off and asked to be switched on in the 🔔", async () => {
  const call = await setup();
  process.env.ZEFF_PLUGINS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
  const { isEnabled, setEnabled, pluginsRoot } = await import("@/lib/ext/registry");
  const { toolsToSwitchOn } = await import("@/rsi/tools-to-switch-on");
  await import("@/rsi/server");
  const { osAttention } = await import("@/os/notifications");
  const files = { "server.mjs": "process.stdin.resume();\n" };

  const hooks = await call("workspace_save_plugin", { id: "shop-tools", manifest: manifest("shop-tools", { hooks: { "work.run.finished": { command: "node", args: ["./h.mjs"] } } }), files });
  assert.equal(hooks.isError, true, "hooks stay out of the AI's hands");
  assert.match(text(hooks), /isn't the AI's to write/);
  assert.ok(!fs.existsSync(path.join(pluginsRoot(), "shop-tools")));

  const saved = await call("workspace_save_plugin", { id: "shop-tools", manifest: manifest("shop-tools"), files });
  assert.ok(!saved.isError, text(saved));
  assert.match(text(saved), /SWITCHED OFF[\s\S]*Zeff asks them to/);
  assert.equal(isEnabled("shop-tools"), false, "nothing the AI wrote runs before the person's click");
  assert.deepEqual((await toolsToSwitchOn()).map((w) => [w.id, w.name]), [["shop-tools", "Shop tools"]]);
  const notice = (await osAttention()).find((a) => a.key.startsWith("tool-switch-on:shop-tools"));
  assert.ok(notice);
  assert.equal(notice.href, "/plugins#ext-shop-tools");
  assert.match(notice.title, /Shop tools/);

  setEnabled("shop-tools", true);
  assert.deepEqual(await toolsToSwitchOn(), [], "switched on: no longer asked");

  const { workerTools } = await import("@/lib/work/brief");
  const rules = workerTools();
  assert.match(rules, /„ext-shop-tools-shop“/, "every worker is told the tools it has");
  assert.match(rules, /mcp__zeff__workspace_save_plugin[\s\S]*ausgeschaltet, bis der Nutzer es einschaltet/);
});

test("a draft in a view: shown in its situation, its text, whom it pings and the action a click sends it with — a Jira comment is a click's to post", async () => {
  await setup();
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["jira", "teams"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  const { renderView, parseView, viewReference } = await import("@/plugins/workspace/view-template");
  const base = { rows: [], props: [], titleName: "Name", app: {}, db: { id: 1, title: "T" } };
  const src = '{{#if data.check.failed}}<draft do="jira.comment" with="ticket={{ data.check.key }}" text="{{ data.check.findings }}" people="Ana Weber, Ben Ott" title="Findings" label="Post to Jira"/>{{/if}}';
  assert.deepEqual(parseView(src).errors, []);
  const failed = renderView(src, { ...base, state: {}, data: { check: { failed: true, key: "SIT-7", findings: "Der Filter fehlt." } } } as never);
  assert.deepEqual(failed.errors, []);
  assert.match(JSON.stringify(failed), /"draft"[\s\S]*"do":"jira.comment"[\s\S]*Der Filter fehlt\.[\s\S]*Ana Weber, Ben Ott/);
  const passed = renderView(src, { ...base, state: {}, data: { check: { failed: false } } } as never);
  assert.doesNotMatch(JSON.stringify(passed), /"draft"/, "not its situation: not shown");
  assert.match(viewReference(), /DRAFTS[\s\S]*only your click sends it/);
  const { viewActions } = await import("@/os/rights");
  assert.ok(viewActions("click").includes("jira.comment"), "a click may post a Jira comment");
  assert.ok(!viewActions("view").includes("jira.comment"), "a view by itself never");
  // (the channel picked on the fly: Teams instead of Jira — a message, a click's too)
  const withTeams = renderView('<draft do="jira.comment" with="ticket=SIT-7" text="x" channels=\'[{"label":"Teams","do":"teams.send"}]\'/>', { ...base, state: {}, data: {} } as never);
  assert.deepEqual(withTeams.errors, []);
  assert.match(JSON.stringify(withTeams), /teams\.send/);
  assert.ok(viewActions("click").includes("teams.send"));
  assert.ok(!viewActions("view").includes("teams.send"));
  assert.match(viewReference(), /channels=/);
});
