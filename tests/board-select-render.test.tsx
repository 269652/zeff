import assert from "node:assert/strict";
import test from "node:test";
import Module from "node:module";
import { renderToString } from "react-dom/server";
import { setupTempData } from "./helpers";

/**
 * A board's cards can be ticked as a table's rows (the bar over them — set a field, move, a plugin's row actions such as Jira's merge — is
 * the same): each card its tick box, a ticked card marked, and none without a selection. Server-rendered: the first paint, no clicks.
 */
setupTempData();
(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => undefined;

const schema = {
  titleName: "Summary",
  properties: [{ id: "st", name: "Status", type: "status", options: [{ id: "o1", name: "To do", color: "gray" }, { id: "o2", name: "Done", color: "green", group: "done" }] }],
  views: [],
};
const view = { id: "v1", name: "Board", type: "board", groupBy: "st", sorts: [], hidden: [], filter: { op: "and", rules: [] } };
const rows = [
  { id: 11, title: "First ticket", cells: { st: "o1" } },
  { id: 12, title: "Second ticket", cells: { st: "o2" } },
];
const draw = async (picked: number[] | null) => {
  const { BoardView } = await import("@/plugins/workspace/ui/database/board-view");
  const sel = picked && { has: (id: number) => picked.includes(id), any: picked.length > 0, toggle: () => undefined, all: () => undefined };
  const ctx = { data: { id: 1, schema, locked: true, extras: { source: "jira", keys: {}, tickets: {}, subtasks: {} } }, set: () => undefined, addOption: () => "", editable: false };
  return renderToString(
    <BoardView view={view as never} rows={rows as never} visible={schema.properties as never} schema={schema as never} ctx={ctx as never} api={{} as never} labels={{} as never} openRow={() => undefined} newRow={async () => undefined} {...(sel ? { sel } : {})} />,
  );
};

test("a board with a selection: a tick box on every card, also on a locked (Jira) board", async () => {
  const html = await draw([]);
  assert.match(html, /aria-label="Select First ticket"/);
  assert.match(html, /aria-label="Select Second ticket"/);
});

test("a ticked card is checked and marked; the others not", async () => {
  const html = await draw([12]);
  const box = (name: string) => html.match(new RegExp(`<input[^>]*aria-label="Select ${name}"[^>]*>`))?.[0] ?? "";
  assert.match(box("Second ticket"), /checked=""/);
  assert.doesNotMatch(box("First ticket"), /checked=""/);
  assert.equal((html.match(/ring-indigo-500/g) ?? []).length, 1);
});

test("no selection given: no tick boxes", async () => {
  const html = await draw(null);
  assert.doesNotMatch(html, /aria-label="Select /);
});
