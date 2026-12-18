import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * New requests on an agent job's ticket: an open comment that came after the job, not yours, read once — one that asks for more becomes a
 * todo on the ticket whose buttons send the job back into implementation (and a ticket past implementation back into progress); the
 * comment is done with it. Any tracker: the comments are contributed.
 */
setupTempData();

test("Jochen's design comment after the job: offered as new requests — once; your own comment, a done one and an older one are not read", async () => {
  const j = await import("@/plugins/workspace/jobs");
  const triage = await import("@/plugins/workspace/comment-triage");
  const { ticketTextsPoint } = await import("@/plugins/work/mcp-point");
  const { getSqlite } = await import("@/db");
  const dbId = j.createJobsDatabase(null, "Neue-Anforderungen");
  const id = j.addJob(dbId, { title: "Tabs", instruction: "Baue die Tabs." });
  const since = "2026-12-01T00:00:00Z";
  ticketTextsPoint.contribute("core:test-tracker", (key) =>
    key === "BMG-567"
      ? [
          { what: "Beschreibung", text: "Tabs für Akkordeons." },
          { what: "Kommentar", by: "Jochen Zeitler", at: "2026-12-04T10:37:39Z", text: "Design in Figma: [https://www.figma.com/design/MaS00/BMG?node-id=4918-51697]", ref: "jira-comment:2505049", resolved: false },
          { what: "Kommentar", by: "Moritz Roessler", at: "2026-12-04T10:42:19Z", text: "Umgesetzt.", ref: "jira-comment:2505053", resolved: false },
          { what: "Kommentar", by: "Jochen Zeitler", at: "2026-12-03T09:00:00Z", text: "Erledigt.", ref: "jira-comment:1", resolved: true },
          { what: "Kommentar", by: "Jochen Zeitler", at: "2026-11-20T09:00:00Z", text: "Alt.", ref: "jira-comment:2", resolved: false },
        ]
      : [],
  );
  // The ticket is in Jira past implementation: back into progress with it.
  getSqlite().prepare("insert or replace into jira_tickets (key, summary, status) values ('BMG-567', 'Tabs', 'Testing')").run();
  const asked: string[] = [];
  const judge: import("@/plugins/workspace/comment-triage").Judge = async (v) => {
    asked.push(v.comment);
    return { changes: true, summary: "Tabs nach dem Figma-Design umsetzen", instruction: "Setz die Tabs nach dem Figma-Design um: https://www.figma.com/design/MaS00/BMG?node-id=4918-51697" };
  };
  const job = { rowId: id, ticket: "BMG-567", since, title: "Tabs" };
  assert.equal(await triage.triageJob(job, { judge, me: ["moritz roessler"] }), 1);
  assert.deepEqual(asked, ["Design in Figma: [https://www.figma.com/design/MaS00/BMG?node-id=4918-51697]"], "only Jochen's new open comment");

  const offers = await triage.jobRequests(id);
  assert.equal(offers.length, 1);
  assert.match(offers[0].text, /Neue Anforderungen von Jochen Zeitler: Tabs nach dem Figma-Design/);
  assert.match(offers[0].instruction, /node-id=4918-51697/);
  const { getTodo } = await import("@/lib/todos/store");
  const todo = getTodo(offers[0].todoId)!;
  assert.deepEqual(todo.ops.map((o) => o.type), ["job-rework", "jira-transition"]);
  assert.ok(todo.refs.includes("jira-comment:2505049"), "the comment rides on the todo — done with it");
  const panel = (await j.jobPanels([{ id, cells: (await import("@/plugins/workspace/store")).getPage(id)!.props }]))[id];
  assert.equal(panel?.requests?.length, 1, "the card shows it");

  // Read once: the next pass asks nothing.
  assert.equal(await triage.triageJob(job, { judge, me: ["moritz roessler"] }), 0);
  assert.equal(asked.length, 1);

  // Not needed: dismissed — the comment marked done.
  const { setTodoStatus } = await import("@/lib/todos/store");
  setTodoStatus(todo.id, "dismissed");
  assert.ok((await import("@/lib/resolved")).resolvedCommentIds(["2505049"]).has("2505049"));
  assert.equal((await triage.jobRequests(id)).length, 0);
});

test("a comment that asks for nothing new: read, not offered", async () => {
  const j = await import("@/plugins/workspace/jobs");
  const triage = await import("@/plugins/workspace/comment-triage");
  const { ticketTextsPoint } = await import("@/plugins/work/mcp-point");
  const dbId = j.createJobsDatabase(null, "Kein-Wunsch");
  const id = j.addJob(dbId, { title: "Fix", instruction: "Fix it." });
  ticketTextsPoint.contribute("core:test-tracker", (key) => (key === "ABC-1" ? [{ what: "Kommentar", by: "Anna", at: "2030-01-01T00:00:00Z", text: "Danke!", ref: "jira-comment:900", resolved: false }] : []));
  const n = await triage.triageJob({ rowId: id, ticket: "ABC-1", since: "2029-01-01T00:00:00Z", title: "Fix" }, { judge: async () => ({ changes: false, summary: "nur ein Dank", instruction: "" }) });
  assert.equal(n, 1);
  assert.equal((await triage.jobRequests(id)).length, 0);
});

test("several new requests: one box, the ticked ones sent back as one round — one instruction, numbered; the rest stays for later", async () => {
  const j = await import("@/plugins/workspace/jobs");
  const triage = await import("@/plugins/workspace/comment-triage");
  const { ticketTextsPoint } = await import("@/plugins/work/mcp-point");
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const dbId = j.createJobsDatabase(null, "Mehrere-Anforderungen");
  const id = j.addJob(dbId, { title: "Akkordeon", instruction: "Baue das Akkordeon." });
  ticketTextsPoint.contribute("core:test-tracker-many", (key) =>
    key === "T-900"
      ? ["Schriftgröße je Ebene", "Kopfzeile als Partial", "Abstand oben"].map((text, i) => ({ what: "Kommentar", by: "Ann Example", at: `2026-12-1${i + 1}T10:00:00Z`, text, ref: `jira-comment:9${i}`, resolved: false }))
      : [],
  );
  const judge: import("@/plugins/workspace/comment-triage").Judge = async (v) => ({ changes: true, summary: v.comment, instruction: `Setz um: ${v.comment}` });
  assert.equal(await triage.triageJob({ rowId: id, ticket: "T-900", since: "2026-12-01T00:00:00Z", title: "Akkordeon" }, { judge, me: [] }), 3);
  const offers = await triage.jobRequests(id);
  assert.equal(offers.length, 3);
  const [a, b, c] = offers;

  const { jobRequestAction } = await import("@/plugins/workspace/actions/ai");
  const res = await jobRequestAction([a.todoId, b.todoId], true);
  assert.equal(res.ok, true);
  const { getTodo } = await import("@/lib/todos/store");
  const op = getTodo(a.todoId)!.ops.find((o) => o.type === "job-rework") as { instruction: string };
  assert.match(op.instruction, /### 1\. .*\nSetz um: /);
  assert.match(op.instruction, /### 2\. /);
  for (const r of [a, b]) assert.ok(op.instruction.includes(r.instruction.split("\n")[0]), "each one's instruction in the round's one");
  assert.equal(getTodo(c.todoId)!.status, "open", "not ticked: stays for later");
  assert.equal(j.stateOf(id), "In Arbeit");

  // Not needed, for the one left: dismissed.
  assert.equal((await jobRequestAction([c.todoId], false)).ok, true);
  assert.equal(getTodo(c.todoId)!.status, "dismissed");
  // A settled one can't be sent again.
  assert.equal((await jobRequestAction([c.todoId], true)).ok, false);
});
