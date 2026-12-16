import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A ticket's acceptance criteria as last verified, across the steps of its job: QA's ticks stay past the checkers (your review, the stages
 * after) even when a round from the chat cleared the verdicts; a check on the test system (an agent step of a stage after review) clears
 * them when it starts and fills them in as it verifies, from what it says; done, its report counts. A merge request's review on a board
 * without a team: its QA counts too. The worker system is a fake: no CLI.
 */
setupTempData();

const tick = async (until: () => boolean) => {
  for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("AC ticks: QA's stay between the steps; a check on TEST clears them first and fills them in as it verifies", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { ticketWorkbench } = await import("@/plugins/workspace/ticket-workbench");
  const { upsertTickets } = await import("@/lib/jira/store");
  upsertTickets([{ key: "PROJ-31", summary: "Footer", description: "## Akzeptanzkriterien\n- Links im Footer\n- Mobil lesbar", status: "Offen", statusCategory: "todo", url: "https://jira.example/browse/PROJ-31" }]);
  const dbId = j.createJobsDatabase(null, "Ticks");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, {
    ...d0.schema,
    properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }],
    agents: {
      parallel: 1,
      perDay: 20,
      team: j.DEFAULT_TEAM,
      // (its first step yours: the check on TEST waits for it — nothing starts by itself here)
      after: [{ id: "testing", name: "Testing", steps: [{ id: "deployed", kind: "manual", name: "Deployed" }, { id: "verify", kind: "agent", name: "Check on TEST" }] }],
    },
  });
  j.ensureJobStates(dbId);
  const runs = new Map<number, { status: string; todoId: number; summary: null; error: null; result: null }>();
  // (a checker started by its column: the run 502)
  j.useJobDeps({ addTodo: () => ({ id: 1 }), dispatch: () => (runs.set(502, { status: "running", todoId: 1, summary: null, error: null, result: null }), { id: 502 }), run: (id: number) => runs.get(id), closeTodo: () => {} } as unknown as import("@/plugins/workspace/jobs").JobDeps);
  try {
    const id = j.addJob(dbId, { title: "Footer", instruction: "Baue den Footer." });
    w.setCell(id, "ticketkey", "PROJ-31");
    const qa = j.DEFAULT_TEAM.at(-1)!;
    w.setCell(id, j.reportProp(qa.id), "## Akzeptanzkriterien\n1. ✅ Links da\n2. ✅ Mobil geprüft\n\nUrteil: FREIGEGEBEN");
    w.setCell(id, j.JOB.verdicts, JSON.stringify({ [qa.id]: "pass" }));
    j.setState(id, "Zur Prüfung");
    const checks = async () => (await ticketWorkbench(id)).checks;
    let c = await checks();
    assert.deepEqual([c?.by_name, c?.by.map((x) => x?.ok), c?.live], [qa.name, [true, true], undefined], "QA's ticks");

    // a round from the chat with the checks left out: the verdicts gone — QA's ticks stay, past the checkers
    w.setCell(id, j.JOB.verdicts, null);
    assert.deepEqual((await checks())?.by.map((x) => x?.ok), [true, true], "not lost between the steps");

    // on into Testing: still QA's, until the check on TEST starts
    j.setState(id, "Testing");
    await tick(() => !!(w.getPage(id)!.props[j.JOB.steps] ?? ""));
    assert.deepEqual((await checks())?.by.map((x) => x?.ok), [true, true]);

    // the check on TEST runs (a report of an earlier round still in its field): cleared, then filled in as it says them
    w.setCell(id, j.stepProp("testing", "verify"), "## Akzeptanzkriterien\n1. ✅ alt\n2. ✅ alt\n\nUrteil: FREIGEGEBEN");
    w.setCell(id, j.JOB.steps, JSON.stringify({ "testing.deployed": { s: "done" }, "testing.verify": { s: "running", run: 501 } }));
    runs.set(501, { status: "running", todoId: 1, summary: null, error: null, result: null });
    c = await checks();
    assert.deepEqual([c?.by_name, c?.by, c?.live, c?.run], ["Check on TEST", [null, null], true, 501], "cleared first");
    const { logPath } = await import("@/lib/work/log");
    fs.mkdirSync(path.dirname(logPath(501)), { recursive: true });
    fs.writeFileSync(logPath(501), JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "AC1 ✅ Links auf TEST da" }] } }) + "\n");
    await new Promise((r) => setTimeout(r, 4100)); // (what it said is read again every few seconds)
    c = await checks();
    assert.deepEqual([c?.by.map((x) => x?.ok ?? null), c?.live], [[true, null], true], "filled in as it verifies");

    // done: its report counts — a criterion it found not met shows so
    w.setCell(id, j.stepProp("testing", "verify"), "## Akzeptanzkriterien\n1. ✅ Links auf TEST da\n2. ❌ Mobil bricht um\n\nUrteil: ÄNDERUNGEN NÖTIG");
    w.setCell(id, j.JOB.steps, JSON.stringify({ "testing.deployed": { s: "done" }, "testing.verify": { s: "failed", run: 501 } }));
    c = await checks();
    assert.deepEqual([c?.by_name, c?.by.map((x) => x?.ok), c?.live], ["Check on TEST", [true, false], undefined]);

    // a check that ticked none: the one before counts
    w.setCell(id, j.stepProp("testing", "verify"), "Nicht erreichbar.\n\nUrteil: ÄNDERUNGEN NÖTIG");
    assert.equal((await checks())?.by_name, qa.name);

    // QA at it again (a new round): cleared the same way
    j.setState(id, qa.name);
    await tick(() => w.getPage(id)!.props[j.JOB.run] === "W-502");
    c = await checks();
    assert.deepEqual([c?.by_name, c?.by, c?.live], [qa.name, [null, null], true]);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a merge request's review on a board without a team: its QA's ticks count", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { ticketWorkbench } = await import("@/plugins/workspace/ticket-workbench");
  const { upsertTickets } = await import("@/lib/jira/store");
  upsertTickets([{ key: "PROJ-32", summary: "Header", description: "## Akzeptanzkriterien\n- Logo links", status: "Offen", statusCategory: "todo", url: "https://jira.example/browse/PROJ-32" }]);
  const dbId = j.createJobsDatabase(null, "Reviews");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }] });
  j.ensureJobStates(dbId, { review: true });
  const id = j.addJob(dbId, { title: "Review !167", instruction: "Prüfe den Merge Request." });
  w.setCell(id, "ticketkey", "PROJ-32");
  w.setCell(id, j.JOB.review, JSON.stringify({ host: "gitlab", url: "https://gitlab.example/acme/web/-/merge_requests/167", project: "acme/web", iid: 167 }));
  const qa = j.gatesFor(dbId, w.getPage(id)!.props).at(-1)!;
  assert.ok(qa, "a review has its checkers");
  w.setCell(id, j.reportProp(qa.id), "AC1 ✅ Logo links\n\nUrteil: FREIGEGEBEN");
  w.setCell(id, j.JOB.verdicts, JSON.stringify({ [qa.id]: "pass" }));
  const c = (await ticketWorkbench(id)).checks;
  assert.deepEqual([c?.by_name, c?.by.map((x) => x?.ok)], [qa.name, [true]]);
});
