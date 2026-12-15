import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

test("a merge request given to someone: its Teams message is a row suggestion, not a new todo", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  setInstalled("teams", true);
  const w = await import("@/plugins/workspace/store");
  const dbId = w.createPage({
    kind: "database",
    title: "Jobs",
    schema: {
      titleName: "Name",
      properties: [{ id: "rowactions", name: "Suggested actions", type: "text" }],
      views: [{ id: "table", name: "Table", type: "table", filter: { op: "and", rules: [] }, sorts: [], hidden: [] }],
    },
  });
  const rowId = w.addRow(dbId, { title: "SHOP-567" });
  w.setCell(rowId, "rowactions", JSON.stringify({ ops: [{ type: "jira-comment", ticket: "SHOP-567", body: "Existing action" }], titles: ["Existing action"], why: "Existing suggestion." }));
  const now = new Date().toISOString();
  const { getDb, schema } = await import("@/db").then(async (m) => ({ getDb: m.getDb, schema: await import("@/db/schema") }));
  getDb().insert(schema.gitlabItems).values({ key: "mr:grp/proj!289", kind: "mr", project: "grp/proj", projectUrl: "https://git.example/grp/proj", ref: "!289", title: "SHOP-567 Fluid tabs", body: "", state: "opened", createdAt: now, updatedAt: now, url: "https://git.example/grp/proj/-/merge_requests/289", branch: "feature/SHOP-567-x", syncedAt: now } as never).run();
  const { noteMrAssigned } = await import("@/plugins/workspace/mr-assigned");
  const { listTodos } = await import("@/lib/todos/store");
  await noteMrAssigned(rowId, "grp/proj", 289, { name: "Jana Beispiel" }, "https://git.example/grp/proj/-/merge_requests/289");
  const value = JSON.parse(String(w.getPage(rowId)?.props.rowactions)) as { ops: { type: string; to: string; body: string }[]; titles: string[]; why: string };
  assert.equal(value.ops.length, 2);
  assert.equal(value.ops[0].type, "jira-comment", "keeps the row's existing action");
  const op = value.ops[1];
  assert.equal(op.type, "teams-message");
  assert.equal(op.to, "Jana Beispiel");
  assert.match(op.body, /Hi Jana.*!289.*noch einmal angeschaut/);
  assert.equal(value.titles[1], "Teams message to Jana Beispiel");
  await noteMrAssigned(rowId, "grp/proj", 289, { name: "Jana Beispiel" }, "https://git.example/grp/proj/-/merge_requests/289");
  const repeated = JSON.parse(String(w.getPage(rowId)?.props.rowactions)) as typeof value & { sources: string[] };
  assert.equal(repeated.ops.length, 2, "the same merge request updates its suggestion");
  assert.deepEqual(repeated.sources, ["", "mr-assigned:grp/proj!289"]);
  assert.equal(listTodos({ status: "all" }).length, 0, "assignment doesn't create a todo");
});

test("on a board without a Suggested actions column yet: the column is made (hidden) and the Teams draft lands in it", async () => {
  const w = await import("@/plugins/workspace/store");
  const dbId = w.createPage({
    kind: "database",
    title: "Agents",
    schema: { titleName: "Name", properties: [], views: [{ id: "table", name: "Table", type: "table", filter: { op: "and", rules: [] }, sorts: [], hidden: [] }] },
  });
  const rowId = w.addRow(dbId, { title: "SHOP-570" });
  const { noteMrAssigned } = await import("@/plugins/workspace/mr-assigned");
  await noteMrAssigned(rowId, "grp/proj", 301, { name: "Jana Beispiel" }, "https://git.example/grp/proj/-/merge_requests/301");
  const schema = w.getDatabase(dbId)!.schema;
  assert.ok(schema.properties.some((p) => p.id === "rowactions" && p.type === "text"), "the column is there");
  assert.ok(schema.views.every((v) => v.hidden.includes("rowactions")), "hidden in every view");
  const value = JSON.parse(String(w.getPage(rowId)?.props.rowactions)) as { ops: { type: string; to: string }[] };
  assert.deepEqual(value.ops.map((o) => [o.type, o.to]), [["teams-message", "Jana Beispiel"]]);
  // The job's card gets it, to show under the merge request.
  const { jobPanels } = await import("@/plugins/workspace/jobs");
  const panels = await jobPanels([{ id: rowId, cells: w.getPage(rowId)!.props }]);
  assert.match(String(panels[rowId]?.suggested), /Jana Beispiel/);
});

test("a suggestion used goes from the row — the others stay; the last one gone empties it", async () => {
  const w = await import("@/plugins/workspace/store");
  const { dropRowSuggestion } = await import("@/plugins/workspace/row-actions");
  const dbId = w.createPage({ kind: "database", title: "Jobs", schema: { titleName: "Name", properties: [{ id: "rowactions", name: "Suggested actions", type: "text" }], views: [{ id: "table", name: "Table", type: "table", filter: { op: "and", rules: [] }, sorts: [], hidden: [] }] } });
  const rowId = w.addRow(dbId, { title: "SHOP-571" });
  const teams = { type: "teams-message", to: "Jana Beispiel", body: "Hi Jana" };
  const comment = { type: "jira-comment", ticket: "SHOP-571", body: "Done" };
  w.setCell(rowId, "rowactions", JSON.stringify({ ops: [comment, teams], titles: ["Comment", "Teams message to Jana Beispiel"], sources: ["", "mr-assigned:grp/proj!301"], why: "Two." }));
  // (as the button hands it back: the op as kept, whatever order its keys came in from the client)
  assert.equal(dropRowSuggestion(rowId, JSON.parse(JSON.stringify(teams))), true);
  const left = JSON.parse(String(w.getPage(rowId)?.props.rowactions)) as { ops: unknown[]; titles: string[]; sources: string[]; why: string };
  assert.deepEqual(left, { ops: [comment], titles: ["Comment"], sources: [""], why: "Two." });
  assert.equal(dropRowSuggestion(rowId, teams), false, "not one any more");
  assert.equal(dropRowSuggestion(rowId, comment), true);
  assert.equal(w.getPage(rowId)?.props.rowactions ?? null, null, "none left: emptied");

  // Thrown away from its draft box: gone the same way; one gone already says so.
  w.setCell(rowId, "rowactions", JSON.stringify({ ops: [teams], titles: ["Teams message to Jana Beispiel"], sources: ["mr-assigned:grp/proj!301"] }));
  const { dismissRowSuggestionAction } = await import("@/plugins/workspace/actions/rows");
  assert.deepEqual(await dismissRowSuggestionAction(rowId, teams), { ok: true });
  assert.equal(w.getPage(rowId)?.props.rowactions ?? null, null);
  const again = await dismissRowSuggestionAction(rowId, teams);
  assert.equal(again.ok, false);
});
