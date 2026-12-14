import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { before } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

/**
 * Tickets ticked on a Jira board made one collective ticket with a sub-task each — from the kit: a plugin's row action (a button over the
 * ticked rows opening a block of its package, given the rows), db.query by ids, the kernel's jira.create (a sub-task by `parent`), and the
 * Jira merge plugin (zeff-plugins/plugins/jira-merge): its proposal (a lambda that only reads), its dialog (a block), its flow. Nothing
 * reaches Jira here.
 */
const dataDir = setupTempData();
before(async () => void (await import("@/plugins/contributions")));
delete process.env.JIRA_URL;
const skip = skipWithoutRepo("jira-merge");

test("a row action is a block of the plugin's packages — and needs one", async () => {
  const { parseManifest } = await import("@/lib/ext/manifest");
  const base = { id: "rows-demo", name: "Rows demo", version: "1.0.0", apiVersion: 1 };
  const act = { id: "go", label: "Go", block: "rows-demo.go", source: "jira", min: 2 };
  const ok = parseManifest(JSON.stringify({ ...base, contributes: { workspacePackages: ["p.package.json"], rowActions: [act] } }));
  assert.ok(ok.ok, ok.ok ? "" : ok.error);
  assert.deepEqual(ok.ok && [ok.manifest.contributes.rowActions[0].min, ok.manifest.contributes.rowActions[0].max], [2, undefined]);
  const bad = parseManifest(JSON.stringify({ ...base, contributes: { rowActions: [act] } }));
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.error, /rowActions are blocks of its packages/);
});

test("db.query by ids: those rows only, in the order asked", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const w = await import("@/plugins/workspace/store");
  const m = await import("@/plugins/workspace/model");
  w.tree();
  const db = w.createPage({ kind: "database", title: "Q", schema: { titleName: "Name", properties: [{ id: "k", name: "Key", type: "text" }], views: [m.newView("Table")] } });
  const [a, b] = [w.addRow(db, { title: "A", cells: { k: "X-1" } }), w.addRow(db, { title: "B", cells: { k: "X-2" } })];
  w.addRow(db, { title: "C", cells: { k: "X-3" } });
  const q = (await import("@/plugins/workspace/flows/actions")).flowAction("db.query")!;
  const ctx = {} as Parameters<typeof q.run>[1];
  const got = (await q.run({ database: db, ids: `${b}, ${a}, 99999` }, ctx)) as { rows: { title: string; Key: string }[] };
  assert.deepEqual(got.rows.map((r) => [r.title, r.Key]), [["B", "X-2"], ["A", "X-1"]]);
  assert.equal(((await q.run({ database: db, ids: [a] }, ctx)) as { rows: unknown[] }).rows.length, 1);
  assert.equal(((await q.run({ database: db }, ctx)) as { rows: unknown[] }).rows.length, 3, "no ids: all of them");
});

test("jira.create: a sub-task by parent (its key read from its project's), checked before Jira is asked", async () => {
  (await import("@/plugins/state")).setInstalled("jira", true);
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  const a = flowAction("jira.create")!;
  assert.equal(a.view, undefined, "flows only — a view's button runs a flow that was given “send”");
  const ctx = { dryRun: true, may: () => undefined, log: () => undefined } as unknown as Parameters<typeof a.run>[1];
  const dry = (await a.run({ ticket: "other-3", parent: "PROJ-40", summary: "  Teil  eins ", issueType: "" }, ctx)) as { would: Record<string, unknown> };
  assert.deepEqual(dry.would, { type: "jira-create", ticket: "OTHER-3", summary: "Teil eins", body: "", issueType: "Task", parent: "PROJ-40" });
  await assert.rejects(Promise.resolve(a.run({ ticket: "not a key!", summary: "x" }, ctx)), /neither a Jira ticket/);
  await assert.rejects(Promise.resolve(a.run({ ticket: "PROJ", summary: " " }, ctx)), /no title/);
  await assert.rejects(Promise.resolve(a.run({ ticket: "PROJ", summary: "x", parent: "nope" }, ctx)), /not a Jira ticket key/);
  const { createdTickets } = await import("@/plugins/jira/run");
  assert.deepEqual(createdTickets([{ type: "jira-create", ticket: "OTHER-3", parent: "PROJ-40" } as never], ["Ticket PROJ-41 created (a sub-task of PROJ-40) (linked to OTHER-3)"]), ["PROJ-41"], "the sub-task's key, not the ticket it is linked to");
});

test("the proposal: the tickets ticked, the project most are in, the words their titles begin with — yours where you wrote some", { skip }, async () => {
  const lambda = (await import(pathToFileURL(path.join(repoPlugin("jira-merge"), "lambdas", "jira-merge.proposal", "index.mjs")).href)) as { handler: (e: unknown, c: unknown) => Promise<Record<string, unknown>> };
  const rows = [
    { id: 1, title: "Migration: Zielseiten-IDs prüfen", Key: "PROJ-1", Status: "Offen", Jira: "https://jira.example/browse/PROJ-1" },
    { id: 2, title: "Migration: gelöschte Seiten überspringen", Key: "proj-2", Status: "Offen" },
    { id: 3, title: "Migration: Logs", Key: "OPS-9", Status: "" },
    { id: 4, title: "a row without a key", Key: "" },
  ];
  const asked: unknown[] = [];
  const context = { language: "de", zeff: { call: async (name: string, input: unknown) => (asked.push([name, input]), { rows }) } };
  const p = await lambda.handler({ db: "7", rows: "1,2,3,4" }, context);
  assert.deepEqual(asked, [["db.query", { database: 7, ids: [1, 2, 3, 4], limit: 500 }]]);
  assert.equal(p.ok, true);
  assert.deepEqual((p.tickets as { key: string }[]).map((x) => x.key), ["PROJ-1", "PROJ-2", "OPS-9"]);
  assert.deepEqual([p.project, p.like, p.skipped, p.count, p.type], ["PROJ", "PROJ-1", 1, 3, "Task"]);
  assert.equal(p.title, "Migration — 3 Tickets in einem Durchgang");
  assert.match(String(p.body), /^Zusammengefasst aus diesen Tickets[^\n]*\n\n- PROJ-1: Migration: Zielseiten-IDs prüfen\n- PROJ-2: /);
  assert.equal((p.tickets as { body: string }[])[0].body, "Aus PROJ-1: Migration: Zielseiten-IDs prüfen\nhttps://jira.example/browse/PROJ-1");
  const own = await lambda.handler({ db: 7, rows: "1,2,3", title: "Alles migrieren", body: "Ein Durchgang.", project: "ops", type: "Story" }, context);
  assert.deepEqual([own.title, own.project, own.like, own.type], ["Alles migrieren", "OPS", "OPS-9", "Story"]);
  assert.match(String(own.body), /^Ein Durchgang\.\n\nZusammengefasst aus/, "the list under your words");
  assert.match(String((await lambda.handler({ db: 7, rows: "1" }, context)).error), /mindestens zwei/);
  const none = { language: "en", zeff: { call: async () => ({ rows: [rows[3], rows[3]] }) } };
  assert.match(String((await lambda.handler({ db: 7, rows: "4,5" }, none)).error), /None of the rows ticked/);
});

test("Jira merge: its button on a Jira board's rows only, its dialog drawn without an error, its flow given “send”", { skip }, async () => {
  const dir = path.join(dataDir, "ext-plugins");
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("jira-merge"), path.join(dir, "jira-merge"), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "jira", "jira-lage"] as const) setInstalled(id, true);
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("jira-merge", true);
  const life = await import("@/plugins/workspace/package-life");
  const pkg = await life.offeredPackage("jira-merge");
  assert.ok(pkg, "the plugin brings its package");
  await life.installTracked(pkg, null, { allow: true });
  const flow = (await import("@/plugins/workspace/flows/store")).flowByName("jira-merge.merge");
  assert.equal(flow?.permissions?.send, true, "allowed to change Jira");

  const w = await import("@/plugins/workspace/store");
  // No app of its own beside yours: the flow behind the dialog sits under System (place "system"), the feature is the board's button.
  const { systemHome } = await import("@/plugins/workspace/package-home");
  assert.equal(w.getPage(life.getInstalled("jira-merge")!.rootId)?.parentId, systemHome(), "the package's page is under System");
  const m = await import("@/plugins/workspace/model");
  const board = w.createPage({ kind: "database", title: "Support", schema: { titleName: "Summary", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [m.newView("Table")] } });
  const other = w.createPage({ kind: "database", title: "Notes", schema: { titleName: "Name", properties: [], views: [m.newView("Table")] } });
  (await import("@/plugins/workspace/collections")).setDatabaseSource(board, "jira");
  const { rowActionsOf } = await import("@/os/row-actions");
  assert.deepEqual((await rowActionsOf(board)).map((a) => [a.plugin, a.id, a.block, a.min, a.max]), [["jira-merge", "merge", "jira-merge.merge", 2, 50]]);
  assert.deepEqual(await rowActionsOf(other), [], "not on a database Jira doesn't keep");

  // The dialog: in the package as blocks/merge.html says (build.mjs was run), drawn without an error — loading, proposed, made.
  const raw = JSON.parse(fs.readFileSync(path.join(repoPlugin("jira-merge"), "jira-merge.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const def = raw.blocks.find((b) => b.def.name === "jira-merge.merge")!.def;
  assert.equal(def.template, fs.readFileSync(path.join(repoPlugin("jira-merge"), "blocks", "merge.html"), "utf8").replace(/\r\n/g, "\n").trimEnd() + "\n", "run build.mjs");
  const { renderView } = await import("@/plugins/workspace/view-template");
  const tickets = [{ key: "PROJ-1", title: "A", status: "Offen" }, { key: "PROJ-2", title: "B", status: "" }];
  for (const data of [{}, { p: { ok: false, error: "no" } }, { p: { ok: true, tickets, count: 2, skipped: 1, title: "T", body: "B", project: "PROJ" } }, { p: { ok: true, tickets, count: 2 }, made: { key: "PROJ-9", title: "T", subtasks: [{ key: "PROJ-10", error: "" }, { key: "", error: "refused" }] } }]) {
    const r = renderView(def.template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks: [{ params: [], description: "", ...def }] as never });
    assert.deepEqual(r.errors.filter((e) => !/props\./.test(e.message)), [], JSON.stringify(data).slice(0, 60));
  }
  const { viewMay } = await import("@/os/rights");
  for (const x of def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(x[1], "view"), `a view can't read ${x[1]} by itself`);
  for (const x of def.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(x[1], "click"), `a button can't do ${x[1]}`);
  assert.match(def.template, /run="jira-merge\.merge"/, "Jira is changed only by its flow, on the button's click");

  // The flow, with Jira's create stood in for: the collective ticket first (in the project, like one of its tickets), then a sub-task per
  // ticket under it — one Jira refuses is said, the others are made.
  const [r1, r2] = [w.addRow(board, { title: "Migration: IDs", cells: { ticketkey: "PROJ-1" } }), w.addRow(board, { title: "Migration: Logs", cells: { ticketkey: "OPS-2" } })];
  const create = (await import("@/plugins/workspace/flows/actions")).flowAction("jira.create")!;
  const real = create.run;
  const asked: Record<string, unknown>[] = [];
  create.run = async (i) => {
    asked.push(i);
    if (i.ticket === "OPS-2") throw new Error("Jira refused it");
    return { key: i.parent ? "PROJ-11" : "PROJ-10", url: "", done: "" };
  };
  try {
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const r = await runFlow("jira-merge.merge", { db: String(board), rows: `${r1},${r2}`, project: "", type: "", title: "", body: "Ein Durchgang." });
    assert.equal(r.status, "done", JSON.stringify(r).slice(0, 400));
    assert.deepEqual(r.output, { key: "PROJ-10", url: "", title: "Migration — 2 tickets in one pass", subtasks: [{ key: "PROJ-11", error: "" }, { key: "", error: "Jira refused it" }] });
    assert.deepEqual(asked.map((i) => [i.ticket, i.parent ?? "", i.like ?? "", i.summary]), [["PROJ", "", "PROJ-1", "Migration — 2 tickets in one pass"], ["PROJ-1", "PROJ-10", "", "Migration: IDs"], ["OPS-2", "PROJ-10", "", "Migration: Logs"]]);
    assert.match(String(asked[0].body), /^Ein Durchgang\.\n\nCollected from these tickets/);
    assert.equal(asked[0].issueType, "Task");
  } finally {
    create.run = real;
  }
});
