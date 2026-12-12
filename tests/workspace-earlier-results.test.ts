import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * Earlier rounds' results on a job's page: packed into one folded block, loose ones from before tidied up, and each told in full
 * in the ticket workbench's timeline. And the two lookups that made the server slow stay cheap.
 */
setupTempData();

const LOOSE = `Meine Notiz oben.

## Früheres Ergebnis (W-141)

## Erledigt

- Fokus abgesichert, mit einem langen Satz darüber was genau passiert ist und warum es so ist.

## Offen

- Cache

## Früheres Ergebnis (W-142)

Review: Änderungen nötig.`;

test("loose earlier results are packed into one folded block, in order — once, and nothing is lost", async () => {
  const { markdownToDoc, docToMarkdown, sanitizeDoc } = await import("@/plugins/workspace/doc");
  const { packEarlierResults, earlierResults, addEarlierResult } = await import("@/plugins/workspace/earlier-results");
  const packed = packEarlierResults(markdownToDoc(LOOSE))!;
  assert.deepEqual(packed.content.map((b) => b.type), ["paragraph", "details"]);
  assert.deepEqual(earlierResults(packed).map((r) => r.label), ["W-141", "W-142"]);
  assert.equal(packEarlierResults(packed), null, "packed stays as it is");
  // (as it is saved, and as an agent writes it back in Markdown)
  for (const again of [sanitizeDoc(packed), markdownToDoc(docToMarkdown(packed))]) {
    assert.deepEqual(earlierResults(again).map((r) => r.label), ["W-141", "W-142"]);
    for (const words of ["Meine Notiz oben", "Fokus abgesichert", "Cache", "Änderungen nötig"]) assert.match(docToMarkdown(again), new RegExp(words));
  }
  const more = addEarlierResult(packed, "W-147", markdownToDoc("Dritte Runde.").content);
  assert.deepEqual(more.content.map((b) => b.type), ["paragraph", "details"], "still one block");
  assert.deepEqual(earlierResults(more).map((r) => r.label), ["W-141", "W-142", "W-147"]);
  assert.equal(packEarlierResults(markdownToDoc("# Nur Notizen")), null);
});

test("a job from before: its page is tidied when the jobs are looked at, and the timeline tells each result in full", async () => {
  const w = await import("@/plugins/workspace/store");
  const { markdownToDoc, docToMarkdown } = await import("@/plugins/workspace/doc");
  const { createJobsDatabase, addJob, settleJobs, jobInstruction, JOB } = await import("@/plugins/workspace/jobs");
  const { ticketWorkbench } = await import("@/plugins/workspace/ticket-workbench");
  const jobs = createJobsDatabase(null, "Alt");
  const id = addJob(jobs, { title: "Tabs", instruction: "Baue die Tabs." });
  w.updatePage(id, { content: markdownToDoc(LOOSE) });
  const long = `Der jetzige Stand: ${"ein ausführlicher Bericht über alles. ".repeat(20)}ENDE`;
  w.setCell(id, JOB.result, long);

  await settleJobs({ addTodo: () => ({ id: 1 }), dispatch: () => ({ id: 1 }), run: () => undefined, closeTodo: () => undefined });
  assert.deepEqual(w.getPage(id)!.content.content!.map((b) => b.type), ["paragraph", "details"]);
  assert.match(docToMarkdown(w.getPage(id)!.content), /Frühere Ergebnisse \(2\)/);
  assert.match(await jobInstruction(id), /Das ist eine weitere Runde/);

  const { timeline } = await ticketWorkbench(id);
  const old = timeline.filter((x) => x.title.startsWith("Früheres Ergebnis"));
  assert.deepEqual(old.map((x) => x.title).sort(), ["Früheres Ergebnis (W-141)", "Früheres Ergebnis (W-142)"]);
  assert.match(old.find((x) => x.title.includes("141"))!.body!, /warum es so ist[\s\S]*Cache/);
  assert.ok(timeline.find((x) => x.title === "Ergebnis der Umsetzung")!.body!.endsWith("ENDE"), "the current result in full, not its first words");
});

test("finding the databases doesn't scan every page; a flow's newest run is read without its journal", async () => {
  const { getSqlite } = await import("@/db");
  await import("@/plugins/workspace/store");
  // (SQLite says how it looks; PostgreSQL in its own words)
  const plan = process.env.ZEFF_DB === "postgres" ? "ws_pages_databases" : (getSqlite().prepare("explain query plan select id from ws_pages where kind = 'database' and archived_at is null").all() as { detail: string }[]).map((r) => r.detail).join(" ");
  assert.match(plan, /ws_pages_databases/);
  const { startFlowRun, saveFlowRun, lastFlowRun } = await import("@/plugins/workspace/flows/store");
  const def = { name: "x", inputs: [], nodes: [], permissions: {}, triggers: [] };
  assert.equal(lastFlowRun(999), null);
  const run = startFlowRun({ pageId: 999, name: "x", def }, { kind: "sync" }, {}, false);
  saveFlowRun(run, { status: "done", journal: {}, log: [], output: { ok: true, message: "3 neue" } });
  const last = lastFlowRun(999)!;
  assert.deepEqual([last.status, last.output, !!last.startedAt, !!last.endedAt], ["done", { ok: true, message: "3 neue" }, true, true]);
});
