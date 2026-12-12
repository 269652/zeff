import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A job's merge request after its merge: what colleagues still wrote there (a thread not resolved, a comment) is feedback — offered as new
 * requests like a Jira comment, until the ticket is done. Sent back for it, the merged merge request it had is no sign the round is in.
 */
setupTempData();

const P = "group/shop-relaunch";
const mr = { kind: "mr" as const, project: P, projectUrl: `https://git.example/${P}`, ref: "!285", title: "SHOP-567: Tabs", body: "", author: "Moritz Roessler", state: "merged", createdAt: "2026-12-06T19:28:07+01:00", updatedAt: "2026-12-07T14:28:00+01:00", url: `https://git.example/${P}/-/merge_requests/285`, branch: "feature/SHOP-567-tabs", parent: null, key: `mr:${P}!285` };
const note = (id: number, author: string, state: string | null, at: string, body: string) => ({
  key: `note:${id}`, kind: "comment" as const, project: P, projectUrl: mr.projectUrl, ref: "!285", title: mr.title, body, author, state, createdAt: at, updatedAt: at,
  url: `${mr.url}#note_${id}`, branch: mr.branch, parent: mr.key, thread: `d${id}`,
});

test("Jana's open thread after the merge: read — yours, a bot's, a resolved one and one before the job are not", async () => {
  const { saveGitlabItems } = await import("@/lib/gitlab/store");
  saveGitlabItems([
    mr,
    note(1, "Jana Vogt", "unresolved", "2026-12-07T16:00:00+01:00", "Bitte den Hover-Zustand noch an Figma angleichen."),
    note(2, "Jana Vogt", null, "2026-12-07T16:05:00+01:00", "Und der Fokusrahmen fehlt."),
    note(3, "Moritz Roessler", "unresolved", "2026-12-07T16:10:00+01:00", "Mach ich."),
    note(4, "Release Bot", null, "2026-12-07T14:28:00+01:00", "Included in 2.8.0"),
    note(5, "Jana Vogt", "resolved", "2026-12-07T15:00:00+01:00", "Erledigt."),
    note(6, "Jana Vogt", "unresolved", "2026-11-01T10:00:00+01:00", "Vor dem Job."),
  ] as never);
  const { mrNotesSince } = await import("@/plugins/workspace/mr-rework");
  const notes = await mrNotesSince("SHOP-567", "2026-12-01T00:00:00Z", ["moritz roessler"]);
  assert.deepEqual(notes.map((n) => [n.key, n.resolvable]), [["note:1", true], ["note:2", false]]);
  assert.equal(notes[0].at, "2026-12-07T15:00:00.000Z", "GitLab's offset made ISO");
  assert.deepEqual(await mrNotesSince("SHOP-56", "2026-12-01T00:00:00Z", []), [], "another ticket's key is not this one");

  // The job resting in Fertig: offered as new requests, saying where they came from
  const j = await import("@/plugins/workspace/jobs");
  const triage = await import("@/plugins/workspace/comment-triage");
  const dbId = j.createJobsDatabase(null, "MR-Nacharbeit");
  const id = j.addJob(dbId, { title: "Tabs", instruction: "Baue die Tabs." });
  const asked: string[] = [];
  const judge: import("@/plugins/workspace/comment-triage").Judge = async (v) => {
    asked.push(v.comment);
    return v.comment.includes("Hover") ? { changes: true, summary: "Hover an Figma angleichen", instruction: "Gleich den Hover-Zustand an Figma an." } : { changes: false, summary: "", instruction: "" };
  };
  const n = await triage.triageJob({ rowId: id, ticket: "SHOP-567", since: "2026-12-01T00:00:00Z", title: "Tabs" }, { judge, me: ["moritz roessler"] });
  assert.equal(n, 2);
  assert.match(asked[0], /Hover-Zustand[\s\S]*#note_1/);
  const offers = await triage.jobRequests(id);
  assert.match(offers[0].instruction, /im Merge-Request !285/);
  assert.deepEqual(triage.requestRefs(offers[0].todoId), ["note:1"]);
  const { resolvableNotes } = await import("@/plugins/workspace/mr-rework");
  assert.deepEqual(await resolvableNotes(["note:1", "note:2", "jira-comment:9"]), [`${mr.url}#note_1`], "only a thread GitLab resolves");
});

test("Sent back after its merge: the merged !285 it had doesn't move it on — the round's own merge request does", async () => {
  const rw = await import("@/plugins/workspace/mr-rework");
  rw.noteRework(77, { oldMr: "!285", notes: [] });
  const log: string[] = [];
  assert.equal(await rw.reworkReady(77, { label: "!285", state: "merged" }, (l) => log.push(l)), false, "still the old one");
  assert.equal(await rw.reworkReady(77, null, (l) => log.push(l)), false, "none yet");
  assert.ok(rw.reworkOf(77));
  assert.equal(await rw.reworkReady(77, { label: "!290", state: "opened" }, (l) => log.push(l)), true, "its own");
  assert.equal(rw.reworkOf(77), null, "forgotten then");
  assert.equal(await rw.reworkReady(78, { label: "!285", state: "merged" }, () => {}), true, "a job never sent back: as before");
  // (a second send-back keeps the first merge request and adds its threads)
  rw.noteRework(79, { oldMr: "!285", notes: ["a"] });
  rw.noteRework(79, { oldMr: null, notes: ["b", "a"] });
  assert.deepEqual(rw.reworkOf(79)?.notes, ["a", "b"]);
  assert.equal(rw.reworkOf(79)?.oldMr, "!285");
});

test("A comment the job was already sent back with (a round of work after it) isn't offered again; one after that round is", async () => {
  const j = await import("@/plugins/workspace/jobs");
  const triage = await import("@/plugins/workspace/comment-triage");
  const { ticketTextsPoint } = await import("@/plugins/work/mcp-point");
  const { getSqlite } = await import("@/db");
  const dbId = j.createJobsDatabase(null, "Schon-umgesetzt");
  const id = j.addJob(dbId, { title: "Akkordeon", instruction: "x" });
  ticketTextsPoint.contribute("core:test-tracker-2", (key) =>
    key === "SHOP-777"
      ? [
          { what: "Kommentar", by: "Tom Krüger", at: "2026-12-08T10:45:00Z", text: "Fluid statt Web Component.", ref: "jira-comment:777001", resolved: false },
          { what: "Kommentar", by: "Tom Krüger", at: "2026-12-08T13:00:00Z", text: "Und die Abstände bitte auch.", ref: "jira-comment:777002", resolved: false },
        ]
      : [],
  );
  getSqlite().exec("create table if not exists ws_job_chat (id integer primary key, row_id integer not null, at text not null, mode text not null, text text not null, skip integer not null default 0, run_id integer, todo_id integer, answer text, failed integer not null default 0)");
  const { createRun, updateRun } = await import("@/lib/work/store");
  const round = createRun({ ticket: "SHOP-777", todoId: 1, mode: "code", provider: "copilot", model: null, permissionMode: "acp", repo: null, prompt: "x" });
  getSqlite().prepare("insert into ws_job_chat (row_id, at, mode, text, run_id) values (?, '2026-12-08T11:10:28Z', 'work', 'Fluid statt Web Component', ?)").run(id, round.id);
  const asked: string[] = [];
  const job = { rowId: id, ticket: "SHOP-777", since: "2026-12-01T00:00:00Z", title: "Akkordeon" };
  const judge: import("@/plugins/workspace/comment-triage").Judge = async (v) => (asked.push(v.comment), { changes: false, summary: "", instruction: "" });
  // (the round cut off by a restart: it took nothing — both are read)
  updateRun(round.id, { status: "interrupted" });
  await triage.triageJob(job, { judge, me: [] });
  assert.deepEqual(asked, ["Fluid statt Web Component.", "Und die Abstände bitte auch."], "a round that didn't get done took nothing");
  // (done: what came before it was its to take)
  getSqlite().prepare("delete from ws_comment_triage where row_id = ?").run(id);
  asked.length = 0;
  updateRun(round.id, { status: "done" });
  await triage.triageJob(job, { judge, me: [] });
  assert.deepEqual(asked, ["Und die Abstände bitte auch."], "the one the round took is not read again");
});
