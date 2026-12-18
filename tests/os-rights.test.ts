import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * The one rights gate (src/os/rights.ts, docs/kernel-and-os.md phase 4): each action says itself whether a view may do it — by itself or on
 * a click — and the gate answers for a view, a click, a flow and a lambda. The kernel's two lists of names are gone; what they allowed
 * is allowed exactly as before (the lists, as they were, below), and nothing more.
 */

const SETUP_READS = ["jira.connection", "jira.signin", "jira.boards", "gitlab.setup", "gitlab.signin", "gitlab.projects", "gitlab.cloning", "env.addresses", "workspace.agents-board", "jira.health", "gitlab.health", "sync.step", "mcp.servers"];
const WAS_AUTO = ["db.query", "db.get", "db.schema", "mail.thread", "mail.unread", "mail.mark-read", "zeff.grants", "mail.inbox-templates", "localai.config", "localai.probe", "bank.status", "oauth.status", "refs.card", ...SETUP_READS];
const WAS_USER = ["db.query", "db.get", "db.schema", "db.add", "db.insert", "db.update", "db.archive", "db.set-cells", "db.add-cells", "pref.set", "rows.update", "rows.archive", "mail.thread", "mail.unread", "row.reply.draft", "row.op", "mail.archive", "mail.archive-read", "mail.mark-read", "rows.set", "mail.gmail-change", "zeff.grants", "mail.inbox-templates", "mail.new-inbox", "localai.config", "localai.probe", "localai.test", "localai.save", "bank.status", "bank.save", "bank.auth", "bank.sync", "bank.import", "oauth.status", "oauth.connect-url", "oauth.disconnect", "refs.card", ...SETUP_READS, "jira.save-addresses", "jira.make-tokens", "jira.follow-boards", "gitlab.save-address", "gitlab.clone", "chrome.open", "env.create", "workspace.make-agents-board", "workspace.agents-board-seen", "mcp.add", "mcp.signin", "mcp.check"];

/** What came after the lists, each saying itself what a view may (the compliance rules and the two AI checks they ask; ticking a rule). */
const NEW_AUTO = ["compliance.rules", "compliance.checks", "ai.providers", "ai.guard", "ai.reach", "ai.unattended", "ai.instructions", "secrets.written", "confluence.search", "confluence.page", "chat.autopilot", "plugin.settings-state", "workspace.review-jobs", "rsi.offers", "rsi.rules", "rsi.report", "rsi.effects", "rsi.check", "rsi.slot"];
const NEW_CLICK = ["compliance.tick", "compliance.fix", "ai.use", "ai.instruct", "lookup.search", "workspace.send-ticket", "chat.autopilot-set", "plugin.save-setting", "gitlab.fetch-mr", "gitlab.review", "workspace.review-mr", "gitlab.make-token", "gitlab.follow-project", "jira.comment", "teams.send", "rsi.act", "rsi.rules.save", "rsi.slot.pin", "rsi.slot.hide", "rsi.slot.reset"];

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "jira", "gitlab", "todos", "work"] as const) setInstalled(id, true);
  await import("@/plugins/contributions");
  return { rights: await import("@/os/rights"), actions: await import("@/plugins/workspace/flows/actions") };
}

test("what a view may do is what the kernel's lists allowed — 1:1, now said by each action", async () => {
  const { rights } = await world();
  assert.deepEqual([...new Set(rights.viewActions("view"))].sort(), [...new Set([...WAS_AUTO, ...NEW_AUTO])].sort(), "by itself");
  assert.deepEqual([...new Set(rights.viewActions("click"))].sort(), [...new Set([...WAS_USER, ...NEW_AUTO, ...NEW_CLICK])].sort(), "on a click");
  // (reading by itself; what changes something only on a click)
  assert.equal(rights.viewMay("db.query", "view"), true);
  assert.equal(rights.viewMay("db.insert", "view"), false);
  assert.equal(rights.viewMay("db.insert", "click"), true);
  assert.equal(rights.viewMay("http.get", "click"), false, "an action for flows only");
  assert.equal(rights.viewMay("no.such-action", "click"), false);
});

test("a build can create an app page but cannot manage recovery or run live flows", async () => {
  const { rights } = await world();
  const { runAssistantRequest } = await import("@/plugins/workspace/agent-run");
  for (const name of ["workspace_write_kernel", "workspace_write_os", "workspace_safe_mode", "workspace_undo", "workspace_keep_app_state", "workspace_restore_app", "workspace_package_rollback", "workspace_restore_lambda", "workspace_restore_plugin", "workspace_unknown"]) {
    assert.equal(rights.may({ kind: "builder" }, { name, writes: true }), false, name);
  }
  assert.ok(rights.may({ kind: "builder", args: { dry: true } }, { name: "workspace_run_flow", writes: true }));
  assert.ok(rights.may({ kind: "builder" }, { name: "workspace_save_plugin", writes: true }), "a plugin's manifest and translations are kit");
  let round = 0;
  const result = await runAssistantRequest("Make a sample page", { ask: async (prompt) => {
    if (round++) return { calls: [], reply: "Finished." };
    assert.doesNotMatch(prompt, /### workspace_(keep_app_state|restore_app|package_rollback|restore_lambda)\b/);
    return { reply: "", calls: [
      { tool: "workspace_keep_app_state", args: { id: "sample" } },
      { tool: "workspace_run_flow", args: { flow: "sample", dry: false } },
      { tool: "workspace_create_page", args: { title: "Sample" } },
    ] };
  } });
  assert.equal(result.failed, 2);
  assert.ok(result.undo);
  assert.ok(result.made.some((part) => part.title === "Sample"));
});

test("the gate says why not, as the views and lambdas did", async () => {
  const { rights, actions } = await world();
  assert.match(rights.whyNot({ kind: "view" }, actions.flowAction("db.insert")!) ?? "", /A view can't do “db\.insert” by itself — only .*db\.query.*; the rest takes a click/);
  assert.match(rights.whyNot({ kind: "click" }, "no.such-action") ?? "", /A button can't do “no\.such-action” — only /);
  // A lambda: what its lambda.json names, and only reading.
  const insert = actions.flowAction("db.insert")!;
  const query = actions.flowAction("db.query")!;
  assert.match(rights.whyNot({ kind: "lambda", zeff: ["db.query"] }, insert) ?? "", /may not call “db\.insert” — name it in lambda\.json's "zeff"/);
  assert.match(rights.whyNot({ kind: "lambda", zeff: ["db.insert"] }, insert) ?? "", /changes something — a lambda only reads/);
  assert.equal(rights.whyNot({ kind: "lambda", zeff: ["db.query"] }, query), null);
  // A flow: what it was granted (an action that needs the right to send, without it).
  const sends = actions.flowActions().find((a) => (a.needs ?? []).includes("send"));
  assert.ok(sends, "an action that sends");
  assert.ok(rights.whyNot({ kind: "flow", perms: {} }, sends!), "not granted: refused");
  assert.equal(rights.whyNot({ kind: "flow", perms: { send: true, api: true, ai: true, web: ["*"] } }, { ...sends!, needs: ["send"] }), null);
});

test("an external plugin's action may say a view may do it — and one that writes takes a click", async () => {
  const { parseManifest } = await import("@/lib/ext/manifest");
  const base = { id: "view-demo", name: "View demo", version: "1.0.0", apiVersion: 1, contributes: { functions: [{ name: "count", runtime: "python", file: "fn/count.py" }], flowActions: [] as unknown[] } };
  const ok = parseManifest(JSON.stringify({ ...base, contributes: { ...base.contributes, flowActions: [{ name: "count", label: "Count", function: "count", view: "auto" }] } }));
  assert.ok(ok.ok, ok.ok ? "" : ok.error);
  assert.equal(ok.ok && ok.manifest.contributes.flowActions[0].view, "auto");
  const bad = parseManifest(JSON.stringify({ ...base, contributes: { ...base.contributes, flowActions: [{ name: "count", label: "Count", function: "count", view: "auto", writes: true }] } }));
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.error, /an action that writes takes a click/);
});
