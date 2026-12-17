import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * What Zeff notes about its own use (lib/usage, docs/usage.md): names and counts only — a page's address without what it was
 * opened for, a flow's, a function's, a button action's name, how long, whether it failed; a switch that stops it; nothing of a
 * demo account; single uses for 90 days and day totals for two years; a flow reads it only when it was granted the tables. And
 * the flow runs' own records: the old ones go.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  const usage = await import("@/lib/usage");
  usage.setRecording(true);
  usage.clearUsage();
  return { usage, s: await import("@/plugins/workspace/flows/store"), e: await import("@/plugins/workspace/flows/engine") };
}

let n = 0;
const name = (base: string) => `${base}.u${++n}`;

test("a page's address becomes a name: what it was opened for is left out, a page's number is its ref", async () => {
  const { routeName, cleanRoute } = await import("@/lib/usage/shared");
  assert.deepEqual(routeName("/todos", {}), { name: "/todos", ref: "" });
  assert.deepEqual(routeName("/workspace/12", { id: "12" }), { name: "/workspace/[id]", ref: "12" });
  // (whose page it was is nobody's business: the slug goes, encoded or not)
  assert.deepEqual(routeName("/personen/anna-b", { slug: ["anna-b"] }), { name: "/personen/[...slug]", ref: "" });
  assert.deepEqual(routeName("/kanban/Mein%20Board/3", { rest: ["Mein%20Board", "3"] }), { name: "/kanban/[...rest]", ref: "" });
  assert.deepEqual(routeName("/settings/mail/account/me%40example.com", { key: "me%40example.com" }), { name: "/settings/mail/account/[key]", ref: "" });
  // (a part of Zeff keeps its name)
  assert.deepEqual(routeName("/settings/gmail", { integration: "gmail" }), { name: "/settings/gmail", ref: "" });
  assert.deepEqual(routeName("/ext/view/learn-ext/courses", { plugin: "learn-ext", panel: "courses" }), { name: "/ext/view/learn-ext/courses", ref: "" });
  // (of the query: only the part that names a page of its own — never a search)
  const query = (q: string) => new URLSearchParams(q);
  assert.deepEqual(routeName("/todos", {}, query("part=tickets&q=steuer+2024")), { name: "/todos?part=tickets", ref: "" });
  assert.deepEqual(routeName("/todos", {}, query("q=steuer")), { name: "/todos", ref: "" });
  // (the server cleans once more: whatever isn't a name is taken out)
  assert.equal(cleanRoute("/people/Anna B/12?q=secret#x"), "/people/[…]/[n]");
  assert.equal(cleanRoute("/todos?part=tickets"), "/todos?part=tickets");
  assert.equal(cleanRoute("/todos?part=tickets&q=x"), "/todos");
});

test("a use is noted with its day's total; how long a page was in view grows, never shrinks", async () => {
  const { usage } = await world();
  const at = new Date(2026, 10, 30, 9, 15);
  const id = usage.recordUse({ kind: "page", name: "/workspace/[id]", ref: "12" }, at);
  assert.ok(id);
  usage.recordUse({ kind: "page", name: "/workspace/[id]", ref: "12" }, at);
  usage.recordUse({ kind: "flow", name: "mail.sync", via: "schedule", ms: 420, ok: false }, at);
  usage.pageSeen(id!, 30_000);
  usage.pageSeen(id!, 90_000);
  usage.pageSeen(id!, 10_000); // (an older word arriving late)
  const last = usage.recentUses();
  assert.deepEqual(last.map((u) => [u.kind, u.name, u.ref, u.via, u.ms, u.ok, u.day, u.hour]), [
    ["flow", "mail.sync", "", "schedule", 420, false, "2026-11-30", 9],
    ["page", "/workspace/[id]", "12", "", null, true, "2026-11-30", 9],
    ["page", "/workspace/[id]", "12", "", 90_000, true, "2026-11-30", 9],
  ]);
  const totals = usage.usageTotals({ days: 30 }, at);
  assert.deepEqual(totals.map((t) => [t.kind, t.name, t.ref, t.n, t.fails, t.ms, t.days, t.last]), [
    ["page", "/workspace/[id]", "12", 2, 0, 90_000, 1, "2026-11-30"],
    ["flow", "mail.sync", "", 1, 1, 420, 1, "2026-11-30"],
  ]);
  assert.deepEqual(usage.usageTotals({ days: 30, kind: "flow" }, at).map((t) => t.name), ["mail.sync"]);
  // (a time that isn't one, a kind that isn't one, a name that is none: not noted — and never an error)
  assert.equal(usage.recordUse({ kind: "nope" as never, name: "x" }), null);
  assert.equal(usage.recordUse({ kind: "flow", name: "   " }), null);
  assert.equal(usage.recentUses().length, 3);
  // (a page's name is cleaned on the way in, a ref is a number or nothing)
  usage.recordUse({ kind: "page", name: "/personen/Anna B?q=x", ref: "anna" }, at);
  assert.deepEqual([usage.recentUses(1)[0].name, usage.recentUses(1)[0].ref], ["/personen/[…]", ""]);
  // (a page in view counts at most four hours)
  const long = usage.recordUse({ kind: "page", name: "/todos" }, at)!;
  usage.pageSeen(long, 30 * 3600_000);
  assert.equal(usage.recentUses(1)[0].ms, 4 * 3600_000);
});

test("the switch: off notes nothing and keeps what was noted; deleting removes it all", async () => {
  const { usage } = await world();
  usage.recordUse({ kind: "page", name: "/todos" });
  usage.setRecording(false);
  assert.equal(usage.recordingOn(), false);
  assert.equal(usage.recordUse({ kind: "page", name: "/mail" }), null);
  assert.equal(await usage.noted({ kind: "flow", name: "x" }, () => 7), 7);
  assert.deepEqual(usage.usageKept().events, 1);
  usage.setRecording(true);
  assert.ok(usage.recordUse({ kind: "page", name: "/mail" }));
  usage.clearUsage();
  assert.deepEqual(usage.usageKept(), { events: 0, days: 0, since: null });
});

test("a demo account's use is never noted", async () => {
  const { usage } = await world();
  const { addAccount, setAccountsInstalled, withAccount } = await import("@/db/accounts");
  setAccountsInstalled(true);
  const demo = addAccount("Demo", "amber", undefined, { demo: true });
  withAccount(demo.id, () => {
    assert.equal(usage.recordingOn(), false);
    assert.equal(usage.recordUse({ kind: "page", name: "/todos" }), null);
    assert.equal(usage.usageKept().events, 0);
  });
  // (each account's own: what the first one notes isn't the demo's)
  assert.ok(usage.recordUse({ kind: "page", name: "/todos" }));
  assert.equal(usage.usageKept().events, 1);
  withAccount(demo.id, () => assert.equal(usage.usageKept().events, 0));
});

test("single uses go after 90 days, day totals after two years", async () => {
  const { usage } = await world();
  const now = new Date(2026, 11, 2, 12);
  const daysAgo = (d: number) => new Date(now.getTime() - d * 864e5);
  for (const d of [0, 89, 91, 400, 731]) usage.recordUse({ kind: "page", name: "/todos" }, daysAgo(d));
  assert.deepEqual(usage.pruneUsage(now), { events: 3, days: 1 });
  assert.deepEqual(usage.usageKept().events, 2);
  assert.deepEqual(usage.usageKept().days, 4);
  // (the totals of the days whose single uses are gone still count)
  assert.equal(usage.usageTotals({ days: 500 }, now)[0].n, 4);
});

test("noted(): how long it took, and failed when it threw or its answer says so", async () => {
  const { usage } = await world();
  assert.equal(await usage.noted({ kind: "lambda", name: "a.ok" }, async () => "fine"), "fine");
  await usage.noted({ kind: "lambda", name: "a.says-no" }, async () => ({ ok: false }), (r) => !r.ok);
  await assert.rejects(usage.noted({ kind: "lambda", name: "a.throws" }, async () => Promise.reject(new Error("boom"))), /boom/);
  const by = Object.fromEntries(usage.recentUses().map((u) => [u.name, u]));
  assert.deepEqual([by["a.ok"].ok, by["a.says-no"].ok, by["a.throws"].ok], [true, false, false]);
  assert.ok(typeof by["a.ok"].ms === "number");
});

test("a flow's run is noted by its name — what started it, whether it failed; a dry run isn't a use; nothing of its input", async () => {
  const { usage, s, e } = await world();
  const ok = s.createFlow({ name: name("fine"), inputs: [{ name: "secret", type: "text" }], nodes: [{ id: "a", kind: "set", vars: { x: "1" } }], output: "{{ vars.x }}" });
  const bad = s.createFlow({ name: name("broken"), nodes: [{ id: "a", kind: "script", code: "throw new Error('nope');" }] });
  await e.runFlow(ok, { secret: "my bank password" }, { trigger: { kind: "button" } });
  await e.runFlow(ok, {}, { trigger: { kind: "button" }, via: "view" });
  await e.runFlow(ok, {}, { trigger: { kind: "schedule" } });
  await e.runFlow(ok, {}, { dry: true });
  assert.equal((await e.runFlow(bad, {})).status, "failed");
  const uses = usage.recentUses().reverse();
  assert.deepEqual(uses.map((u) => [u.kind, u.name, u.via, u.ok]), [
    ["flow", ok.name, "click", true],
    ["flow", ok.name, "view", true],
    ["flow", ok.name, "schedule", true],
    ["flow", bad.name, "manual", false],
  ]);
  const { getSqlite } = await import("@/db");
  const all = JSON.stringify([getSqlite().prepare("select * from usage_events").all(), getSqlite().prepare("select * from usage_days").all()]);
  assert.ok(!all.includes("bank password") && !all.includes("nope"), "neither an input nor an error's text is kept");
});

test("a flow reads what was noted only when it was granted the tables", async () => {
  const { usage, s, e } = await world();
  usage.recordUse({ kind: "page", name: "/todos" });
  usage.recordUse({ kind: "page", name: "/todos" });
  const read = (permissions: Record<string, unknown>) =>
    s.createFlow({ name: name("reads"), permissions, nodes: [{ id: "q", kind: "action", action: "core.sql.query", input: { sql: "select name, sum(n) n from usage_days where kind = ? group by name", params: ["page"] } }], output: "{{ steps.q.rows }}" });
  const refused = await e.runFlow(read({}), {}, { dry: true });
  assert.equal(refused.status, "failed");
  assert.match(String(refused.error), /may not read the table “usage_days”/);
  const granted = await e.runFlow(read({ sql: ["usage_days"] }), {}, { dry: true });
  assert.deepEqual(granted.output, [{ name: "/todos", n: 2 }]);
});

test("old flow runs go: a flow's last 20 stay, a finished run 3 days, a failed one 14, one that waits always", async () => {
  const { s } = await world();
  const { getSqlite } = await import("@/db");
  const now = new Date(2026, 11, 2, 12);
  const daysAgo = (d: number) => new Date(now.getTime() - d * 864e5).toISOString();
  const busy = s.createFlow({ name: name("busy"), nodes: [] });
  const quiet = s.createFlow({ name: name("quiet"), nodes: [] });
  const add = (flow: { pageId: number; name: string }, status: string, days: number) =>
    Number(getSqlite().prepare("insert into ws_flow_runs (page_id, name, trigger, status, input, def, dry, started_at, ended_at) values (?, ?, '{}', ?, '{}', '{}', 0, ?, ?)").run(flow.pageId, flow.name, status, daysAgo(days), status === "waiting" ? null : daysAgo(days)).lastInsertRowid);
  // (oldest first: ids rise with time)
  const oldWaiting = add(busy, "waiting", 60);
  const oldFailed = add(busy, "failed", 20);
  const failed = add(busy, "failed", 10);
  const oldDone = add(busy, "done", 5);
  const done = add(busy, "done", 2);
  const recent = Array.from({ length: 20 }, () => add(busy, "done", 0));
  // (a flow that rarely runs keeps its few, however old)
  const rare = [add(quiet, "done", 300), add(quiet, "failed", 200)];
  assert.equal(s.pruneFlowRuns(now), 2);
  const left = new Set((getSqlite().prepare("select id from ws_flow_runs where page_id in (?, ?)").all(busy.pageId, quiet.pageId) as { id: number }[]).map((r) => r.id));
  assert.deepEqual([oldFailed, oldDone].map((id) => left.has(id)), [false, false]);
  assert.ok([oldWaiting, failed, done, ...recent, ...rare].every((id) => left.has(id)));
});

test("the trail's steps: Undo is noted as that you took something back — not what", async () => {
  const { usage } = await world();
  usage.setRecording(true);
  usage.clearUsage();
  const w = await import("@/plugins/workspace/store");
  const { undoable } = await import("@/plugins/workspace/undo");
  const page = { id: w.createPage({ title: "Secret plans" }) };
  const { undoId } = await undoable("Rename to Secret plans 2", () => w.updatePage(page.id, { title: "Secret plans 2" }));
  const { undoAction } = await import("@/plugins/workspace/actions/rows");
  const r = (await undoAction(undoId!)) as { error?: string };
  assert.ok(!r?.error, r?.error);
  const undo = usage.recentUses(5).find((u) => u.kind === "undo");
  assert.deepEqual([undo?.name, undo?.via, undo?.ref], ["undo", "click", ""]);
  assert.ok(!JSON.stringify(usage.recentUses(50)).includes("Secret"), "what was undone is never noted");
});
