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
  const calls = { instructions: [] as string[], approved: [] as string[][] };
  const deps = {
    addTodo: () => ({ id: nextTodo++ }),
    dispatch: (todoId: number, v: { instruction: string; approvedTools?: string[] }) => {
      calls.instructions.push(v.instruction);
      calls.approved.push(v.approvedTools ?? []);
      const id = nextRun++;
      runs.set(id, { status: "running", todoId, summary: null, error: null, result: null });
      return { id };
    },
    run: (id: number) => runs.get(id),
    cancel: (id: number) => {
      const r = runs.get(id);
      if (r) r.status = "cancelled";
    },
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
    // (the card: its whole report to open, and 🩹 sends its findings back into implementation)
    assert.equal(st.stepStates(id)["testing.look"]?.verdict, "changes");
    const failedView = st.stageView(id, dbId, "Testing")!.steps.find((s) => s.key === "testing.look")!;
    assert.equal(failedView.fix, "back");
    assert.match(failedView.report ?? "", /Der zweite Tab fehlt\.[\s\S]*ÄNDERUNGEN NÖTIG/);
    // … started again by you: cut off before its verdict — not passed
    await st.stepAction(id, "testing.look", "retry");
    await tick(() => calls.instructions.length === 2);
    const cut = st.stepStates(id)["testing.look"]!.run!;
    w.setCell(id, j.stepProp("testing", "look"), "Die Prüfung wurde begonnen, konnte aber nicht abgeschlossen werden.");
    runs.get(cut)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "failed", "a report without a verdict doesn't pass");
    assert.match(st.stepStates(id)["testing.look"]?.note ?? "", /verdict/);
    assert.equal(st.stageView(id, dbId, "Testing")!.steps.find((s) => s.key === "testing.look")!.fix, "repair", "failed for another reason: Zeff repairs how it ran");
    await assert.rejects(st.stepAction(id, "testing.up", "fix"), /Only a step that failed/);
    // … and again: it passes this time
    await st.stepAction(id, "testing.look", "retry");
    await tick(() => calls.instructions.length === 3);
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
    await tick(() => st.stepStates(id)["testing.up"]?.s === "done" && calls.instructions.length === 4);
    assert.equal(st.stepStates(id)["testing.tested"], undefined);
    assert.equal(calls.instructions.length, 4, "its agent runs again");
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

test("a job whose ticket isn't in Jira: “Create in Jira” where the move would be — none, or Jira said it isn't there; a key Zeff hasn't read gets nothing", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const { getSqlite } = await import("@/db");
  const dbId = j.createJobsDatabase(null, "Jira-Anlegen");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, jira: { "In Arbeit": "In Arbeit", Fertig: "Erledigt" } } });
  j.ensureJobStates(dbId);
  const { deps } = fakeDeps();
  j.useJobDeps(deps);
  getSqlite().exec("create table if not exists jira_tickets (key text primary key, status text)");
  const cols = new Set((getSqlite().prepare("select name from pragma_table_info('jira_tickets')").all() as { name: string }[]).map((c) => c.name));
  const ticket = (key: string, status: string) =>
    cols.has("mine") ? getSqlite().prepare("insert or replace into jira_tickets (key, summary, status, mine) values (?, 'x', ?, 1)").run(key, status) : getSqlite().prepare("insert or replace into jira_tickets (key, status) values (?, ?)").run(key, status);
  try {
    const none = j.addJob(dbId, { title: "Collective ticket", instruction: "x" });
    j.setState(none, "Ready");
    assert.equal(st.jiraMoveOffer(none), null, "Ready maps to no Jira column: nothing to create yet");
    j.setState(none, "In Arbeit");
    assert.deepEqual(st.jiraMoveOffer(none), { to: "In Arbeit", from: null, ticket: "", assign: false, create: true }, "no ticket at all: creating it is offered");
    j.setState(none, "Fertig");
    assert.equal(st.jiraMoveOffer(none), null, "a done job: no ticket made after the fact");
    j.setState(none, "In Arbeit");

    const unread = j.addJob(dbId, { title: "Somewhere", instruction: "x" });
    w.setCell(unread, "ticketkey", "PROJ-77");
    j.setState(unread, "In Arbeit");
    assert.equal(st.jiraMoveOffer(unread), null, "a key Zeff hasn't read may be in Jira: no ticket made twice");

    const gone = j.addJob(dbId, { title: "Gone", instruction: "x" });
    w.setCell(gone, "ticketkey", "PROJ-78");
    ticket("PROJ-78", "Offen");
    j.setState(gone, "In Arbeit");
    assert.deepEqual(st.jiraMoveOffer(gone), { to: "In Arbeit", from: "Offen", ticket: "PROJ-78", assign: false }, "known to Zeff: the move");
    assert.equal(st.notInJira(new Error("Issue does not exist or you do not have permission to see it."), "PROJ-78"), true);
    assert.equal(st.notInJira(new Error("404 Client Error: Not Found for url: https://jira.example.com/rest/api/2/issue/PROJ-78/transitions"), "PROJ-78"), true);
    assert.equal(st.notInJira(new Error("PROJ-78: no transition “In Arbeit” from here — possible: Start."), "PROJ-78"), false, "a refused move isn't a missing ticket");
    assert.equal(st.notInJira(new Error("spawn npx ENOENT: command not found"), "PROJ-78"), false, "a connection that failed isn't one either");
    st.markMissingInJira("PROJ-78");
    assert.equal(st.jiraOfJob(gone), null, "Jira said it isn't there: not its ticket any more");
    assert.deepEqual(st.jiraMoveOffer(gone), { to: "In Arbeit", from: null, ticket: "PROJ-78", assign: false, create: true }, "the move becomes Create in Jira");
    assert.deepEqual(st.jiraProjectOfJob(gone, "PROJ-78"), { project: "PROJ" }, "made in the project of the key Jira didn't know");
    if (cols.has("synced_at")) {
      getSqlite().prepare("update jira_tickets set synced_at = ? where key = 'PROJ-78'").run(new Date(Date.now() + 1000).toISOString());
      assert.equal(st.jiraOfJob(gone)?.ticket, "PROJ-78", "a sync read it after that: there after all — the move again");
    }

    // (a new ticket goes where the board's other jobs' tickets are: their project, the newest of them as its pattern)
    const other = j.addJob(dbId, { title: "Other", instruction: "x" });
    w.setCell(other, "ticketkey", "WEB-5");
    ticket("WEB-5", "In Arbeit");
    const newer = j.addJob(dbId, { title: "Newer", instruction: "x" });
    w.setCell(newer, "ticketkey", "WEB-6");
    ticket("WEB-6", "In Arbeit");
    assert.deepEqual(st.jiraProjectOfJob(none), { project: "WEB", like: "WEB-6" });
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
    ["Testing", ["reachable", "agent", "jira-draft", "handoff", "feedback"]],
    ["Abnahme", ["manual"]],
  ]);
  const form = formsFor(dbId).find((f) => f.id === "workspace:after")!;
  const items = JSON.parse(form.fields.find((f) => f.name === "steps")!.value!) as { key?: string; slot: string; preset: string; values: Record<string, string> }[];
  // a third stage, Abnahme renamed: its step stays; the agent step of Testing taken out
  await sendForm("workspace:after", dbId, { names: "Testing, Kundenabnahme, Live", steps: JSON.stringify(items.filter((x) => x.key !== "verify")) });
  const after = w.getDatabase(dbId)!.schema.agents!.after!;
  assert.deepEqual(after.map((x) => [x.name, x.steps.map((s) => s.name)]), [
    ["Testing", ["Auf Test deployt", "Testanleitung in Jira", "An Kollegen weitergeben", "Auf Rückmeldung warten"]],
    ["Kundenabnahme", ["Abgenommen"]],
    ["Live", []],
  ]);
  assert.equal(after[1].id, "abnahme", "renamed: the same stage");
  await assert.rejects(() => sendForm("workspace:after", dbId, { names: "Testing, Fertig", steps: "[]" }), /column/i, "a column the board has already can't be a stage");
  const names = w.getDatabase(dbId)!.schema.properties.find((p) => p.id === j.JOB.status)!.options!.map((o) => o.name);
  assert.ok(names.includes("Kundenabnahme") && names.includes("Live"));
});

test("waiting for the feedback: what came about the ticket (Teams here) read by the AI — on or back suggested, never done by itself; your click does it", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const { getSqlite } = await import("@/db");
  const { saveTeamsMessages } = await import("@/lib/teams/store");
  const dbId = j.createJobsDatabase(null, "Rückmeldung");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, {
    ...d0.schema,
    properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }],
    agents: {
      parallel: 1,
      perDay: 20,
      after: [
        { id: "testing", name: "Testing", steps: [{ id: "give", kind: "handoff", name: "An Kollegen weitergeben", assignee: "Anna Tester" }, { id: "fb", kind: "feedback", name: "Auf Rückmeldung warten" }] },
        { id: "abnahme", name: "Abnahme", steps: [{ id: "ok", kind: "manual", name: "Abgenommen" }] },
      ],
    },
  });
  j.ensureJobStates(dbId);
  getSqlite().exec("create table if not exists jira_tickets (key text primary key, status text)");
  try {
    getSqlite().prepare("insert or replace into jira_tickets (key, status) values ('BMG-901', 'Testing')").run();
  } catch {
    getSqlite().prepare("insert or replace into jira_tickets (key, summary, status) values ('BMG-901', 'Tabs', 'Testing')").run();
  }
  const { deps } = fakeDeps();
  j.useJobDeps(deps);
  const said: string[] = [];
  st.useFeedbackJudge(async (v) => {
    const last = v.heard.at(-1)!.text;
    said.push(last);
    return /passt/i.test(last) ? { verdict: "on", summary: "Anna: passt.", instruction: "" } : { verdict: "back", summary: "Anna: der zweite Tab fehlt.", instruction: "Füge den zweiten Tab hinzu." };
  }, 0);
  const msg = (n: number, text: string) =>
    saveTeamsMessages([{ key: `c|m${n}`, kind: "pm", mentionType: null, conversationId: "c", replyChainId: null, messageId: `m${n}`, place: null, senderName: "Anna Tester", senderId: null, sentAt: Date.now() + n * 1000, subject: null, html: text, text, link: "", isRead: false }]);
  try {
    const id = j.addJob(dbId, { title: "Tabs", instruction: "x" });
    w.setCell(id, "ticketkey", "BMG-901");
    j.setState(id, "Testing");
    // (handing over: suggested to Anna — it waits for your click; here it is skipped, Jira isn't asked)
    await tick(() => st.stepStates(id)["testing.give"]?.s === "waiting");
    const view = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id].after!;
    assert.equal(view.steps[0].assignee, "Anna Tester", "the suggested colleague");
    await st.stepAction(id, "testing.give", "skip");
    await tick(() => st.stepStates(id)["testing.fb"]?.s === "waiting");
    // nothing came yet: it waits
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.fb"]?.suggest, undefined);
    // a Teams message about it: changes wanted — suggested, the job stays
    msg(1, "BMG-901: der zweite Tab fehlt noch");
    await j.settleJobs(deps);
    await tick(() => !!st.stepStates(id)["testing.fb"]?.suggest);
    assert.equal(st.stepStates(id)["testing.fb"]?.suggest, "back");
    assert.equal(st.stepStates(id)["testing.fb"]?.instruction, "Füge den zweiten Tab hinzu.");
    assert.equal(j.stateOf(id), "Testing", "only suggested");
    // you keep waiting: then it says it fits — on suggested; your click: Abnahme
    await st.stepAction(id, "testing.fb", "wait");
    msg(2, "BMG-901 passt jetzt");
    await j.settleJobs(deps);
    await tick(() => st.stepStates(id)["testing.fb"]?.suggest === "on");
    assert.equal(said.length, 2, "each message read once");
    assert.equal(j.stateOf(id), "Testing");
    await st.stepAction(id, "testing.fb", "on");
    await tick(() => j.stateOf(id) === "Abnahme");
    assert.equal(j.stateOf(id), "Abnahme");
  } finally {
    j.useJobDeps(undefined);
    st.useFeedbackJudge(undefined);
  }
});

test("the test system behind a login: the project's test environment with its HTTP basic auth — a 401 asks for it on the card, kept for the project it passes", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const want = `Basic ${Buffer.from("tester:geheim").toString("base64")}`;
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== want) {
      res.writeHead(401, { "www-authenticate": 'Basic realm="test"' });
      return res.end("login");
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>Tabs v2</html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "bmg-test", path: dir, gitlabProject: null, boards: [], tickets: ["BMG-902"], instructions: "", delivery: "mr" });
  // (its test system known, its login not yet right)
  envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url, user: "tester" }, "falsch");
  const dbId = j.createJobsDatabase(null, "Login");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, after: [{ id: "testing", name: "Testing", steps: [{ id: "up", kind: "reachable", name: "Auf Test deployt", expect: "Tabs v2" }, { id: "ok", kind: "manual", name: "Getestet" }] }] } });
  j.ensureJobStates(dbId);
  const { deps } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Tabs", instruction: "x" });
    w.setCell(id, "ticketkey", "BMG-902");
    j.setState(id, "Testing");
    await tick(() => st.stepStates(id)["testing.up"]?.s === "waiting");
    assert.match(st.stepStates(id)["testing.up"]?.note ?? "", /401/);
    const view = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id].after!;
    assert.deepEqual(view.steps[0].setup && { url: view.steps[0].setup.url, user: view.steps[0].setup.user, hasPassword: view.steps[0].setup.hasPassword }, { url: url.slice(0, -1), user: "tester", hasPassword: true }, "the card asks for the login — the password itself never shown");
    // the right password entered for the project: checked again at once — it passes
    envs.saveEnvironment(repo.id, { id: view.steps[0].setup!.envId, kind: "test", label: "Test", url, user: "tester" }, "geheim");
    await st.recheckReachable(id);
    await tick(() => st.stepStates(id)["testing.up"]?.s === "done");
    assert.equal(st.stepStates(id)["testing.up"]?.s, "done");
    assert.equal(envs.urlWithLogin(url, envs.environmentAccess(repo.id)), url.replace("http://", "http://tester:geheim@"), "what an agent opens");
  } finally {
    j.useJobDeps(undefined);
    server.closeAllConnections();
    server.close();
  }
});

test("a step only when asked for: told the condition and the team's chat about its merge request; judged not asked — skipped, the next one goes on", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const { getSqlite } = await import("@/db");
  getSqlite()
    .prepare("insert into teams_messages (key, kind, conversation_id, message_id, place, sender_name, sent_at, html, text, link, synced_at) values ('m-when', 'pm', 'c', 'm-when', 'Chat', 'Ana Weber', '2026-12-16T09:00:00Z', '', ?, 'https://teams/x', 'x')")
    .run("Nach dem Merge von https://gitlab.example/web/when-site/-/merge_requests/41 bitte auf Test die Seiten Suche und Meldungen anlegen.");
  const dbId = j.createJobsDatabase(null, "Nur wenn");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [
    { id: "content", kind: "agent", name: "Content anlegen", instruction: "Leg die Seiten an.", when: "Das Ticket oder der Chat verlangt Seiten auf Test." },
    { id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Schau es dir an." },
  ] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps, runs, calls } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Review !41", instruction: "x" });
    w.setCell(id, j.JOB.review, JSON.stringify({ host: "gitlab", url: "https://gitlab.example/web/when-site/-/merge_requests/41", project: "web/when-site", iid: 41, title: "Suche", source: "feature/suche-x" }));
    j.setState(id, "Testing");
    await tick(() => calls.instructions.length === 1);
    const told = calls.instructions[0];
    assert.match(told, /Dieser Schritt gilt nur, wenn: Das Ticket oder der Chat verlangt Seiten auf Test\./);
    assert.match(told, /Urteil: ENTFÄLLT/);
    assert.match(told, /Aus dem Team-Chat dazu[\s\S]*Ana Weber: Nach dem Merge von .*Suche und Meldungen anlegen/, "the colleague's instruction about its merge request");
    // judged not asked for: skipped — the check after it starts
    w.setCell(id, j.stepProp("testing", "content"), "Urteil: ENTFÄLLT — nichts anzulegen verlangt.");
    runs.get(st.stepStates(id)["testing.content"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.content"]?.s, "skipped");
    assert.match(st.stepStates(id)["testing.content"]?.note ?? "", /nichts anzulegen/);
    await tick(() => calls.instructions.length === 2);
    assert.match(calls.instructions[1], /Testing: Auf Test prüfen/);
    assert.doesNotMatch(calls.instructions[1], /Dieser Schritt gilt nur/, "a step without a condition is just done");
    // "Again" on the skipped one: the check after it — at work already — stopped and started over once the content is made
    const look = st.stepStates(id)["testing.look"]!.run!;
    assert.equal(st.stepStates(id)["testing.look"]?.s, "running");
    await st.stepAction(id, "testing.content", "retry");
    assert.equal(runs.get(look)!.status, "cancelled", "the check at work stopped");
    await tick(() => calls.instructions.length === 3);
    assert.match(calls.instructions[2], /Testing: Content anlegen/, "the content first");
    assert.equal(st.stepStates(id)["testing.content"]?.s, "running");
    assert.equal(st.stepStates(id)["testing.look"], undefined, "the check waits for it");
    assert.doesNotMatch(calls.instructions[2], /beim letzten Mal/, "a judgement that it didn't apply is nothing to go on from");
    // its report kept; run again — told what it made last time, to go on from it (not to make it twice)
    w.setCell(id, j.stepProp("testing", "content"), "Seite 901 „Suche KEY-1“ angelegt, darauf die Ergebnisliste.\nUrteil: FREIGEGEBEN");
    await st.stepAction(id, "testing.content", "retry");
    await tick(() => calls.instructions.length === 4);
    assert.match(calls.instructions[3], /### Was dieser Schritt beim letzten Mal gemacht hat[^\n]*\nSeite 901 „Suche KEY-1“ angelegt/);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a login the agent says is missing but the project keeps: the step runs again with it, once — a sign-in on the backend counts as the CMS login", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  assert.equal(st.backendSignIn("other", "https://red.kept.example.org/typo3/login", { backend: { url: "https://red.kept.example.org/typo3/" } }), "backend");
  assert.equal(st.backendSignIn("other", "https://www.kept.example.org/typo3", null), "backend", "a CMS's own login page");
  assert.equal(st.backendSignIn("other", "https://www.kept.example.org/shop/login", null), "other");
  assert.equal(st.backendSignIn("basic-frontend", "https://red.kept.example.org/typo3/login", null), "basic-frontend", "a kind it named on purpose stays");
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>ok</html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const front = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "kept-login", path: dir, gitlabProject: null, boards: [], tickets: ["KEPT-1"], instructions: "", delivery: "mr" });
  const env = envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url: front, cms: "TYPO3" }, undefined);
  envs.saveEnvironmentLogin(repo.id, env.id, { kind: "backend", label: "TYPO3", url: `${front}typo3`, user: "redakteur" }, "r1");
  const dbId = j.createJobsDatabase(null, "Kept");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, after: [{ id: "testing", name: "Testing", steps: [{ id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Prüf es." }] }] } });
  j.ensureJobStates(dbId);
  const { deps, runs, calls } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Login", instruction: "x" });
    w.setCell(id, "ticketkey", "KEPT-1");
    j.setState(id, "Testing");
    for (let i = 0; i < 1000 && !st.stepStates(id)["testing.look"]?.run; i++) await new Promise((r) => setTimeout(r, 10));
    const missing = `Zugang fehlt: other ${front}typo3/login\n\nUrteil: BLOCKIERT`;
    w.setCell(id, j.stepProp("testing", "look"), missing);
    runs.get(st.stepStates(id)["testing.look"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "open");
    // (the board's next turn starts it again)
    await j.settleJobs(deps);
    for (let i = 0; i < 1000 && calls.instructions.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.instructions.length, 2, "run again with the kept login — not asked of you");
    assert.match(calls.instructions[1], /redakteur/, "the CMS login is in its instruction");
    // said again: asked of you, as the backend's login
    w.setCell(id, j.stepProp("testing", "look"), missing);
    runs.get(st.stepStates(id)["testing.look"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "waiting");
    assert.equal(st.stepStates(id)["testing.look"]?.login?.kind, "backend");
    // you start it again; being started it shows so (not as if nothing happened)
    const starts = (globalThis as { __zeffStepStarts?: Set<string> }).__zeffStepStarts!;
    starts.add(`${id}:testing.look`);
    const view = st.stageView(id, dbId, "Testing")!.steps[0];
    starts.delete(`${id}:testing.look`);
    assert.equal(view.s, "running");
    assert.match(view.note ?? "", /^Starting/);
    await st.stepAction(id, "testing.look", "retry");
    for (let i = 0; i < 1000 && calls.instructions.length < 3; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.instructions.length, 3);
    // then the kept login said to be wrong (the QA browser lost its sign-in — Zeff restarted): run again with it, not asked of you
    w.setCell(id, j.stepProp("testing", "look"), `Zugang falsch: backend ${front}typo3/login\n\nUrteil: BLOCKIERT`);
    runs.get(st.stepStates(id)["testing.look"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "open", "wrong, but kept: runs again");
    assert.match(st.stepStates(id)["testing.look"]?.note ?? "", /kept for the project/);
  } finally {
    j.useJobDeps(undefined);
    server.closeAllConnections();
    server.close();
  }
});

test("a merge request's review in Testing finds the test system of its merge request's project — its ticket names no repo", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const { saveRepo } = await import("@/lib/repos");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const envs = await import("@/lib/repo-environments");
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>Suche v3</html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  // (the repo knows its GitLab project, not the ticket's key or board)
  const repo = saveRepo({ name: "review-site", path: dir, gitlabProject: "web/review-site", boards: [], tickets: [], instructions: "", delivery: "mr" });
  envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url }, undefined);
  const dbId = j.createJobsDatabase(null, "Reviews");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, after: [{ id: "testing", name: "Testing", steps: [{ id: "up", kind: "reachable", name: "Auf Test deployt", expect: "Suche v3" }] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps } = fakeDeps();
  j.useJobDeps(deps);
  // (GitLab not read here — its merge request's state is no part of this)
  const env = process.env.NODE_ENV;
  (process.env as Record<string, string>).NODE_ENV = "test";
  try {
    const id = j.addJob(dbId, { title: "Review !7", instruction: "x" });
    w.setCell(id, j.JOB.review, JSON.stringify({ host: "gitlab", url: "https://gitlab.example/web/review-site/-/merge_requests/7", project: "web/review-site", iid: 7, title: "Resolve ZZ-77 search", source: "feature/zz-77" }));
    w.setCell(id, "ticketkey", "ZZ-77");
    j.setState(id, "Testing");
    for (let i = 0; i < 1000 && st.stepStates(id)["testing.up"]?.s !== "done"; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(st.stepStates(id)["testing.up"]?.s, "done", st.stepStates(id)["testing.up"]?.note);
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = env;
    j.useJobDeps(undefined);
    server.closeAllConnections();
    server.close();
  }
});

test("a test system whose backend has its own address and basic auth: an agent is told each with its own login; without its own, the frontend's", async () => {
  const envs = await import("@/lib/repo-environments");
  const st = await import("@/plugins/workspace/after-stages");
  const { saveRepo } = await import("@/lib/repos");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "split-test", path: dir, gitlabProject: null, boards: [], tickets: ["SPL-1"], instructions: "", delivery: "mr" } as never);
  envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url: "https://www.test.example", user: "front", backend: "https://red.test.example" }, "f,1");
  let a = envs.environmentAccess(repo.id)!;
  assert.deepEqual(a.backend, { url: "https://red.test.example", user: "front", password: "f,1" }, "no own login: the frontend's");
  envs.saveEnvironment(repo.id, { id: "test", kind: "test", label: "Test", url: "https://www.test.example", user: "front", backend: "https://red.test.example", backendUser: "back" }, undefined, "b/2");
  a = envs.environmentAccess(repo.id)!;
  assert.equal(a.password, "f,1", "the frontend's kept");
  assert.deepEqual(a.backend, { url: "https://red.test.example", user: "back", password: "b/2" });
  assert.equal(envs.listEnvironments(repo.id)[0].hasBackendPassword, true);
  const lines = st.testSystemLines(a).join("\n");
  assert.match(lines, /Frontend\): https:\/\/www\.test\.example .*\n.*„front“, Passwort „f,1“/);
  assert.match(lines, /E2E-\/Systemtests.*dieser Adresse als Basis-URL/, "the frontend: where the pages are looked at and the end-to-end tests run");
  assert.match(lines, /NUR im Backend legst du die Testinhalte an/, "the backend: where the content is made");
  assert.match(lines, /Diese Adressen gelten/);
  assert.match(lines, /ZEFF_TEST_USER \/ ZEFF_TEST_PASSWORD/, "the logins are in the agent's environment — nothing to search for");
  const cms = { url: "https://red.test.example/typo3/", user: "redakteur", password: "t3" };
  assert.match(st.testSystemLines(a, cms).join("\n"), /Anmeldung im CMS.*„redakteur“.*ZEFF_CMS_USER/);
  assert.deepEqual(st.testEnvOf(a, cms), { ZEFF_TEST_URL: "https://www.test.example", ZEFF_TEST_USER: "front", ZEFF_TEST_PASSWORD: "f,1", ZEFF_BACKEND_URL: "https://red.test.example", ZEFF_BACKEND_USER: "back", ZEFF_BACKEND_PASSWORD: "b/2", ZEFF_CMS_URL: cms.url, ZEFF_CMS_USER: "redakteur", ZEFF_CMS_PASSWORD: "t3" });
  const { setTodoEnv, todoEnv } = await import("@/lib/work/todo-env");
  setTodoEnv("acc", 7, st.testEnvOf(a, null));
  assert.equal(todoEnv("acc", 7).ZEFF_BACKEND_PASSWORD, "b/2");
  assert.deepEqual(todoEnv("acc", 8), {}, "only that todo's worker");
  assert.match(lines, /Backend \(CMS\).*https:\/\/red\.test\.example .*\n.*„back“, Passwort „b\/2“.*https:\/\/back:b%2F2@red\.test\.example/);
  assert.doesNotMatch(lines, /front:f%2C1@red/, "the frontend's login never on the backend");
});

test("a project's environments from its settings: the flow keeps address and user — never a password (it would stand in the run); the Secrets page asks for it", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const { WORK_FLOW_ACTIONS } = await import("@/plugins/work/flow-actions");
  const { secrets } = await import("@/plugins/work/secrets");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "envs", path: dir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  const ctx = { flow: "t", runId: null, dryRun: false, perms: { api: true }, web: async () => new URL("http://x"), canWrite: () => {}, may: () => {}, log: () => {} } as never;
  const save = WORK_FLOW_ACTIONS.find((a) => a.name === "work.repo-env-save")!;
  const r = (await save.run({ repo: repo.id, kind: "test", label: "Test", url: "https://anna:geheim@test.example.org/", user: "", cms: "TYPO3" }, ctx)) as { env: { id: string; user: string; hasPassword: boolean; url: string } };
  assert.equal(r.env.user, "anna", "the user out of the address");
  assert.equal(r.env.hasPassword, false, "the password in the address isn't kept");
  assert.equal(r.env.url, "https://test.example.org");
  const row = secrets().find((s) => s.name === envs.secretName(repo.id, r.env.id));
  assert.ok(row, "the Secrets page has a line for its password");
  assert.match(row!.label, /envs/);
  await WORK_FLOW_ACTIONS.find((a) => a.name === "work.repo-env-delete")!.run({ repo: repo.id, id: r.env.id }, ctx);
  assert.equal(envs.listEnvironments(repo.id).length, 0);
});

test("an environment's other logins (the CMS backend's …): kept one by one, the password in the Secrets store — kept when the environment changes, gone with it", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const { getSecret } = await import("@/lib/secrets/store");
  const { secrets } = await import("@/plugins/work/secrets");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "logins", path: dir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  const env = envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url: "https://test.example.org", user: "basic" }, "b1");
  const v = envs.saveEnvironmentLogin(repo.id, env.id, { kind: "backend", label: "TYPO3", url: "/typo3", user: "redakteur" }, "r1");
  assert.equal(v.logins.length, 1);
  assert.equal(v.logins[0].url, "https://test.example.org/typo3", "its address against the environment's");
  assert.equal(v.logins[0].hasPassword, true);
  assert.equal(JSON.stringify(v).includes("r1"), false, "a page never sees the password");
  assert.equal(getSecret(envs.loginSecretName(repo.id, env.id, v.logins[0].id)), "r1");
  // (the environment changed: its logins stay)
  envs.saveEnvironment(repo.id, { id: env.id, kind: "test", label: "Test", url: "https://test.example.org", user: "basic" });
  const agent = envs.environmentLogins(repo.id, env.id);
  assert.deepEqual(agent.map((l) => [l.kind, l.user, l.password]), [["backend", "redakteur", "r1"]], "the agent gets it with its password");
  assert.ok(secrets().some((s) => s.name === envs.loginSecretName(repo.id, env.id, v.logins[0].id)), "the Secrets page has a line for it");
  assert.ok(secrets().some((s) => s.name === "GITHUB_TOKEN"), "and one for GitHub");
  envs.deleteEnvironment(repo.id, env.id);
  assert.equal(getSecret(envs.loginSecretName(repo.id, env.id, v.logins[0].id)), "", "gone with its environment");
});

test("a login from the knowledge: the knowledge's lines read, each login tried against the address — what works offered without its password, taken into the project's environment", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const { getSecret } = await import("@/lib/secrets/store");
  const kl = await import("@/plugins/knowledge/env-logins");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "kl", path: dir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  const url = "https://test.kl.example.org";
  kl.useLoginDeps({
    sources: async () => ({
      accesses: [{ system: "Test", url: "https://test.kl.example.org", kind: "basic-auth", user: "gast", password: "geheim1", note: "", pageId: "p1", title: "Testsysteme", pageUrl: "https://wiki/p1" }],
      pages: [{ id: "p1", title: "Testsysteme", url: "https://wiki/p1", host: true, lines: ["Alt: https://alt:falsch@test.kl.example.org/"] }],
    }),
    status: async (_u, login) => (!login ? 401 : login.user === "gast" && login.password === "geheim1" ? 200 : 401),
  });
  try {
    const s = await kl.findLogins(url, repo.id);
    assert.deepEqual(s.found.map((f) => [f.user, f.works]), [["gast", true]], "what the compile extracted, tried: only what opens it is offered");
    assert.deepEqual(kl.loginsByPattern([{ title: "x", url: "", lines: ["Credentials:", "anna / a/b%c{d)", "Zugang (bob:geh!m)", "User: carl", "PW: 1,2"] }], "h").map((p) => [p.user, p.password]), [["anna", "a/b%c{d)"], ["bob", "geh!m"], ["carl", "1,2"]], "the usual ways a page writes a login, read without the AI");
    assert.doesNotMatch(JSON.stringify(s), /geheim1|falsch/, "no password leaves the server");
    const env = kl.useFoundLogin(s.found[0].token, repo.id);
    assert.equal(env.user, "gast");
    assert.equal(env.hasPassword, true);
    assert.equal(getSecret(envs.secretName(repo.id, env.id)), "geheim1");
    assert.throws(() => kl.useFoundLogin(s.found[0].token, repo.id), /no longer held/, "a token is taken once");
  } finally {
    kl.useLoginDeps();
  }
});

test("every login asked for is looked for in the knowledge: the backend's basic auth tried and kept as the backend's, the CMS login found (not tried) and kept as a login — the rest of the environment untouched", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const { getSecret } = await import("@/lib/secrets/store");
  const kl = await import("@/plugins/knowledge/env-logins");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "kl2", path: dir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  const front = "https://www.kl2.example.org";
  const back = "https://red.kl2.example.org/typo3/";
  const env0 = envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url: front, user: "vorn", backend: back, cms: "TYPO3", notes: "n" }, "v1");
  kl.useLoginDeps({
    sources: async () => ({
      accesses: [
        { system: "Red", url: "https://red.kl2.example.org", kind: "basic-auth", user: "hinten", password: "h1", note: "", pageId: "p1", title: "Zugänge", pageUrl: "https://wiki/p1" },
        { system: "TYPO3", url: "https://red.kl2.example.org/typo3", kind: "backend", user: "redakteur", password: "t3", note: "", pageId: "p1", title: "Zugänge", pageUrl: "https://wiki/p1" },
      ],
      pages: [],
    }),
    status: async (_u, login) => (!login ? 401 : login.user === "hinten" && login.password === "h1" ? 200 : 401),
  });
  try {
    // the backend's basic auth: tried against its address, kept as the backend's — the frontend's stays
    const b = await kl.findLogins(back, repo.id);
    assert.deepEqual(b.found.map((f) => [f.user, f.works]), [["hinten", true]]);
    let env = kl.useFoundLogin(b.found[0].token, repo.id, env0.id, { basic: "backend" });
    assert.deepEqual([env.user, env.backendUser, env.backend, env.cms, env.notes, env.hasBackendPassword], ["vorn", "hinten", back, "TYPO3", "n", true]);
    assert.equal(getSecret(envs.secretName(repo.id, env.id)), "v1", "the frontend's password untouched");
    assert.equal(getSecret(envs.backendSecretName(repo.id, env.id)), "h1");
    // the CMS login: not a basic auth — found, not tried, kept as the environment's backend login
    const f = await kl.findLogins(back, repo.id, { mode: "form" });
    assert.deepEqual(f.found.map((x) => [x.user, x.works]), [["redakteur", null]]);
    assert.doesNotMatch(JSON.stringify(f), /t3"|h1/, "no password leaves the server");
    env = kl.useFoundLogin(f.found[0].token, repo.id, env.id, { login: { kind: "backend", label: "TYPO3", url: back } });
    assert.deepEqual(env.logins.map((l) => [l.kind, l.user, l.url, l.hasPassword]), [["backend", "redakteur", back, true]]);
    // a short form (only address and login) keeps the backend, its login, the CMS
    env = envs.saveEnvironment(repo.id, { id: env.id, kind: "test", url: front, user: "vorn2" });
    assert.deepEqual([env.user, env.backend, env.backendUser, env.cms, env.logins.length], ["vorn2", back, "hinten", "TYPO3", 1]);
  } finally {
    kl.useLoginDeps();
  }
});

test("a step for a situation: a Jira draft only when the check failed — its findings at once, whom to ping offered; it doesn't hold the stage up and goes when the check runs again", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const dbId = j.createJobsDatabase(null, "Befunde");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [
    { id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Schau es dir an." },
    { id: "findings", kind: "jira-draft", name: "Befunde in Jira", if: "look failed" },
    { id: "guide", kind: "jira-draft", name: "Testanleitung in Jira" },
    { id: "done", kind: "manual", name: "Getestet" },
  ] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps, runs, calls } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Facetten", instruction: "x" });
    w.setCell(id, "ticketkey", "SIT-7");
    j.setState(id, "Testing");
    await tick(() => calls.instructions.length === 1);
    const view = () => st.stageView(id, dbId, "Testing")!.steps.find((s) => s.key === "testing.findings")!;
    assert.equal(st.stepStates(id)["testing.findings"], undefined, "not its situation: it doesn't start");
    assert.match(view().note ?? "", /Only when “Auf Test prüfen” failed/);
    assert.equal(view().situation, true);

    // the check fails: the draft is written from its findings at once — no agent
    w.setCell(id, j.stepProp("testing", "look"), "## Befunde\n- Der Filter „Rede“ zeigt nichts.\n\nUrteil: ÄNDERUNGEN NÖTIG");
    runs.get(st.stepStates(id)["testing.look"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "failed");
    await tick(() => st.stepStates(id)["testing.findings"]?.s === "waiting");
    assert.ok(!calls.instructions.some((x) => /Befunde in Jira/.test(x)), "no agent for it");
    const draft = String(w.getPage(id)!.props[j.stepProp("testing", "findings")]);
    assert.match(draft, /^\*Auf Test prüfen: Änderungen nötig\*[\s\S]*Der Filter „Rede“ zeigt nichts\./);
    assert.doesNotMatch(draft, /Urteil/);
    const { getTodo } = await import("@/lib/todos/store");
    const todo = getTodo(st.stepStates(id)["testing.findings"]!.todo!)!;
    assert.equal(todo.ops[0].type, "jira-report");
    assert.ok(Array.isArray(view().people), "whom to ping: offered on the card");
    assert.equal(st.stepStates(id)["testing.done"], undefined, "the stage still stops at the failed check");

    // the check runs again: the situation is over — its draft goes
    await st.stepAction(id, "testing.look", "retry");
    await tick(() => calls.instructions.length === 2);
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.findings"], undefined);
    assert.match(calls.instructions[1], /ticketComment/, "the check is told to write its findings for people as well");
    // … and fails again, with its findings written for people: that is the draft, not its report
    w.setCell(id, j.stepProp("testing", "look"), "## Erledigt\n- browser_find \"Rede\": kein Treffer\n\nUrteil: ÄNDERUNGEN NÖTIG");
    const again = runs.get(st.stepStates(id)["testing.look"]!.run!)!;
    again.result = JSON.stringify({ outcome: "partial", summary: "x", verdict: "changes", ticketComment: "Fast fertig, eins fehlt noch:\n- Der Filter „Rede“ zeigt nichts." });
    again.status = "done";
    await j.settleJobs(deps);
    await tick(() => st.stepStates(id)["testing.findings"]?.s === "waiting");
    assert.equal(String(w.getPage(id)!.props[j.stepProp("testing", "findings")]), "Fast fertig, eins fehlt noch:\n- Der Filter „Rede“ zeigt nichts.");
    await st.stepAction(id, "testing.look", "retry");
    await tick(() => calls.instructions.length === 3);
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.findings"], undefined);
    // … and passes: the stage goes on past the draft — a situation's step never holds it up; the passing draft says it was approved
    const shots = (await import("@/plugins/workspace/job-shots")).newShotsDir(id);
    (await import("node:fs")).writeFileSync((await import("node:path")).join(shots, "01-seite.png"), "png");
    w.setCell(id, j.stepProp("testing", "look"), "Alles da.\nTestlink: https://test.example.org/suche\n\nUrteil: FREIGEGEBEN");
    runs.get(st.stepStates(id)["testing.look"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "done");
    await tick(() => st.stepStates(id)["testing.guide"]?.s === "waiting");
    assert.match(String(w.getPage(id)!.props[j.stepProp("testing", "guide")]), /^✅ \*Auf Test prüfen: freigegeben\*\n\n\*Bereit zum Testen auf dem Testsystem\.\*[\s\S]*Testseite: \[https:\/\/test\.example\.org\/suche\]/);
    assert.equal(st.stepStates(id)["testing.findings"], undefined);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a merge request's review in a stage: its Jira draft is on the card as an implementer's job has it — the ticket its branch names", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const dbId = j.createJobsDatabase(null, "Review-Befunde");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [
    { id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Schau es dir an." },
    { id: "findings", kind: "jira-draft", name: "Befunde in Jira", if: "look failed" },
    { id: "done", kind: "manual", name: "Getestet" },
  ] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Review !52", instruction: "x" });
    w.setCell(id, j.JOB.review, JSON.stringify({ host: "gitlab", url: "https://gitlab.example/web/site/-/merge_requests/52", project: "web/site", iid: 52, title: "Suche", source: "feature/REV-8-suche" }));
    w.setCell(id, "ticketkey", "REV-8");
    // (its check on the test system failed — as the job on the board had it)
    w.setCell(id, j.stepProp("testing", "look"), "## Befunde\n- Enter sucht nicht.\n\nUrteil: ÄNDERUNGEN NÖTIG");
    w.setCell(id, j.JOB.steps, JSON.stringify({ "testing.look": { s: "failed", at: new Date().toISOString(), note: "Befunde" } }));
    j.setState(id, "Testing");
    await j.settleJobs(deps);
    await tick(() => st.stepStates(id)["testing.findings"]?.s === "waiting");
    const panel = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id];
    assert.equal(panel.jira?.ticket, "REV-8");
    assert.match(panel.jira?.draft?.body ?? "", /Enter sucht nicht/);
    assert.ok(panel.delivery?.ops.some((o) => o.type === "jira-report"), "the draft's step on the delivery — what the card's Post button sends");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a check started anew by you (Again) checks again: its last report is background only — not built on, nothing of it taken over", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const dbId = j.createJobsDatabase(null, "Nochmal");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [
    { id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Schau es dir an." },
    { id: "done", kind: "manual", name: "Getestet" },
  ] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps, runs, calls } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Suche", instruction: "x" });
    w.setCell(id, "ticketkey", "AGN-3");
    j.setState(id, "Testing");
    await tick(() => calls.instructions.length === 1);
    w.setCell(id, j.stepProp("testing", "look"), "## Befunde\n- Enter im Suchfeld sucht nicht.\n\nUrteil: ÄNDERUNGEN NÖTIG");
    runs.get(st.stepStates(id)["testing.look"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.look"]?.s, "failed");

    await st.stepAction(id, "testing.look", "retry");
    await tick(() => calls.instructions.length === 2);
    const again = calls.instructions[1];
    assert.match(again, /beim letzten Mal gemacht hat \(sein Bericht — der Nutzer hat den Schritt neu gestartet\)/);
    assert.match(again, /leg es nicht noch einmal an/, "what it made stays");
    assert.match(again, /Übernimm keinen Befund und kein Urteil ungeprüft/);
    assert.match(again, /Enter im Suchfeld sucht nicht/, "the last report is there, as background");
    assert.doesNotMatch(again, /darauf baust du auf/);
    assert.equal(st.stepStates(id)["testing.look"]?.again, undefined, "running now — the mark is gone with the start");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("the rail shows a step's end as its panel does: a failed check ✗ (where the stage stands), a dismissed draft skipped — not at work, not done", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const dbId = j.createJobsDatabase(null, "Schiene");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [
    { id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Schau es dir an." },
    { id: "findings", kind: "jira-draft", name: "Befunde in Jira", if: "look failed" },
    { id: "done", kind: "manual", name: "Getestet" },
  ] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Schiene", instruction: "x" });
    const at = new Date().toISOString();
    w.setCell(id, j.JOB.steps, JSON.stringify({ "testing.look": { s: "failed", at }, "testing.findings": { s: "skipped", at, note: "Dismissed — not posted." } }));
    j.setState(id, "Testing");
    const { ticketWorkbench } = await import("@/plugins/workspace/ticket-workbench");
    const testing = (await ticketWorkbench(id)).groups.find((g) => g.name === "Testing")!;
    assert.deepEqual(testing.steps.map((s) => [s.name, s.state, s.ended ?? ""]), [
      ["Auf Test prüfen", "now", "failed"],
      ["Befunde in Jira", "done", "skipped"],
      ["Getestet", "next", ""],
    ]);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("Again with your words: told for that run — and a step pointed at the wrong system sets up nothing: the card flags it with the test system to put right", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>Portal</html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "agn-portal", path: dir, gitlabProject: null, boards: [], tickets: ["AGN-77"], instructions: "", delivery: "mr" });
  envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url });
  const dbId = j.createJobsDatabase(null, "Falsch");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [{ id: "content", kind: "agent", name: "Inhalte anlegen", instruction: "Leg die Testinhalte an." }] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps, runs, calls } = fakeDeps();
  // (this job's own step — a job of an earlier test may still be asked)
  const mine = () => calls.instructions.filter((x) => x.includes("Deine Aufgabe: Inhalte anlegen"));
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Suche", instruction: "x" });
    w.setCell(id, "ticketkey", "AGN-77");
    j.setState(id, "Testing");
    for (let n = 0; n < 1000 && mine().length < 1; n++) await new Promise((r) => setTimeout(r, 10));
    // every run on a test system checks first that it is the right one
    assert.match(mine()[0], /Erst prüfen: das richtige System\?/);
    assert.match(mine()[0], /Falsches System: <warum/);
    w.setCell(id, j.stepProp("testing", "content"), "Urteil: BLOCKIERT");
    runs.get(st.stepStates(id)["testing.content"]!.run!)!.status = "done";
    await j.settleJobs(deps);

    // Again, with your words for that run
    await st.stepAction(id, "testing.content", "retry", { instruction: "Richte die Suchseite mit allen Index-Einstellungen ein." });
    for (let n = 0; n < 1000 && mine().length < 2; n++) await new Promise((r) => setTimeout(r, 10));
    assert.match(mine()[1], /Zusätzlich für diesen Lauf \(vom Nutzer — geht vor\)\nRichte die Suchseite mit allen Index-Einstellungen ein\./);

    // it finds itself on the wrong system: nothing set up — flagged, the test system's addresses offered to put right
    w.setCell(id, j.stepProp("testing", "content"), "Falsches System: das ist Plattform 1, das Ticket ist für Plattform 2.\n\nUrteil: BLOCKIERT");
    runs.get(st.stepStates(id)["testing.content"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    const s = st.stepStates(id)["testing.content"]!;
    assert.equal(s.s, "waiting");
    assert.match(s.note ?? "", /Wrong system — nothing was set up: das ist Plattform 1, das Ticket ist für Plattform 2\./);
    assert.equal(s.login?.kind, "all");
    assert.equal(s.login?.repo, repo.id);

    // the system put right, the step again — without new words: yours still stand (until it is done); through a stop for its logins too
    await st.stepAction(id, "testing.content", "retry");
    for (let n = 0; n < 1000 && mine().length < 3; n++) await new Promise((r) => setTimeout(r, 10));
    assert.match(mine()[2], /Zusätzlich für diesen Lauf \(vom Nutzer — geht vor\)\nRichte die Suchseite mit allen Index-Einstellungen ein\./);
    await st.stepAction(id, "testing.content", "logins");
    assert.equal(st.stepStates(id)["testing.content"]!.s, "waiting");
    await st.stepAction(id, "testing.content", "retry");
    for (let n = 0; n < 1000 && mine().length < 4; n++) await new Promise((r) => setTimeout(r, 10));
    assert.match(mine()[3], /Richte die Suchseite mit allen Index-Einstellungen ein\./);
    // new words replace them
    await st.stepAction(id, "testing.content", "logins");
    await st.stepAction(id, "testing.content", "retry", { instruction: "Nur die Speicherordner." });
    for (let n = 0; n < 1000 && mine().length < 5; n++) await new Promise((r) => setTimeout(r, 10));
    assert.match(mine()[4], /Nur die Speicherordner\./);
    assert.doesNotMatch(mine()[4], /Index-Einstellungen/);
  } finally {
    j.useJobDeps(undefined);
    server.close();
  }
});

test("a step that ended with ✗ continued by you (Continue anyway): done with its gaps — the next step runs and is told them as known gaps", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const dbId = j.createJobsDatabase(null, "Trotzdem");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [
    { id: "setup", kind: "agent", name: "Einrichten", instruction: "Richte es ein." },
    { id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Prüf es." },
  ] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps, runs, calls } = fakeDeps();
  const mine = () => calls.instructions.filter((x) => x.includes("Deine Aufgabe: Einrichten") || x.includes("Deine Aufgabe: Auf Test prüfen"));
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Liste", instruction: "x" });
    w.setCell(id, "ticketkey", "AGN-91");
    j.setState(id, "Testing");
    for (let n = 0; n < 1000 && mine().length < 1; n++) await new Promise((r) => setTimeout(r, 10));
    w.setCell(id, j.stepProp("testing", "setup"), "## Erledigt\n- Liste angelegt\n## Offen\n- Die schönen Adressen gehen nicht (Code).\n\nUrteil: ÄNDERUNGEN NÖTIG");
    runs.get(st.stepStates(id)["testing.setup"]!.run!)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.setup"]?.s, "failed");
    await assert.rejects(() => st.stepAction(id, "testing.look", "accept"), /Only a step that ended with ✗/);

    const said = await st.stepAction(id, "testing.setup", "accept");
    assert.match(String(said), /Continued/);
    const s = st.stepStates(id)["testing.setup"]!;
    assert.equal(s.s, "done");
    assert.equal(s.accepted, true);
    for (let n = 0; n < 1000 && mine().length < 2; n++) await new Promise((r) => setTimeout(r, 10));
    const next = mine()[1];
    assert.match(next, /Deine Aufgabe: Auf Test prüfen/, "the next step runs");
    assert.match(next, /#### Einrichten \(endete mit ✗ — vom Nutzer trotzdem fortgesetzt: seine offenen Punkte sind bekannte Lücken/);
    assert.match(next, /Die schönen Adressen gehen nicht/, "its report goes along");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a check that finds something not set up on the test system sends it back to the step that sets things up — then checks again; not counted against the change, at most three rounds", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const dbId = j.createJobsDatabase(null, "Zurück");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [
    { id: "setup", kind: "agent", name: "Einrichten", instruction: "Richte es ein." },
    { id: "look", kind: "agent", name: "Auf Test prüfen", instruction: "Prüf es." },
  ] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps, runs, calls } = fakeDeps();
  const setups = () => calls.instructions.filter((x) => x.includes("Deine Aufgabe: Einrichten"));
  const looks = () => calls.instructions.filter((x) => x.includes("Deine Aufgabe: Auf Test prüfen"));
  const finish = async (key: string, report: string) => {
    w.setCell(id, j.stepProp("testing", key), report);
    runs.get(st.stepStates(id)[`testing.${key}`]!.run!)!.status = "done";
    await j.settleJobs(deps);
  };
  const wait = async (f: () => boolean) => {
    for (let n = 0; n < 1000 && !f(); n++) await new Promise((r) => setTimeout(r, 10));
  };
  j.useJobDeps(deps);
  let id = 0;
  try {
    id = j.addJob(dbId, { title: "Liste mit Treffern", instruction: "x" });
    w.setCell(id, "ticketkey", "AGN-92");
    j.setState(id, "Testing");
    await wait(() => setups().length >= 1);
    await finish("setup", "Liste angelegt.\n\nUrteil: FREIGEGEBEN");
    await wait(() => looks().length >= 1);
    // the check is told to look at the setup before it finds against the change
    assert.match(looks()[0], /### Liegt es an der Einrichtung\?/);
    assert.match(looks()[0], /Zeff schickt diese Punkte an „Einrichten“ zurück/);
    assert.doesNotMatch(setups()[0], /Liegt es an der Einrichtung\?/, "not the setting-up step itself");
    // the setting-up step plans with a proof per point, does it, proves it; the check reads its checklist
    assert.match(setups()[0], /### So gehst du vor: Plan → Ausführen → Nachweisen/);
    assert.match(setups()[0], /Urteil FREIGEGEBEN nur, wenn jeder Nachweis erbracht ist/);
    assert.doesNotMatch(looks()[0], /Plan → Ausführen → Nachweisen/, "nothing checks after the check");
    assert.match(looks()[0], /Die Checkliste von „Einrichten“ steht oben in seinem Bericht/);

    // it finds a setting missing: back to the setup, with what is missing as its words — not failed, no findings
    for (let round = 1; round <= 3; round++) {
      await finish("look", "## Offen\n- Einrichtung fehlt: Detailseite für Interviews in den Einstellungen (detailPid) — laut README Abschnitt 4\n\nUrteil: BLOCKIERT");
      const s = st.stepStates(id)["testing.setup"]!;
      assert.equal(s.backs, round);
      assert.equal(st.stepStates(id)["testing.look"], undefined, "the check starts over after the setup");
      await wait(() => setups().length >= round + 1);
      assert.match(setups()[round], /Zurück aus „Auf Test prüfen“ \(Runde \d von 3\)[\s\S]*Detailseite für Interviews in den Einstellungen/);
      await finish("setup", "Detailseite gesetzt.\n\nUrteil: FREIGEGEBEN");
      await wait(() => looks().length >= round + 1);
    }
    // a fourth time: its findings stand
    await finish("look", "- Einrichtung fehlt: noch immer die Detailseite\n\nUrteil: BLOCKIERT");
    assert.equal(st.stepStates(id)["testing.look"]?.s, "failed");
    assert.equal(st.stepStates(id)["testing.setup"]?.backs, 3);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a step whose AI was refused something by a safety check asks you to approve it — then runs again with it allowed, doing only what is left", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const st = await import("@/plugins/workspace/after-stages");
  const dbId = j.createJobsDatabase(null, "Freigabe");
  j.ensureJobStates(dbId, { review: true });
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), after: [{ id: "testing", name: "Testing", steps: [{ id: "setup", kind: "agent", name: "Einrichten", instruction: "Richte es ein." }] }] } });
  j.ensureJobStates(dbId, { review: true });
  const { deps, runs, calls } = fakeDeps();
  const setups = () => calls.instructions.filter((x) => x.includes("Deine Aufgabe: Einrichten"));
  const wait = async (f: () => boolean) => {
    for (let n = 0; n < 1000 && !f(); n++) await new Promise((r) => setTimeout(r, 10));
  };
  j.useJobDeps(deps);
  let id = 0;
  try {
    id = j.addJob(dbId, { title: "Detailseiten", instruction: "x" });
    w.setCell(id, "ticketkey", "AGN-93");
    j.setState(id, "Testing");
    await wait(() => setups().length >= 1);
    // every worker is told what to do when something is refused
    assert.match(setups()[0], /### Wenn eine Aktion blockiert wird/);
    assert.match(setups()[0], /Ergebnisfeld `blocked`/);
    // refused something while it still works: the card asks at once, the worker isn't stopped
    const live = runs.get(st.stepStates(id)["testing.setup"]!.run!)!;
    live.result = JSON.stringify({ outcome: "partial", summary: "x", blocked: [{ tool: "mcp__browser__browser_click", action: "Seite 860 speichern", why: "" }] });
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.setup"]?.s, "running");
    assert.equal(st.stepStates(id)["testing.setup"]?.approve?.length, 1);
    // its live session asks for a permission: the card asks you, your answer reaches the session
    const runId = st.stepStates(id)["testing.setup"]!.run!;
    const answered: unknown[] = [];
    let asks = [{ requestId: "r1", tool: "mcp__typo3__typo3_clear_cache", input: { page: 35 }, description: null, reason: null, suggestions: [], at: "" }];
    const { registerLiveDriver } = await import("@/lib/work/live-driver");
    registerLiveDriver({
      provider: "test-asks",
      has: (r: number) => r === runId,
      view: (r: number) => (r === runId ? { live: {}, session: { asks } } : undefined),
      answer: async (_r: number, requestId: string, a: unknown) => {
        answered.push([requestId, a]);
        asks = [];
      },
    } as unknown as Parameters<typeof registerLiveDriver>[0]);
    await j.settleJobs(deps);
    assert.deepEqual(st.stepStates(id)["testing.setup"]?.perm?.map((p) => p.requestId), ["r1"]);
    assert.match(st.stepStates(id)["testing.setup"]!.perm![0].text, /typo3_clear_cache/);
    await st.stepAction(id, "testing.setup", "allow", { requestId: "r1" });
    assert.equal((answered[0] as [string, { behavior: string }])[1].behavior, "allow");
    assert.deepEqual(st.stepStates(id)["testing.setup"]?.perm, []);
    await assert.rejects(() => st.stepAction(id, "testing.setup", "allow", { requestId: "r1" }), /isn't open any more/);
    // it ends — refused four page changes, named in its result
    w.setCell(id, j.stepProp("testing", "setup"), "Konfiguration steht.\n\n## Offen\n- 4 Seiten sichtbar schalten (blockiert)\n\nUrteil: BLOCKIERT");
    const run = runs.get(st.stepStates(id)["testing.setup"]!.run!)!;
    run.result = JSON.stringify({ outcome: "partial", summary: "x", blocked: [{ tool: "mcp__browser__browser_click", action: "Seiten 860, 863, 866, 869: „Page visible“ setzen und speichern", why: "classifier: contradicts the task" }] });
    run.status = "done";
    await j.settleJobs(deps);
    const s = st.stepStates(id)["testing.setup"]!;
    assert.equal(s.s, "waiting", "not failed: it waits for you");
    assert.deepEqual(s.approve?.map((b) => [b.tool, b.action.includes("860")]), [["mcp__browser__browser_click", true]]);
    // approved by you: it runs again, the tool allowed, the words in its task, its last report as what to build on
    await st.stepAction(id, "testing.setup", "approve");
    await wait(() => setups().length >= 2);
    assert.match(setups()[1], /Der Nutzer hat diese Aktionen ausdrücklich freigegeben[\s\S]*Seiten 860, 863, 866, 869/);
    assert.match(setups()[1], /### Inkrementell: nur den Rest/);
    assert.deepEqual(calls.approved.at(-1), ["mcp__browser__browser_click"]);
    assert.equal(st.stepStates(id)["testing.setup"]?.approved?.length, 1);
    // refused again on the same tool: not asked again — its report stands
    const again = runs.get(st.stepStates(id)["testing.setup"]!.run!)!;
    w.setCell(id, j.stepProp("testing", "setup"), "Wieder blockiert.\n\nUrteil: BLOCKIERT");
    again.result = JSON.stringify({ outcome: "partial", summary: "x", blocked: [{ tool: "mcp__browser__browser_click", action: "dasselbe", why: "" }] });
    again.status = "done";
    await j.settleJobs(deps);
    assert.equal(st.stepStates(id)["testing.setup"]?.s, "failed");
    await assert.rejects(() => st.stepAction(id, "testing.setup", "approve"), /Nothing waits for your approval/);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("what a check says isn't set up is read from its lines and from a section of that name — and a bullet that runs over lines stays one point", async () => {
  const { missingSetupOf } = await import("@/plugins/workspace/after-stages");
  assert.deepEqual(missingSetupOf("- Einrichtung fehlt: Detailseite in den Einstellungen\n\nUrteil: BLOCKIERT"), ["Detailseite in den Einstellungen"]);
  const report = [
    "## Befunde",
    "- etwas anderes",
    "",
    "## Einrichtung fehlt (kein Befund gegen die Umsetzung)",
    "- **`/suche` (Seite 35)**: zeigt „Oops“ statt eines Suchformulars.",
    "  Kein Plugin ausgewählt.",
    "- Seite „Aktuelles“ fehlt",
    "",
    "## Ort",
    "- nicht dies",
    "",
    "Urteil: ÄNDERUNGEN NÖTIG",
  ].join("\n");
  assert.deepEqual(missingSetupOf(report), ["**`/suche` (Seite 35)**: zeigt „Oops“ statt eines Suchformulars. Kein Plugin ausgewählt.", "Seite „Aktuelles“ fehlt"]);
  assert.deepEqual(missingSetupOf("## Befunde\n- alles gut\n\nUrteil: FREIGEGEBEN"), []);
});
