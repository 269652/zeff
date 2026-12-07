import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * The stages after review (after-stages.ts): a board's own columns after "Zur Prüfung" — Testing, Abnahme — each with steps done in their
 * order (Zeff checks the test system answers, an agent checks, you tick it off); all done: the next stage, after the last "Fertig". Jira
 * follows the board only when you say so: the card offers the move when the ticket stands behind. The worker system is injected: no CLI.
 */
setupTempData();

type Run = { status: string; todoId: number; summary: string | null; error: string | null; result: string | null };
let nextRun = 900;
let nextTodo = 9100;
function fakeDeps() {
  const runs = new Map<number, Run>();
  const calls = { instructions: [] as string[] };
  const deps = {
    addTodo: () => ({ id: nextTodo++ }),
    dispatch: (todoId: number, v: { instruction: string }) => {
      calls.instructions.push(v.instruction);
      const id = nextRun++;
      runs.set(id, { status: "running", todoId, summary: null, error: null, result: null });
      return { id };
    },
    run: (id: number) => runs.get(id),
    closeTodo: () => undefined,
  };
  return { deps, runs, calls };
}

const tick = async (until: () => boolean) => {
  for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("stages after review: their columns between Zur Prüfung and Fertig; the steps one after the other — check, agent, your tick — then on, after the last to Fertig", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  // (the test system: answers once it is "deployed")
  let deployed = false;
  const server = http.createServer((_req, res) => {
    res.writeHead(deployed ? 200 : 503, { "content-type": "text/html" });
    res.end(deployed ? "<html>Tabs v2</html>" : "down");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  const dbId = j.createJobsDatabase(null, "Stufen");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, {
    ...d0.schema,
    agents: {
      parallel: 1,
      perDay: 20,
      after: [
        {
          id: "testing",
          name: "Testing",
          steps: [
            { id: "up", kind: "reachable", name: "Auf Test erreichbar", url: `http://127.0.0.1:${port}/`, expect: "Tabs v2" },
            { id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Schau dir die Tabs an." },
            { id: "tested", kind: "manual", name: "Getestet" },
          ],
        },
        { id: "abnahme", name: "Abnahme", steps: [{ id: "ok", kind: "manual", name: "Abgenommen" }] },
      ],
    },
  });
  j.ensureJobStates(dbId);
  const names = w.getDatabase(dbId)!.schema.properties.find((p) => p.id === j.JOB.status)!.options!.map((o) => o.name);
  assert.deepEqual(names.slice(names.indexOf("Zur Prüfung"), names.indexOf("Fertig") + 1), ["Zur Prüfung", "Testing", "Abnahme", "Fertig"]);
  assert.ok(w.getDatabase(dbId)!.schema.properties.some((p) => p.name === "Testing – Auf Test prüfen"), "the agent step's field, by the name it writes to");

  const { deps, runs, calls } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Tabs bauen", instruction: "Baue die Tabs." });
    j.setState(id, "Testing");
    // (its column starts it: the check runs — the test system doesn't answer yet)
    await tick(() => st.stepStates(id)["testing.up"]?.s === "waiting");
    assert.equal(st.stepStates(id)["testing.up"]?.s, "waiting");
    assert.match(st.stepStates(id)["testing.up"]?.note ?? "", /503/);
    assert.equal(calls.instructions.length, 0, "the agent waits for the check before it");

    // deployed: "check now" — the check passes, the agent starts with the stage's words
    deployed = true;
    await st.stepAction(id, "testing.up", "retry");
    await tick(() => calls.instructions.length === 1);
    assert.equal(st.stepStates(id)["testing.up"]?.s, "done");
    assert.match(calls.instructions[0], /Testing: Auf Test prüfen/);
    assert.match(calls.instructions[0], /Schau dir die Tabs an/);
    assert.match(calls.instructions[0], /Testing – Auf Test prüfen/, "where its report goes");
    assert.equal(st.stepStates(id)["testing.look"]?.s, "running");

    // the agent finds a problem: the step failed, the job stays
    const look = st.stepStates(id)["testing.look"]!.run!;
    w.setCell(id, j.stepProp("testing", "look"), "Der zweite Tab fehlt.\n\nUrteil: ÄNDERUNGEN NÖTIG");
    runs.get(look)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "failed");
    assert.equal(j.stateOf(id), "Testing");
    // … started again by you: it passes this time
    await st.stepAction(id, "testing.look", "retry");
    await tick(() => calls.instructions.length === 2);
    const again = st.stepStates(id)["testing.look"]!.run!;
    w.setCell(id, j.stepProp("testing", "look"), "Alles da.\n\nUrteil: FREIGEGEBEN");
    runs.get(again)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "done");
    assert.equal(j.stateOf(id), "Testing", "your tick is still missing");

    // the card shows the stage's steps
    const panel = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id];
    assert.deepEqual(panel.after?.steps.map((s) => [s.name, s.s]), [["Auf Test erreichbar", "done"], ["Auf Test prüfen", "done"], ["Getestet", "open"]]);
    assert.equal(panel.after?.next, "Abnahme");

    // your tick: on to Abnahme (its steps fresh), its tick: Fertig
    await st.stepAction(id, "testing.tested", "tick");
    await tick(() => j.stateOf(id) === "Abnahme");
    assert.equal(j.stateOf(id), "Abnahme");
    await st.stepAction(id, "abnahme.ok", "tick");
    await tick(() => j.stateOf(id) === "Fertig");
    assert.equal(j.stateOf(id), "Fertig");

    // moved back into Testing by hand: its steps start over
    j.setState(id, "Testing");
    await tick(() => st.stepStates(id)["testing.up"]?.s === "done" && calls.instructions.length === 3);
    assert.equal(st.stepStates(id)["testing.tested"], undefined);
    assert.equal(calls.instructions.length, 3, "its agent runs again");
  } finally {
    j.useJobDeps(undefined);
    server.closeAllConnections();
    server.close();
  }
});

test("Jira follows the board when you say so: the move is offered while Jira stands behind the job's column — never when it is there or ahead", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const { getSqlite } = await import("@/db");
  const dbId = j.createJobsDatabase(null, "Jira-Spalten");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, after: [{ id: "testing", name: "Testing", steps: [{ id: "t", kind: "manual", name: "Getestet" }] }], jira: { "In Arbeit": "In Arbeit", Testing: "Testing", Fertig: "Erledigt" } } });
  j.ensureJobStates(dbId);
  const { deps } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Tabs", instruction: "x" });
    w.setCell(id, "ticketkey", "BMG-900");
    getSqlite().exec("create table if not exists jira_tickets (key text primary key, status text)");
    const status = (s: string) => getSqlite().prepare("insert or replace into jira_tickets (key, status) values ('BMG-900', ?)").run(s);
    try {
      status("In Arbeit");
    } catch {
      // (the real table has more columns: one with its key and status is enough)
      getSqlite().prepare("insert into jira_tickets (key, summary, status) values ('BMG-900', 'Tabs', 'In Arbeit')").run();
    }
    const mine = (v: number) => {
      try {
        getSqlite().prepare("update jira_tickets set mine = ? where key = 'BMG-900'").run(v);
      } catch {
        // (the bare test table: no such column — counts as yours)
      }
    };
    mine(0);
    j.setState(id, "Ready");
    assert.equal(st.jiraMoveOffer(id), null, "Ready has no Jira column, nobody works on it yet: nothing to offer");
    j.setState(id, "In Arbeit");
    const hasMine = !!getSqlite().prepare("select 1 from pragma_table_info('jira_tickets') where name = 'mine'").get();
    if (hasMine) assert.deepEqual(st.jiraMoveOffer(id), { to: null, from: "In Arbeit", ticket: "BMG-900", assign: true }, "worked on, not yours: taking it over is offered");
    mine(1);
    assert.equal(st.jiraMoveOffer(id), null, "Jira is where the board says, and it is yours");
    assert.deepEqual(st.jiraOfJob(id), { ticket: "BMG-900", status: "In Arbeit", mine: true, url: null });
    j.setState(id, "Zur Prüfung");
    assert.equal(st.jiraMoveOffer(id), null, "Zur Prüfung has none of its own: the one before it counts — Jira is there");
    j.setState(id, "Testing");
    assert.deepEqual(st.jiraMoveOffer(id), { to: "Testing", from: "In Arbeit", ticket: "BMG-900", assign: false });
    getSqlite().prepare("update jira_tickets set status = 'Erledigt' where key = 'BMG-900'").run();
    assert.equal(st.jiraMoveOffer(id), null, "Jira ahead of the job: not moved back");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("the stages form: the stages by name, their steps dragged in from the kinds; the agents' settings keep the team and the stages", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  await import("@/plugins/workspace/jobs-toggles");
  const { formsFor, sendForm, setToggle, togglesFor } = await import("@/plugins/workspace/db-toggles");
  const dbId = j.createJobsDatabase(null, "Formular");
  const toggle = togglesFor(dbId).find((x) => x.id === "workspace:after")!;
  assert.ok(toggle, "the switch is there on a jobs board");
  await setToggle("workspace:after", dbId, true);
  assert.deepEqual(w.getDatabase(dbId)!.schema.agents?.after?.map((x) => [x.name, x.steps.map((s) => s.kind)]), [
    ["Testing", ["reachable", "jira-draft", "manual"]],
    ["Abnahme", ["manual"]],
  ]);
  const form = formsFor(dbId).find((f) => f.id === "workspace:after")!;
  const items = JSON.parse(form.fields.find((f) => f.name === "steps")!.value!) as { key?: string; slot: string; preset: string; values: Record<string, string> }[];
  // a third stage, Abnahme renamed: its step stays; the manual step of Testing taken out
  await sendForm("workspace:after", dbId, { names: "Testing, Kundenabnahme, Live", steps: JSON.stringify(items.filter((x) => x.key !== "tested")) });
  const after = w.getDatabase(dbId)!.schema.agents!.after!;
  assert.deepEqual(after.map((x) => [x.name, x.steps.map((s) => s.name)]), [
    ["Testing", ["Auf Test erreichbar", "Testanleitung in Jira"]],
    ["Kundenabnahme", ["Abgenommen"]],
    ["Live", []],
  ]);
  assert.equal(after[1].id, "abnahme", "renamed: the same stage");
  await assert.rejects(() => sendForm("workspace:after", dbId, { names: "Testing, Fertig", steps: "[]" }), /column/i, "a column the board has already can't be a stage");
  const names = w.getDatabase(dbId)!.schema.properties.find((p) => p.id === j.JOB.status)!.options!.map((o) => o.name);
  assert.ok(names.includes("Kundenabnahme") && names.includes("Live"));
});
