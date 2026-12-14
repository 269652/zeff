import assert from "node:assert/strict";
import test, { before } from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * A board elsewhere (a GitHub project's, Trello's, Jira's) mirrored as a Workspace board — the kernel's db.mirror, nothing of any one
 * service: one database per board, its board view grouped by its column field, the columns in the order they have there (on every
 * sync), and a card dropped into another column runs the plugin's move flow — only one allowed to keep that mirror.
 */
before(async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
});

const NAME = "t-ext.boards";
const SETUP = {
  title: "Board",
  titleName: "Card",
  properties: [
    { id: "status", name: "Status", type: "select" },
    { id: "url", name: "Link", type: "url" },
    { id: "key", name: "Key", type: "text" },
  ],
  views: [{ name: "Board", type: "board", groupBy: "status" }],
  locked: true,
  move: { flow: "t.move-card", prop: "status" },
};
const card = (key: string, title: string, status: string) => ({ key, title, cells: { status, url: `https://example.org/${key}` }, markdown: "" });

const mirror = async (part: string, records: unknown[], columns: string[]) => {
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  return flowAction("db.mirror")!.run({ name: NAME, part, setup: SETUP, key: "key", records, columns: { status: columns } }, { perms: { store: [NAME] } } as never) as Promise<{ database: number; created: number; updated: number; archived: number }>;
};
const options = async (db: number) => {
  const { getDatabase } = await import("@/plugins/workspace/store");
  return getDatabase(db)!.schema.properties.find((p) => p.id === "status")!.options!.map((o) => o.name);
};

test("each board its own database, a board view by its columns, the columns in their order there — kept so on every sync", async () => {
  const a = await mirror("board-1", [card("c1", "First", "Doing"), card("c2", "Second", "Todo")], ["Todo", "Doing", "Done"]);
  const b = await mirror("board-2", [card("x1", "Other", "Backlog")], ["Backlog"]);
  assert.notEqual(a.database, b.database, "a database per part");
  assert.equal(a.created, 2);
  const { getDatabase } = await import("@/plugins/workspace/store");
  const view = getDatabase(a.database)!.schema.views[0];
  assert.equal(view.type, "board");
  assert.equal(view.groupBy, "status", "grouped by its column field");
  assert.deepEqual(await options(a.database), ["Todo", "Doing", "Done"], "the columns in their order there, an empty one too");

  // A column added in between, one taken away there (no card in it), the order changed — and the same part writes the same database.
  const again = await mirror("board-1", [card("c1", "First", "Review"), card("c2", "Second", "Todo")], ["Todo", "Review", "Doing"]);
  assert.equal(again.database, a.database);
  assert.deepEqual(await options(a.database), ["Todo", "Review", "Doing"], "Done no longer there and empty: gone; Review in its place");
  const { mirrorMeta } = await import("@/plugins/workspace/flows/mirror-actions");
  assert.deepEqual(await mirrorMeta(a.database), { name: NAME, part: "board-1", key: "key", move: { flow: "t.move-card", prop: "status" } });

  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  await assert.rejects(() => Promise.resolve(flowAction("db.mirror")!.run({ name: NAME, part: "board-3", setup: SETUP, key: "key", records: [] }, { perms: { store: ["t-ext.other"] } } as never)), /may not keep the mirror/);
});

test("a card dropped into another column runs the plugin's move flow with its key and columns — only a flow allowed to keep that board", async () => {
  const { database } = await mirror("board-1", [card("c1", "First", "Review"), card("c2", "Second", "Todo")], ["Todo", "Review", "Doing"]);
  const ws = await import("@/plugins/workspace/store");
  const row = ws.rawRows(database).find((r) => r.cells.key === "c2")!;
  const doing = ws.getDatabase(database)!.schema.properties.find((p) => p.id === "status")!.options!.find((o) => o.name === "Doing")!.id;
  const flows = await import("@/plugins/workspace/flows/store");
  const { moveMirroredCardAction } = await import("@/plugins/workspace/actions/flows");

  // Not there yet: refused, nothing run.
  const missing = await moveMirroredCardAction(row.id, doing);
  assert.equal(missing.ok, false);

  // A flow of the same name that may not keep the board: refused.
  flows.createFlow({ name: "t.move-card", nodes: [{ id: "s", kind: "set", vars: { message: "moved {{ input.key }} from {{ input.from }} to {{ input.column }} on {{ input.part }}" } }], output: { message: "{{ vars.message }}" }, permissions: { store: ["t-ext.other"] } } as never);
  const foreign = await moveMirroredCardAction(row.id, doing);
  assert.equal(foreign.ok, false);
  assert.match(foreign.ok ? "" : foreign.error, /may not keep this board/);

  const f = flows.flowByName("t.move-card")!;
  flows.saveFlow(f.pageId, { ...f, permissions: { store: [NAME] } });
  const moved = await moveMirroredCardAction(row.id, doing);
  assert.equal(moved.ok, true, moved.ok ? "" : moved.error);
  assert.equal(moved.ok && moved.message, "moved c2 from Todo to Doing on board-1");

  const wrong = await moveMirroredCardAction(row.id, "no-such-column");
  assert.equal(wrong.ok, false, "a column that isn't the board's");
});
