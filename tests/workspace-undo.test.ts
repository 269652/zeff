import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

test("undo: an action that changed, made and removed pages is undone as a whole; it is kept once, and not twice undone", async () => {
  (await import("@/plugins/state")).setInstalled("workspace", true);
  const store = await import("@/plugins/workspace/store");
  const { undoable, undo, undoEntries, undoPreview } = await import("@/plugins/workspace/undo");
  const { applyOps } = await import("@/plugins/workspace/schema-ops");
  const db = store.createPage({ kind: "database", title: "Tasks" });
  const { schema } = applyOps(store.getDatabase(db)!.schema, [{ op: "add_property", name: "Note", type: "text" }], { related: () => null });
  const saved = store.saveSchema(db, schema);
  const note = saved.properties.find((p) => p.name === "Note")!;
  const a = store.addRow(db, { title: "A", cells: { [note.id]: "keep me" } });
  const b = store.addRow(db, { title: "B" });
  const outside = store.createPage({ title: "Untouched" });
  const cell = (id: number) => store.rowsOf(db)!.rows.find((r) => r.id === id)?.cells[note.id];

  let madeId = 0;
  const { value, undoId } = await undoable("Test action", async () => {
    store.setCell(a, note.id, "changed");
    store.setCell(a, note.id, "changed twice"); // (the state before the action counts, once)
    store.updatePage(b, { title: "B renamed" });
    store.archivePage(b);
    madeId = store.addRow(db, { title: "New" });
    return 42;
  });
  assert.equal(value, 42);
  assert.ok(undoId);
  assert.equal(cell(a), "changed twice");
  assert.equal(store.getPage(b)!.archivedAt !== null, true);
  const entry = undoEntries().find((e) => e.id === undoId)!;
  assert.deepEqual([entry.label, entry.pages, entry.undoable, entry.undone], ["Test action", 3, true, false]);
  assert.equal(undoPreview(undoId!).newerEdits >= 0, true);

  const r = await undo(undoId!);
  assert.deepEqual(r, { restored: 2, trashed: 1 });
  assert.equal(cell(a), "keep me");
  assert.equal(store.getPage(b)!.title, "B");
  assert.equal(store.getPage(b)!.archivedAt, null, "the removed row is back");
  assert.notEqual(store.getPage(madeId)!.archivedAt, null, "what it made is in the trash");
  assert.equal(store.getPage(outside)!.title, "Untouched");
  await assert.rejects(() => undo(undoId!), /undone already/);
  assert.equal(undoEntries().find((e) => e.id === undoId)!.undone, true);

  const none = await undoable("Nothing", () => store.getPage(a));
  assert.equal(none.undoId, null, "an action that changed nothing leaves no entry");
  const outer = await undoable("Outer", async () => (await undoable("Inner", () => store.setCell(a, note.id, "x"))).undoId);
  assert.equal(outer.value, null, "a nested action belongs to the outer one");
  assert.ok(outer.undoId);
});

test("undo: a change on trial is held past the last 40 until undone or let go; what steers it joins its entry and goes back with it", async () => {
  (await import("@/plugins/state")).setInstalled("workspace", true);
  const store = await import("@/plugins/workspace/store");
  const { undoable, undo, undoEntries, releaseUndo } = await import("@/plugins/workspace/undo");
  const page = store.createPage({ title: "Before" });
  const entry = (id: number | null) => undoEntries(500).find((e) => e.id === id);

  const trial = await undoable("Trial", () => store.updatePage(page, { title: "Tried" }), "ai", { hold: true });
  assert.equal(entry(trial.undoId)!.held, true);
  // Steered: its changes join the trial's entry — the same number, both pages in it.
  let made = 0;
  const steer = await undoable("Steer", () => (made = store.createPage({ title: "Steered in" })), "ai", { into: trial.undoId!, hold: true });
  assert.equal(steer.undoId, trial.undoId);
  assert.equal(entry(trial.undoId)!.pages, 2);
  // Many actions later the held one is still there; one that wasn't held is gone.
  const plain = await undoable("Plain", () => store.updatePage(page, { icon: "📄" }));
  for (let i = 0; i < 45; i++) await undoable(`Filler ${i}`, () => store.createPage({ title: `F${i}` }));
  assert.ok(entry(trial.undoId), "held");
  assert.equal(entry(plain.undoId), undefined, "not held: one of the last 40 no more");
  // Rolled back as one: the title as before, what steering made in the trash; no longer held.
  await undo(trial.undoId!);
  assert.equal(store.getPage(page)!.title, "Before");
  assert.notEqual(store.getPage(made)!.archivedAt, null);
  assert.equal(entry(trial.undoId)!.held, false);
  // An undone entry takes nothing more: what comes 'into' it is an entry of its own.
  const late = await undoable("Late", () => store.updatePage(page, { title: "Later" }), "ai", { into: trial.undoId! });
  assert.notEqual(late.undoId, trial.undoId);
  // Kept: let go — once.
  const kept = await undoable("Kept", () => store.updatePage(page, { title: "Kept" }), "ai", { hold: true });
  assert.equal(releaseUndo(kept.undoId!), true);
  assert.equal(releaseUndo(kept.undoId!), false);
  assert.equal(entry(kept.undoId)!.held, false);
});

test("undo: bulk actions and the AI's tool calls come with an entry; a routine run is one entry; the history lists them", async () => {
  (await import("@/plugins/state")).setInstalled("workspace", true);
  const store = await import("@/plugins/workspace/store");
  const { bulkSetAction, moveRowsAction, undoAction, undoEntriesAction } = await import("@/plugins/workspace/actions");
  const { asAgent } = await import("@/plugins/workspace/agent-scope");
  const { applyOps } = await import("@/plugins/workspace/schema-ops");
  const db = store.createPage({ kind: "database", title: "Bulk" });
  const { schema } = applyOps(store.getDatabase(db)!.schema, [{ op: "add_property", name: "Tag", type: "text" }], { related: () => null });
  const tag = store.saveSchema(db, schema).properties.find((p) => p.name === "Tag")!;
  const rows = [store.addRow(db, { title: "1" }), store.addRow(db, { title: "2" })];
  const tagOf = (id: number) => store.rowsOf(db)!.rows.find((r) => r.id === id)?.cells[tag.id];

  const set = await bulkSetAction(rows, tag.id, "x");
  assert.ok(set.ok && set.undoId);
  assert.deepEqual(rows.map(tagOf), ["x", "x"]);
  assert.ok((await undoAction(set.undoId!)).ok);
  assert.deepEqual(rows.map(tagOf), [undefined, undefined]);

  const other = store.createPage({ kind: "database", title: "Other" });
  const moved = await moveRowsAction([rows[0]], other);
  assert.ok(moved.ok && moved.undoId);
  assert.equal(store.rowsOf(db)!.rows.some((r) => r.id === rows[0]) && store.getPage(rows[0])!.archivedAt === null, false, "the row left");
  assert.ok((await undoAction(moved.undoId!)).ok);
  assert.equal(store.getPage(rows[0])!.archivedAt, null, "back in the first database");

  // The AI's tool call (as the MCP server runs it) is an entry of its own.
  await asAgent(async () => store.setCell(rows[1], tag.id, "by the AI"), "AI: test_tool")();
  const list = await undoEntriesAction();
  assert.ok(list.ok);
  const mine = list.entries.find((e) => e.label === "AI: test_tool")!;
  assert.deepEqual([mine.actor, mine.pages, mine.undoable], ["ai", 1, true]);
  assert.ok((await undoAction(mine.id)).ok);
  assert.equal(tagOf(rows[1]), undefined);
});
