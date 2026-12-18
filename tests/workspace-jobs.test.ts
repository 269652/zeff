import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * Jobs for agents: rows of a jobs database. Starting one (a click) hands it to a worker with what the job says and the hints
 * of the rules; the job goes "In Arbeit". When the worker's run has ended the job moves to "Zur Prüfung" (or "Fehlgeschlagen")
 * and the result is in the row. Nothing starts by itself. The worker system is injected here: no CLI, no cost.
 */
setupTempData();

type Run = { status: string; todoId: number; summary: string | null; error: string | null; result: string | null };
// (Run and todo numbers run on across the tests: a job of an earlier test must not find a later test's run.)
let nextRun = 7;
let nextTodo = 101;
function fakeDeps() {
  const runs = new Map<number, Run>();
  const calls = { todos: [] as string[], instructions: [] as string[], closed: [] as number[] };
  const deps = {
    addTodo: (v: { ticket: string; text: string }) => (calls.todos.push(v.text), { id: nextTodo++ }),
    dispatch: (todoId: number, v: { instruction: string }) => {
      calls.instructions.push(v.instruction);
      const id = nextRun++;
      runs.set(id, { status: "running", todoId, summary: null, error: null, result: null });
      return { id };
    },
    run: (id: number) => runs.get(id),
    closeTodo: (id: number) => void calls.closed.push(id),
  };
  return { deps, runs, calls };
}

test("a job is started by a click: instruction with the rules' hints, state 'In Arbeit', the worker on it", async () => {
  const w = await import("@/plugins/workspace/store");
  const { createJobsDatabase, addJob, dispatchJob, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const { createRulesDatabase, addRule } = await import("@/plugins/workspace/rules");
  const rules = createRulesDatabase(null);
  addRule(rules, { title: "Immer Deutsch", then: "Hinweis für Agenten", target: "Schreib auf Deutsch, nüchtern.", why: "Hausstil" });
  addRule(rules, { title: "Nur für Mails", field: "Betreff", op: "enthält", value: "Rechnung", then: "Hinweis für Agenten", target: "Rechnungen nie bezahlen." });
  addRule(rules, { title: "Pausiert", then: "Hinweis für Agenten", target: "Das nicht.", paused: true });
  const jobs = createJobsDatabase(null);
  const id = addJob(jobs, { title: "Angebot zusammenfassen", instruction: "Fasse das Angebot in fünf Sätzen zusammen.", by: "Regel „Angebote“" });
  assert.equal(stateOf(id), "Eingang");

  const { deps, calls } = fakeDeps();
  const r = await dispatchJob(id, deps);
  assert.equal(stateOf(id), "In Arbeit");
  assert.equal(w.getPage(id)!.props[JOB.run], `W-${r.run}`);
  const text = calls.instructions[0];
  assert.match(text, /Angebot zusammenfassen/);
  assert.match(text, /fünf Sätzen/);
  assert.match(text, new RegExp(`workspace_update_row \\(row: ${id}\\)`), "where the result goes");
  // What the job asks for happens where it says (pages, rows in the Workspace); the field only reports it.
  assert.match(text, /workspace_create_page/, "the tools to make pages and rows are named");
  assert.match(text, /workspace_tree|workspace_search/, "how to find the place the job names");
  assert.match(text, /nicht nur/, "make it for real, don't describe it");
  assert.match(text, /kurzen Bericht/, "the result field holds a short report of what was made, not the content");
  assert.match(text, /Deeplinks/, "where to check it locally, as links");
  assert.match(text, /git checkout --detach/, "it sets up what its worktree lacks itself");
  assert.doesNotMatch(text, /Schreib dein Ergebnis mit dem MCP-Werkzeug/, "no rule that sends all content into the field");
  assert.match(text, /Schreib auf Deutsch, nüchtern\. \(Hausstil\)/, "a hint that holds for every job");
  assert.doesNotMatch(text, /Rechnungen nie bezahlen/, "a hint whose condition doesn't hold for this job");
  assert.doesNotMatch(text, /Das nicht/, "a paused rule's hint");

  await assert.rejects(() => dispatchJob(id, deps), /In Arbeit/, "a job at work isn't started again");
  assert.equal(calls.instructions.length, 1);
});

test("settling: a finished run moves the job to review with its summary, a failed one to failed with the reason", async () => {
  const w = await import("@/plugins/workspace/store");
  const { createJobsDatabase, addJob, dispatchJob, settleJobs, stateOf, setState, JOB } = await import("@/plugins/workspace/jobs");
  const jobs = createJobsDatabase(null, "Settle");
  const a = addJob(jobs, { title: "A", instruction: "a" });
  const b = addJob(jobs, { title: "B", instruction: "b" });
  const c = addJob(jobs, { title: "C", instruction: "c" });
  const { deps, runs, calls } = fakeDeps();
  const [ja, jb, jc] = [await dispatchJob(a, deps), await dispatchJob(b, deps), await dispatchJob(c, deps)];
  const [ra, rb, rc] = [ja.run, jb.run, jc.run];

  assert.equal(await settleJobs(deps), 0, "all three still running: nothing settles");

  runs.get(ra)!.status = "done";
  runs.get(ra)!.result = JSON.stringify({ summary: "Fünf Sätze.", draft: "Entwurf an Frau X" });
  runs.get(rb)!.status = "failed";
  runs.get(rb)!.error = "The run ended without a result.";
  runs.get(rc)!.status = "done";
  runs.get(rc)!.summary = "Fertig und eingetragen.";
  w.setCell(c, JOB.result, "Von dem Agenten selbst geschrieben.");
  setState(c, "Zur Prüfung"); // it moved its own job already: left as it is

  assert.equal(await settleJobs(deps), 2, "A and B settle; C was already moved by the agent");
  assert.equal(stateOf(a), "Zur Prüfung");
  assert.equal(String(w.getPage(a)!.props[JOB.result]), "Fünf Sätze.\n\nEntwurf an Frau X");
  assert.equal(stateOf(b), "Fehlgeschlagen");
  assert.match(String(w.getPage(b)!.props[JOB.result]), /without a result/);
  assert.equal(String(w.getPage(c)!.props[JOB.result]), "Von dem Agenten selbst geschrieben.", "what the agent wrote isn't overwritten");
  assert.deepEqual(calls.closed.sort(), [ja.todo, jb.todo].sort(), "the helper todos of the settled jobs are put away");

  assert.equal(await settleJobs(deps), 0, "settled once");
  // A failed job can be started again.
  await dispatchJob(b, deps);
  assert.equal(stateOf(b), "In Arbeit");
});

test("start all: only the open jobs, each once", async () => {
  const { createJobsDatabase, addJob, dispatchOpenJobs, stateOf, setState } = await import("@/plugins/workspace/jobs");
  const jobs = createJobsDatabase(null, "Alle");
  const x = addJob(jobs, { title: "X", instruction: "x" });
  const y = addJob(jobs, { title: "Y", instruction: "y" });
  addJob(jobs, { title: "Z", instruction: "z" });
  setState(y, "Fertig");
  const { deps, calls } = fakeDeps();
  const r = await dispatchOpenJobs(jobs, deps);
  assert.deepEqual([r.started, r.failed.length], [2, 0]);
  assert.equal(calls.instructions.length, 2);
  assert.equal(stateOf(x), "In Arbeit");
  assert.equal(stateOf(y), "Fertig", "a done job stays done");
  assert.deepEqual((await dispatchOpenJobs(jobs, deps)).started, 0);
});

test("with the real worker system: a queued run with the job's text, a todo for it — and the run's end settles the job", async () => {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["llm", "claude-cli", "work", "todos", "workspace"]) setInstalled(id, true);
  const { updateAppSettings } = await import("@/lib/ai");
  updateAppSettings({ aiProvider: "claude" });
  const { createRun, updateRun, getRun, getWorkSettings } = await import("@/lib/work/store");
  const { getTodo } = await import("@/lib/todos/store");
  const w = await import("@/plugins/workspace/store");
  const { createJobsDatabase, addJob, dispatchJob, settleJobs, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  // The workers are all busy: the queue starts nothing (no process, no cost).
  const base = { ticket: "BUSY-1", todoId: 9100, mode: "instruct", provider: "claude", model: null, permissionMode: null, repo: null, prompt: "busy" };
  for (let i = 0; i < getWorkSettings().parallel; i++) updateRun(createRun(base).id, { status: "running" });

  const jobs = createJobsDatabase(null, "Echt");
  const id = addJob(jobs, { title: "Rechnung prüfen", instruction: "Prüfe die Rechnung auf Rechenfehler." });
  const r = await dispatchJob(id);
  const run = getRun(r.run)!;
  assert.equal(run.status, "queued");
  assert.match(run.prompt, /Rechnung prüfen/);
  assert.match(run.prompt, /Rechenfehler/);
  assert.ok(run.prompt.includes(`workspace_update_row (row: ${id})`));
  assert.equal(getTodo(r.todo)!.text, "Rechnung prüfen");
  assert.equal(stateOf(id), "In Arbeit");
  assert.equal(await settleJobs(), 0, "still queued: nothing to take in");

  updateRun(run.id, { status: "done", summary: "Ein Rechenfehler auf Seite 2." });
  assert.equal(await settleJobs(), 1);
  assert.equal(stateOf(id), "Zur Prüfung");
  assert.equal(String(w.getPage(id)!.props[JOB.result]), "Ein Rechenfehler auf Seite 2.");
  assert.equal(getTodo(r.todo)!.status, "dismissed", "the helper todo is put away");
});

test("starting a job again: the earlier result is material on the page, not the work done — the field starts empty", async () => {
  const w = await import("@/plugins/workspace/store");
  const { docToMarkdown } = await import("@/plugins/workspace/doc");
  const { createJobsDatabase, addJob, dispatchJob, setState, JOB } = await import("@/plugins/workspace/jobs");
  const jobs = createJobsDatabase(null, "Neustart");
  const id = addJob(jobs, { title: "Seiten in Ideen anlegen", instruction: "Schreibe ein paar Seiten in Ideen." });
  w.setCell(id, JOB.result, "# Ideenpapier\n\nAcht Abschnitte über selbstentwickelnde Software.");
  setState(id, "Fehlgeschlagen");
  const { deps, calls } = fakeDeps();
  await dispatchJob(id, deps);
  assert.equal(w.getPage(id)!.props[JOB.result], undefined, "the result field starts empty: the agent has to deliver again");
  assert.match(docToMarkdown(w.getPage(id)!.content), /Früheres Ergebnis[\s\S]*Acht Abschnitte/, "the earlier result is kept on the job's page");
  const text = calls.instructions[0];
  assert.match(text, /Acht Abschnitte über selbstentwickelnde Software/, "the worker sees it, as material");
  assert.match(text, /Material — nicht die Erledigung/, "and is told it isn't the job done");
  assert.match(text, /wirklich existiert/, "it checks that what the job asks for really exists");
});

/** A jobs database whose agents take the Ready column by themselves. */
async function autoJobs() {
  const w = await import("@/plugins/workspace/store");
  const { createJobsDatabase } = await import("@/plugins/workspace/jobs");
  const jobs = createJobsDatabase(null);
  w.updateSchema(jobs, { ...w.getDatabase(jobs)!.schema, agents: { auto: true, parallel: 3, perDay: 50 } });
  return jobs;
}

test("a job is started by one taker only: a second one at the same time backs off and does not mark it failed", async () => {
  const { addJob, dispatchJob, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const w = await import("@/plugins/workspace/store");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "Einmal starten", instruction: "Tu es." });
  const { deps, calls } = fakeDeps();
  const results = await Promise.allSettled([dispatchJob(id, deps), dispatchJob(id, deps)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "one start");
  assert.equal(calls.instructions.length, 1, "the worker got it once");
  assert.equal(stateOf(id), "In Arbeit");
  assert.match(String(w.getPage(id)!.props[JOB.run]), /^W-\d+$/);
});

test("the agents taking Ready: a job another process took meanwhile stays 'In Arbeit'; a real failure says why in the result", async () => {
  const { addJob, pumpJobs, setState, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const w = await import("@/plugins/workspace/store");
  const jobs = await autoJobs();
  const taken = addJob(jobs, { title: "Schon genommen", instruction: "a" });
  const broken = addJob(jobs, { title: "Kaputt", instruction: "b" });
  setState(taken, "Ready");
  setState(broken, "Ready");
  const { deps } = fakeDeps();
  const failing = {
    ...deps,
    dispatch: (todoId: number, v: { instruction: string }) => {
      if (stateOf(taken) === "Ready") {
        // (another process dispatched it and flipped the state, then ours trips over the todo)
        setState(taken, "In Arbeit");
        w.setCell(taken, JOB.run, "W-1");
        throw new Error("T-9 is with W-1 already.");
      }
      throw new Error("The CLI is not installed.");
    },
  };
  await pumpJobs(jobs, failing);
  assert.equal(stateOf(taken), "In Arbeit", "not marked failed over the other taker's start");
  assert.equal(stateOf(broken), "Fehlgeschlagen");
  assert.match(String(w.getPage(broken)!.props[JOB.result]), /The CLI is not installed/, "the reason is in the row");
});

test("settling: a failed job whose worker is in fact still running goes back to 'In Arbeit'", async () => {
  const { addJob, settleJobs, setState, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const w = await import("@/plugins/workspace/store");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "Zu Unrecht gescheitert", instruction: "c" });
  const { deps, runs } = fakeDeps();
  runs.set(4242, { status: "running", todoId: 5, summary: null, error: null, result: null });
  w.setCell(id, JOB.run, "W-4242");
  setState(id, "Fehlgeschlagen");
  await settleJobs(deps);
  assert.equal(stateOf(id), "In Arbeit");
});

// ---- Rückfragen, the feature branch, the delivery proposed under the job ----

test("a jobs database has the Rückfrage state and the question/delivery fields — an older one is brought up to date", async () => {
  const w = await import("@/plugins/workspace/store");
  const { createJobsDatabase, ensureJobStates, stateId, JOB } = await import("@/plugins/workspace/jobs");
  const fresh = createJobsDatabase(null);
  assert.ok(stateId(fresh, "Rückfrage"));
  const props = (id: number) => w.getDatabase(id)!.schema.properties.map((p) => p.id);
  assert.ok(props(fresh).includes(JOB.question) && props(fresh).includes(JOB.delivery));
  // An older one: without them.
  const old = createJobsDatabase(null);
  const s = w.getDatabase(old)!.schema;
  w.updateSchema(old, { ...s, properties: s.properties.filter((p) => p.id !== JOB.question && p.id !== JOB.delivery).map((p) => (p.id === JOB.status ? { ...p, options: p.options!.filter((o) => o.name !== "Rückfrage") } : p)) });
  assert.equal(stateId(old, "Rückfrage"), undefined);
  ensureJobStates(old);
  assert.ok(stateId(old, "Rückfrage"));
  assert.ok(props(old).includes(JOB.question) && props(old).includes(JOB.delivery));
});

test("a worker that asks (todo_needs_input) puts the job in 'Rückfrage' with its question; the answer goes to the running worker", async () => {
  const w = await import("@/plugins/workspace/store");
  const { addJob, dispatchJob, settleJobs, answerJob, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "Mit Rückfrage", instruction: "Mach X." });
  const { deps, runs } = fakeDeps();
  const sent: { run: number; text: string }[] = [];
  let question: string | null = null;
  const d = { ...deps, asking: () => question, message: async (run: number, text: string) => void sent.push({ run, text }) };
  const { run, todo } = await dispatchJob(id, d);
  void todo;
  await settleJobs(d);
  assert.equal(stateOf(id), "In Arbeit", "nothing asked yet");
  question = "Soll das auch für PNG gelten?";
  await settleJobs(d);
  assert.equal(stateOf(id), "Rückfrage");
  assert.equal(w.getPage(id)!.props[JOB.question], "Soll das auch für PNG gelten?");
  await answerJob(id, "Nein, nur SVG.", d);
  assert.deepEqual(sent, [{ run, text: "Nein, nur SVG." }]);
  assert.equal(stateOf(id), "In Arbeit");
  assert.equal(w.getPage(id)!.props[JOB.question], undefined, "the question is answered");
  question = null;
  runs.get(run)!.status = "done";
  await settleJobs(d);
  assert.equal(stateOf(id), "Zur Prüfung");
});

test("a question whose worker is gone is answered by a new run that knows the question and the answer", async () => {
  const w = await import("@/plugins/workspace/store");
  const { addJob, dispatchJob, settleJobs, answerJob, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "Worker weg", instruction: "Mach Y." });
  const { deps, runs, calls } = fakeDeps();
  let question: string | null = "Welchen Branch?";
  const d = { ...deps, asking: () => question };
  const first = await dispatchJob(id, d);
  await settleJobs(d);
  assert.equal(stateOf(id), "Rückfrage");
  runs.get(first.run)!.status = "stopped"; // (the worker ended while waiting: no session to answer into)
  question = null;
  const before = calls.instructions.length;
  await answerJob(id, "Den von main.", d);
  assert.equal(calls.instructions.length, before + 1, "started again");
  const again = calls.instructions.at(-1)!;
  assert.match(again, /Welchen Branch\?/);
  assert.match(again, /Den von main\./);
  assert.equal(stateOf(id), "In Arbeit");
  assert.notEqual(w.getPage(id)!.props[JOB.run], `W-${first.run}`, "a new worker is on it");
});

test("a finished job with commits gets the delivery proposed: its todo (push, merge request) is named in the row", async () => {
  const w = await import("@/plugins/workspace/store");
  const { addJob, dispatchJob, settleJobs, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const jobs = await autoJobs();
  const withCode = addJob(jobs, { title: "Mit Code", instruction: "Baue es." });
  const noCode = addJob(jobs, { title: "Ohne Code", instruction: "Fasse zusammen." });
  const { deps, runs } = fakeDeps();
  const proposed: number[] = [];
  const d = { ...deps, propose: (run: number) => (proposed.push(run), runs.get(run)?.summary === "code" ? { todoId: 777, text: "Deliver feature/X-1-y" } : null) };
  const a = await dispatchJob(withCode, d);
  const b = await dispatchJob(noCode, d);
  runs.get(a.run)!.status = "done";
  runs.get(a.run)!.summary = "code";
  runs.get(b.run)!.status = "done";
  await settleJobs(d);
  assert.equal(stateOf(withCode), "Zur Prüfung");
  assert.equal(w.getPage(withCode)!.props[JOB.delivery], "T-777");
  assert.equal(w.getPage(noCode)!.props[JOB.delivery], undefined);
  assert.deepEqual(proposed.sort(), [a.run, b.run].sort());
});

test("what a worker is told: the feature branch's name, to commit but not push, and to ask through todo_needs_input", async () => {
  const { addJob, jobInstruction } = await import("@/plugins/workspace/jobs");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "Anweisungen", instruction: "Tu etwas." });
  const text = await jobInstruction(id);
  assert.match(text, /feature\/<TICKET>-/);
  assert.match(text, /todo_needs_input/);
  assert.match(text, /nicht pushen|nicht push/i);
});

test("what a job's card shows: the question it waits on, and the delivery proposed under it with its actions", async () => {
  const w = await import("@/plugins/workspace/store");
  const { addJob, setState, jobPanels, JOB } = await import("@/plugins/workspace/jobs");
  const { addFollowUp } = await import("@/lib/todos/store");
  const jobs = await autoJobs();
  const asking = addJob(jobs, { title: "Fragt", instruction: "a" });
  const done = addJob(jobs, { title: "Fertig mit Code", instruction: "b" });
  const quiet = addJob(jobs, { title: "Still", instruction: "c" });
  w.setCell(asking, JOB.question, "Welche Variante?");
  setState(asking, "Rückfrage");
  const t = addFollowUp({ ticket: "DEL-1", text: "Deliver feature/DEL-1-x: push, merge request into main", kind: "merge", parentId: null, workRunId: null, source: "test", ops: [{ type: "git-push", repo: "C:\r", branch: "feature/DEL-1-x", remote: "feature/DEL-1-x", target: "main", title: "t", description: "d" }], owner: "me" });
  w.setCell(done, JOB.delivery, `T-${t.id}`);
  const panels = await jobPanels(w.rawRows(jobs));
  assert.equal(panels[asking].question, "Welche Variante?");
  assert.equal(panels[done].delivery?.todoId, t.id);
  assert.equal(panels[done].delivery?.status, "open");
  assert.deepEqual(panels[done].delivery!.ops.map((o) => o.type), ["git-push"]);
  assert.equal(panels[quiet], undefined, "a quiet job has no panel");
  // The question only shows while it is asked.
  setState(asking, "In Arbeit");
  assert.equal((await jobPanels(w.rawRows(jobs)))[asking], undefined);
});

test("links on a job's card: the branch (a link once it is pushed) and the merge request", async () => {
  const { jobLinks } = await import("@/plugins/workspace/jobs");
  const base = { baseUrl: "https://git.example.com/", project: "grp/proj", local: "feature/PROJ-1-x", remote: "feature/PROJ-1-x-neu" };
  // Not pushed yet: the branch by name, no link; no merge request.
  assert.deepEqual(jobLinks({ ...base, pushed: false, mrs: [] }), { branch: { name: "feature/PROJ-1-x", url: null }, mr: null });
  // Pushed: the branch at GitLab (under the name it was pushed as).
  assert.deepEqual(jobLinks({ ...base, pushed: true, mrs: [] }), { branch: { name: "feature/PROJ-1-x-neu", url: "https://git.example.com/grp/proj/-/tree/feature/PROJ-1-x-neu" }, mr: null });
  // A merge request of that branch (the open one first): its link, state and number.
  const mrs = [
    { ref: "!4", url: "https://git.example.com/grp/proj/-/merge_requests/4", state: "closed", branch: "feature/PROJ-1-x-neu" },
    { ref: "!5", url: "https://git.example.com/grp/proj/-/merge_requests/5", state: "opened", branch: "feature/PROJ-1-x-neu" },
    { ref: "!6", url: "https://git.example.com/grp/proj/-/merge_requests/6", state: "opened", branch: "other" },
  ];
  const l = jobLinks({ ...base, pushed: false, mrs });
  assert.deepEqual(l.mr, { label: "!5", url: "https://git.example.com/grp/proj/-/merge_requests/5", state: "opened" });
  assert.equal(l.branch?.url, "https://git.example.com/grp/proj/-/tree/feature/PROJ-1-x-neu", "a merge request means it is pushed");
  // Nothing known: nothing shown.
  assert.deepEqual(jobLinks({ baseUrl: "", project: "", local: "", remote: "", pushed: false, mrs: [] }), { branch: null, mr: null });
});


test("the card follows the branch: when the named delivery is closed, the open todo that now carries its actions is shown (the merge request after the push)", async () => {
  const w = await import("@/plugins/workspace/store");
  const { addJob, setState, jobPanels, JOB } = await import("@/plugins/workspace/jobs");
  const store = await import("@/lib/todos/store");
  const { createRun } = await import("@/lib/work/store");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "Folgt dem Branch", instruction: "x" });
  const run = createRun({ ticket: "FOL-1", todoId: 1, mode: "instruct", provider: "claude", model: "sonnet", permissionMode: "auto", repo: "C:\r", prompt: "p", branch: "feature/FOL-1-x" });
  w.setCell(id, JOB.run, `W-${run.id}`);
  setState(id, "Zur Prüfung");
  const push = { type: "git-push" as const, repo: "C:\r", branch: "feature/FOL-1-x", remote: "feature/FOL-1-x", target: "main", title: "t", description: "d" };
  const first = store.deliveryTodo({ ticket: "FOL-1", text: "Deliver", runId: run.id, branch: "feature/FOL-1-x", ops: [push] });
  w.setCell(id, JOB.delivery, `T-${first.todo.id}`);
  assert.equal((await jobPanels(w.rawRows(jobs)))[id].delivery?.todoId, first.todo.id, "the named delivery while it is open");
  // Its push is done (the todo is closed) and the merge request lives on another todo of the ticket.
  store.setTodoStatus(first.todo.id, "dismissed", "pushed");
  const mr = store.addManualTodo({ ticket: "FOL-1", text: "Merge request für feature/FOL-1-x öffnen" });
  store.setTodoOps(mr.id, [{ type: "gitlab-open-mr", repo: "C:\r", project: "grp/p", source: "feature/FOL-1-x", target: "main", title: "t", description: "d" }]);
  const panel = (await jobPanels(w.rawRows(jobs)))[id];
  assert.equal(panel.delivery?.todoId, mr.id, "the one that carries the branch's actions now");
  assert.deepEqual(panel.delivery?.ops.map((o) => o.type), ["gitlab-open-mr"]);
  assert.equal(panel.delivery?.status, "open");
});

test("a job that had a worker goes on in its session: same todo, same branch and folder — no new branch, no new todo", async () => {
  const w = await import("@/plugins/workspace/store");
  const { addJob, dispatchJob, settleJobs, setState, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "Zweite Runde", instruction: "Baue es." });
  const { deps, runs, calls } = fakeDeps();
  const continued: { todo: number; run: number | undefined }[] = [];
  let canContinue = true;
  const d = {
    ...deps,
    dispatch: (todoId: number, v: { instruction: string; continueRun?: number }) => {
      continued.push({ todo: todoId, run: v.continueRun });
      return deps.dispatch(todoId, v);
    },
    previous: (runId: number) => (runs.has(runId) ? { todoId: runs.get(runId)!.todoId, canContinue } : undefined),
  };
  const first = await dispatchJob(id, d);
  runs.get(first.run)!.status = "done";
  await settleJobs(d);
  assert.equal(stateOf(id), "Zur Prüfung");
  // The user moves it back to Ready: the next round goes on in that session.
  setState(id, "Ready");
  const second = await dispatchJob(id, d);
  assert.equal(second.todo, first.todo, "the same todo");
  assert.deepEqual(continued.at(-1), { todo: first.todo, run: first.run }, "continuing the first worker's session");
  assert.equal(calls.todos.length, 1, "no second todo was made");
  assert.match(calls.instructions.at(-1)!, /Ergebnis/, "told to write the result anew for the current state");
  assert.match(String(w.getPage(id)!.props[JOB.run]), new RegExp(`W-${second.run}`));
  // No session to go on in (the folder is gone): a fresh start like the first.
  runs.get(second.run)!.status = "done";
  await settleJobs(d);
  canContinue = false;
  setState(id, "Ready");
  const third = await dispatchJob(id, d);
  assert.notEqual(third.todo, first.todo);
  assert.equal(continued.at(-1)!.run, undefined);
});

test("links: the ticket's open merge request is shown when the worker's own branch has none", async () => {
  const { jobLinks } = await import("@/plugins/workspace/jobs");
  const l = jobLinks({ baseUrl: "https://git.example.com", project: "grp/proj", local: "feature/PROJ-9-responsive-fuer-3", remote: "", pushed: false, ticket: "PROJ-9", mrs: [{ ref: "!185", url: "https://git.example.com/grp/proj/-/merge_requests/185", state: "opened", branch: "feature/PROJ-9-svg-direct-output" }] });
  assert.equal(l.mr?.label, "!185");
  assert.deepEqual(l.branch, { name: "feature/PROJ-9-svg-direct-output", url: "https://git.example.com/grp/proj/-/tree/feature/PROJ-9-svg-direct-output" });
});

test("a delivery whose merge request is open already becomes a merge: 'open merge request' is replaced by 'merge !n'", async () => {
  const w = await import("@/plugins/workspace/store");
  const { addJob, setState, upgradeDeliveries, jobPanels, JOB } = await import("@/plugins/workspace/jobs");
  const store = await import("@/lib/todos/store");
  const { createRun } = await import("@/lib/work/store");
  const { recordOpenedMr } = await import("@/lib/gitlab/store");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "MR steht schon", instruction: "x" });
  const run = createRun({ ticket: "UPG-1", todoId: 1, mode: "instruct", provider: "claude", model: "sonnet", permissionMode: "auto", repo: "C:\r", prompt: "p", branch: "feature/UPG-1-x" });
  w.setCell(id, JOB.run, `W-${run.id}`);
  setState(id, "Zur Prüfung");
  const push = { type: "git-push" as const, repo: "C:\r", branch: "feature/UPG-1-x", remote: "feature/UPG-1-x", target: "main", title: "t", description: "d" };
  const open = { type: "gitlab-open-mr" as const, repo: "C:\r", project: "grp/upg", source: "feature/UPG-1-x", target: "main", title: "t", description: "d" };
  const t = store.deliveryTodo({ ticket: "UPG-1", text: "Deliver", runId: run.id, branch: "feature/UPG-1-x", ops: [push, open] });
  w.setCell(id, JOB.delivery, `T-${t.todo.id}`);
  // No merge request known yet: nothing changes.
  await upgradeDeliveries(w.rawRows(jobs));
  assert.deepEqual(store.getTodo(t.todo.id)!.ops.map((o) => o.type), ["git-push", "gitlab-open-mr"]);
  // The merge request is there (GitLab's sync, or opened by Zeff): the open step becomes the merge.
  recordOpenedMr({ project: "grp/upg", iid: 185, url: "https://git.example.com/grp/upg/-/merge_requests/185", title: "t", description: "", source: "feature/UPG-1-x", author: null });
  await upgradeDeliveries(w.rawRows(jobs));
  const ops = store.getTodo(t.todo.id)!.ops;
  assert.deepEqual(ops.map((o) => o.type), ["git-push", "gitlab-merge"]);
  assert.deepEqual(ops[1], { type: "gitlab-merge", project: "grp/upg", iid: 185, source: "feature/UPG-1-x" });
  assert.deepEqual((await jobPanels(w.rawRows(jobs)))[id].delivery?.ops.map((o) => o.type), ["git-push", "gitlab-merge"]);
});

test("a team: implement → Code Review (sends it back with its findings) → again → approved → QA (tests, writes how to test) → to you with every report", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { JOB, reportProp } = j;
  const dbId = j.createJobsDatabase(null, "Team");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const names = w.getDatabase(dbId)!.schema.properties.find((p) => p.id === JOB.status)!.options!.map((o) => o.name);
  assert.deepEqual(names.slice(names.indexOf("In Arbeit")), ["In Arbeit", "Rückfrage", "Code Review", "QA", "Zur Prüfung", "Fertig", "Fehlgeschlagen"]);
  assert.ok(w.getDatabase(dbId)!.schema.properties.some((p) => p.name === "Bericht: Code Review"), "each checker's report field, by the name it writes it to");

  const { deps, runs, calls } = fakeDeps();
  j.useJobDeps(deps);
  const tick = async (until: () => boolean) => {
    for (let i = 0; i < 50 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
  };
  try {
    const id = j.addJob(dbId, { title: "Tabs bauen", instruction: "Baue die Tabs." });
    const first = await j.dispatchJob(id, deps);
    assert.match(calls.instructions[0], /Deine Rolle im Team/);
    assert.equal(w.getPage(id)!.props[JOB.implRun], `W-${first.run}`);

    // implemented → Code Review, whose checker starts by itself (reads only, in the implementer's folder)
    runs.get(first.run)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Code Review");
    await tick(() => calls.instructions.length === 2);
    assert.match(calls.instructions[1], /Deine Rolle: Code Review/);
    assert.match(calls.instructions[1], /„Bericht: Code Review“/);
    assert.doesNotMatch(calls.instructions[1], /Testanleitung/, "only the last checker writes how to test it");
    const review1 = Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);

    // changes needed → back to the implementer with the findings
    w.setCell(id, reportProp("review"), "- Fehlerfall X ungetestet");
    w.setCell(id, JOB.verdict, "ÄNDERUNGEN NÖTIG");
    runs.get(review1)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "In Arbeit");
    assert.match(calls.instructions[2], /Befunde aus „Code Review“ \(Runde 1/);
    assert.match(calls.instructions[2], /Fehlerfall X ungetestet/);
    assert.equal(w.getPage(id)!.props[JOB.rounds], "1");

    // fixed → Code Review again → approved → QA (the last: writes how to test it)
    const impl2 = Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
    runs.get(impl2)!.status = "done";
    await j.settleJobs(deps);
    await tick(() => calls.instructions.length === 4);
    assert.equal(j.stateOf(id), "Code Review");
    assert.equal(w.getPage(id)!.props[JOB.verdict] ?? null, null, "a new round: the verdict starts over");
    const review2 = Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
    w.setCell(id, reportProp("review"), "Sauber.");
    w.setCell(id, JOB.verdict, "FREIGEGEBEN");
    runs.get(review2)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "QA");
    await tick(() => calls.instructions.length === 5);
    assert.match(calls.instructions[4], /Deine Rolle: QA/);
    assert.match(calls.instructions[4], /Testanleitung/);
    assert.match(calls.instructions[4], /Sauber\./, "the reports before it are its context");
    const qa = Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
    w.setCell(id, reportProp("qa"), "AC1 ✅ AC2 ✅");
    w.setCell(id, JOB.howto, "npm run dev, http://localhost:3000/tabs");
    w.setCell(id, JOB.verdict, "FREIGEGEBEN");
    runs.get(qa)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Zur Prüfung");

    const panel = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id];
    assert.deepEqual(panel.team?.reports.map((r) => [r.name, r.verdict]), [["Code Review", "pass"], ["QA", "pass"]]);
    assert.match(panel.team?.howto ?? "", /localhost:3000/);
    assert.equal(panel.team?.rounds, 1);
    assert.equal(panel.team?.howtoOutdated, undefined, "checked as the work stands: the test guide is current (green)");
    // every verdict kept in the Prüfverlauf, oldest first
    assert.deepEqual(panel.team?.checks?.map((c) => [c.name, c.verdict]), [["Code Review", "changes"], ["Code Review", "pass"], ["QA", "pass"]]);
    // the verdicts that count cleared (a change from the chat, a fresh start): the last ones stay readable — as earlier ones
    const verdicts = w.getPage(id)!.props[JOB.verdicts];
    w.setCell(id, JOB.verdicts, null);
    const cleared = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id];
    assert.deepEqual(cleared.team?.reports.map((r) => [r.name, r.verdict ?? null, r.was?.verdict]), [["Code Review", null, "pass"], ["QA", null, "pass"]]);
    assert.equal(cleared.team?.checks?.length, 3, "the history isn't cleared with them");
    assert.equal(cleared.team?.howtoOutdated, true, "the work changed since the checks: the test guide is outdated (grey)");
    w.setCell(id, JOB.verdicts, verdicts);

    // checked anew: the checker gets its own last report and the test guide, so it needn't find it all out again
    assert.doesNotMatch(calls.instructions[4], /Dein eigener Bericht|Testanleitung bisher/, "nothing of its own on the first round");
    j.setState(id, "QA");
    await tick(() => calls.instructions.length === 6);
    if (calls.instructions.length === 5) await j.dispatchStage(id, deps);
    assert.match(calls.instructions[5], /Dein eigener Bericht aus der letzten Runde[\s\S]*AC1 ✅ AC2 ✅/);
    assert.match(calls.instructions[5], /Die Testanleitung bisher[\s\S]*localhost:3000\/tabs/);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a worker's log as steps: a command with its lines, files read and edited, thoughts, what it said — the clock's pings left out", async () => {
  const { parseActivity } = await import("@/plugins/workspace/worker-activity");
  const log = [
    "(cut line)",
    "[Zeff] Mode: Autopilot",
    "",
    "💭 I should look at the tests first.",
    "▸ Viewing ...\Build\Tests\Tabs.test.ts",
    "",
    "▸ zeff-todo_clock_ping",
    "",
    "▸ Set-Location 'Build'; node -e \"",
    "const a = 1;",
    "console.log(a)\"",
    "  ✗ failed",
    "",
    "▸ apply_patch — Tabs.ts",
    "",
    "Die Tabs sind umgesetzt und getestet.",
  ].join("\n");
  const steps = parseActivity(log);
  assert.deepEqual(
    steps.map((s) => s.kind),
    ["note", "thought", "file", "shell", "file", "said"],
  );
  const shell = steps[3] as { kind: "shell"; code: string; failed?: boolean };
  assert.match(shell.code, /const a = 1;\nconsole\.log/);
  assert.equal(shell.failed, true);
  assert.deepEqual(steps[4], { kind: "file", verb: "Edit", target: "Tabs.ts" });
});

test("the team form: the board's team as preset agents; an agent dragged in gets its column, one taken out leaves the team", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  await import("@/plugins/workspace/jobs-toggles");
  const { formsFor, sendForm } = await import("@/plugins/workspace/db-toggles");
  const dbId = j.createJobsDatabase(null, "Team-Form");
  const d0 = w.getDatabase(dbId)!;
  // (a team from before agents knew their preset: no title, no preset)
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM.map(({ id, name, instruction }) => ({ id, name, instruction })) } });
  const form = formsFor(dbId).find((f) => f.id === "workspace:team")!;
  const field = form.fields[0];
  assert.equal(field.type, "composer");
  const items = JSON.parse(field.value!) as { key: string; slot: string; preset: string; values: Record<string, string> }[];
  assert.deepEqual(items.map((x) => [x.slot, x.preset, x.values.title]), [["implement", "fullstack", "Full-Stack Developer"], ["check", "reviewer", "Code Reviewer"], ["check", "qa", "QA Specialist"]]);

  // saved as it is: the same team (now with its presets)
  await sendForm("workspace:team", dbId, { team: JSON.stringify(items) });
  assert.deepEqual(j.teamOf(dbId)!.map((a) => [a.id, a.name, a.preset]), [["implement", "In Arbeit", "fullstack"], ["review", "Code Review", "reviewer"], ["qa", "QA", "qa"]]);

  // a security reviewer dragged in between, QA taken out, the implementer now a frontend developer
  const sec = field.composer!.presets.find((p) => p.id === "security")!;
  const fe = field.composer!.presets.find((p) => p.id === "frontend")!;
  await sendForm("workspace:team", dbId, { team: JSON.stringify([{ slot: "implement", preset: "frontend", values: fe.values }, items[1], { slot: "check", preset: "security", values: sec.values }]) });
  const team = j.teamOf(dbId)!;
  assert.deepEqual(team.map((a) => a.name), ["In Arbeit", "Code Review", "Security Review"]);
  assert.equal(team[0].title, "Frontend Developer");
  const cols = w.getDatabase(dbId)!.schema.properties.find((p) => p.id === j.JOB.status)!.options!.map((o) => o.name);
  assert.ok(cols.includes("Security Review"), "its column");
  await assert.rejects(() => sendForm("workspace:team", dbId, { team: JSON.stringify([items[1]]) }), /implements/);
});

test("a team: the code review asks for changes and asks you something — your answer sends the job back to 'In Arbeit' (not to the review), the review checks again after that round", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { JOB, reportProp } = j;
  const dbId = j.createJobsDatabase(null, "Team-Frage");
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const f = fakeDeps();
  const asks = new Map<number, string>();
  const deps = { ...f.deps, asking: (todoId: number) => asks.get(todoId) ?? null, answered: (todoId: number) => void asks.delete(todoId) };
  j.useJobDeps(deps);
  const runOfRow = (id: number) => Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
  const tick = async (until: () => boolean) => {
    for (let i = 0; i < 50 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
  };
  try {
    const id = j.addJob(dbId, { title: "Akkordeon", instruction: "Baue es." });
    const impl = await j.dispatchJob(id, deps);
    f.runs.get(impl.run)!.status = "done";
    await j.settleJobs(deps);
    await tick(() => f.calls.instructions.length === 2);
    const review = runOfRow(id);
    w.setCell(id, reportProp("review"), "- Mobile-Verhalten fehlt");
    w.setCell(id, JOB.verdict, "ÄNDERUNGEN NÖTIG");
    asks.set(f.runs.get(review)!.todoId, "Läuft DDEV wieder?");
    f.runs.get(review)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Rückfrage");

    await j.answerJob(id, "DDEV läuft wieder", deps);
    assert.equal(j.stateOf(id), "In Arbeit", "back to the implementer — not to the review");
    const told = f.calls.instructions.at(-1)!;
    assert.match(told, /Befunde aus „Code Review“/);
    assert.match(told, /Mobile-Verhalten fehlt/);
    assert.match(told, /Läuft DDEV wieder\?/);
    assert.match(told, /DDEV läuft wieder/);
    assert.equal(w.getPage(id)!.props[JOB.rounds], "1");

    // that round done: the review checks again
    f.runs.get(runOfRow(id))!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Code Review");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a team: you move the card back into 'In Arbeit' after the review asked for changes — the implementer takes the findings; the review's run is never taken for an implementation", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { JOB, reportProp } = j;
  const dbId = j.createJobsDatabase(null, "Team-Zurück");
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const f = fakeDeps();
  j.useJobDeps(f.deps);
  const runOfRow = (id: number) => Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
  const tick = async (until: () => boolean) => {
    for (let i = 0; i < 50 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
  };
  try {
    const id = j.addJob(dbId, { title: "Akkordeon", instruction: "Baue es." });
    const impl = await j.dispatchJob(id, f.deps);
    f.runs.get(impl.run)!.status = "done";
    await j.settleJobs(f.deps);
    // (the tests before may still start their checkers: only this board's workers are counted)
    const ours = () => f.calls.instructions.filter((x) => x.includes("Team-Zurück"));
    await tick(() => ours().length === 2);
    const review = runOfRow(id);
    w.setCell(id, reportProp("review"), "- Kopfzeile fehlt im Akkordeon");
    w.setCell(id, JOB.verdict, "ÄNDERUNGEN NÖTIG");
    // (moved while the review's session still winds up)
    j.moveJob(id, "In Arbeit");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(ours().length, 2, "nothing starts while the review is still at it");
    f.runs.get(review)!.status = "done";
    await j.settleJobs(f.deps);
    assert.equal(j.stateOf(id), "In Arbeit", "not on to the review — the implementer works the findings");
    assert.equal(ours().length, 3);
    const told = ours().at(-1)!;
    assert.match(told, /Befunde aus „Code Review“/);
    assert.match(told, /Kopfzeile fehlt im Akkordeon/);
    assert.match(told, /selbst zurück in „In Arbeit“/);
    assert.equal(w.getPage(id)!.props[JOB.implRun], `W-${runOfRow(id)}`, "the new run is the implementer's");
    assert.equal(w.getPage(id)!.props[JOB.rounds], "1", "a round by you: the rounds start over");

    // to you after the last round — moved back by hand once the review had ended: the same
    f.runs.get(runOfRow(id))!.status = "done";
    await j.settleJobs(f.deps);
    await tick(() => ours().length === 4);
    assert.equal(j.stateOf(id), "Code Review");
    w.setCell(id, JOB.rounds, "3");
    w.setCell(id, reportProp("review"), "- Abstand stimmt nicht");
    w.setCell(id, JOB.verdict, "ÄNDERUNGEN NÖTIG");
    f.runs.get(runOfRow(id))!.status = "done";
    await j.settleJobs(f.deps);
    assert.equal(j.stateOf(id), "Zur Prüfung");
    j.moveJob(id, "In Arbeit");
    await tick(() => ours().length >= 5);
    assert.equal(j.stateOf(id), "In Arbeit");
    assert.match(ours().at(-1)!, /Abstand stimmt nicht/);
    assert.equal(ours().length, 5);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a checker's later round: told the exact commit, and what changed since the commit it checked last", async () => {
  const { execFileSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const c = await import("@/plugins/workspace/checker-rounds");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-rounds-"));
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "a.txt"), "1");
  git("add", ".");
  git("commit", "-qm", "erster Stand");
  const first = c.roundNote(9001, "review", "Code Review", dir);
  assert.match(first.text, /Du prüfst Commit [0-9a-f]{8} \(„erster Stand“\)/);
  assert.doesNotMatch(first.text, /Seit deiner letzten Prüfung/);
  // given to a run that never gave its verdict: nothing counts as checked
  c.givenToCheck(9001, "review", first.sha!, 1);
  assert.doesNotMatch(c.roundNote(9001, "review", "Code Review", dir).text, /Seit deiner letzten Prüfung/);
  // (but the next round starts from what it wrote down and the environment it set up — not from nothing)
  const unfinished = c.roundNote(9001, "review", "Code Review", dir).text;
  assert.match(unfinished, /Dein letzter Lauf kam nicht bis zum Urteil/);
  assert.match(c.roundNote(9001, "review", "QA", dir, { last: true, report: "## Stand der Prüfung\n- AC2 ⏳ Umgebung noch nicht aufgebaut" }).text, /Aufgabe dieser Runde[\s\S]*  - AC2 ⏳[\s\S]*laufenden Umgebung/);
  assert.match(unfinished, /Die Umgebung nicht neu aufsetzen/);
  c.checkedBy(9001, "review", 7);
  assert.equal(c.lastChecked(9001, "review"), null);
  // its verdict given: now it counts
  c.checkedBy(9001, "review", 1);
  assert.equal(c.lastChecked(9001, "review"), first.sha);
  fs.writeFileSync(path.join(dir, "tabs.ts"), "x");
  git("add", ".");
  git("commit", "-qm", "Befund behoben");
  const later = c.roundNote(9001, "review", "Code Review", dir);
  assert.match(later.text, /Seit deiner letzten Prüfung/);
  assert.match(later.text, /Befund behoben/);
  assert.match(later.text, /tabs\.ts/);
  assert.match(later.text, /Prüf zuerst jeden Befund/);
  // fixed but not committed: HEAD as checked — the change still counts as new
  c.keepChecked(9001, "review", later.sha!, 2);
  // the same commit sent again: its verdict isn't repeated — what its report left open is this round's work
  const again = c.roundNote(9001, "review", "QA", dir, { last: true, verdict: "BLOCKIERT", report: "## Stand der Prüfung\n- AC1 ✅ Filter\n- AC3 ⏳ nicht geprüft — keine Umgebung\n- tabs.ts:1 — Export heißt zu allgemein" }).text;
  assert.match(again, /Derselbe Commit noch einmal/);
  assert.match(again, /dein Urteil damals: „BLOCKIERT“/);
  assert.match(again, /nur zu bestätigen ist deshalb kein Ergebnis/);
  assert.match(again, /  - AC3 ⏳ nicht geprüft — keine Umgebung/);
  assert.doesNotMatch(again, /  - AC1 ✅/, "only what was left open");
  assert.match(again, /jedes Akzeptanzkriterium selbst in einer laufenden Umgebung/);
  assert.doesNotMatch(again, /übernimm den Rest/);
  assert.doesNotMatch(c.roundNote(9001, "review", "Code Review", dir).text, /letzte Prüfung/, "only the last checker builds the environment");
  fs.writeFileSync(path.join(dir, "tabs.ts"), "y");
  const uncommitted = c.roundNote(9001, "review", "Code Review", dir);
  assert.match(uncommitted.text, /Nicht committete Änderungen — sie zählen als seit deiner letzten Prüfung geändert/);
  assert.match(uncommitted.text, /tabs\.ts/);

  // main pulled in since (a merge): its commits are others' — not listed as this round's work; the branch's own are
  git("commit", "-qam", "eigener Fix");
  c.keepChecked(9001, "qa", String(execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir })).trim(), 3);
  const branch = String(execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: dir })).trim();
  git("checkout", "-qb", "other", first.sha!);
  for (const n of [1, 2, 3]) {
    fs.writeFileSync(path.join(dir, `other${n}.txt`), String(n));
    git("add", ".");
    git("commit", "-qm", `fremd ${n}`);
  }
  git("checkout", "-q", branch);
  git("merge", "-q", "--no-edit", "-m", "Merge main into feature", "other");
  fs.writeFileSync(path.join(dir, "tabs.ts"), "z");
  git("commit", "-qam", "nach dem Pull angepasst");
  const pulled = c.roundNote(9001, "qa", "QA", dir, { last: true }).text;
  assert.match(pulled, /anderer Stand hereingeholt \(Merge main into feature — 3 Commits anderer\)\. Die prüfst du nicht/);
  assert.match(pulled, /nur die Commits dieses Auftrags[\s\S]*tabs\.ts/);
  assert.doesNotMatch(pulled, /other\d\.txt|fremd \d/, "the others' commits and files aren't this round's work");
  c.forgetChecked(9001);
  assert.doesNotMatch(c.roundNote(9001, "review", "Code Review", dir).text, /Seit deiner letzten Prüfung/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a team: the review has sent the work back as often as it may and now asks you something — your answer still sends it to 'In Arbeit' (the rounds start over), not to you as it is", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { JOB, reportProp } = j;
  const dbId = j.createJobsDatabase(null, "Team-Frage-nach-drei-Runden");
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const f = fakeDeps();
  const asks = new Map<number, string>();
  const deps = { ...f.deps, asking: (todoId: number) => asks.get(todoId) ?? null, answered: (todoId: number) => void asks.delete(todoId) };
  j.useJobDeps(deps);
  const runOfRow = (id: number) => Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
  const tick = async (until: () => boolean) => {
    for (let i = 0; i < 50 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
  };
  try {
    const id = j.addJob(dbId, { title: "Tab-Akkordeon", instruction: "Baue es." });
    const impl = await j.dispatchJob(id, deps);
    f.runs.get(impl.run)!.status = "done";
    await j.settleJobs(deps);
    await tick(() => f.calls.instructions.length === 2);
    // (three rounds went to and fro before this check)
    w.setCell(id, JOB.rounds, "3");
    const review = runOfRow(id);
    w.setCell(id, reportProp("review"), "- Storybook startet nicht");
    w.setCell(id, JOB.verdict, "ÄNDERUNGEN NÖTIG");
    asks.set(f.runs.get(review)!.todoId, "Kannst du die Prüfumgebung bereitstellen?");
    f.runs.get(review)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Rückfrage");

    await j.answerJob(id, "DDEV ist wieder erreichbar", deps);
    assert.equal(j.stateOf(id), "In Arbeit", "your answer is your go-ahead: back to the implementer");
    assert.equal(w.getPage(id)!.props[JOB.rounds], "1", "you looked at it: the rounds start over");
    assert.match(f.calls.instructions.at(-1)!, /DDEV ist wieder erreichbar/);

    // without you, the limit holds: the fourth round the review asks for by itself comes to you as it is
    w.setCell(id, JOB.rounds, "3");
    const told = f.calls.instructions.length;
    f.runs.get(runOfRow(id))!.status = "done";
    await j.settleJobs(deps);
    // (the review's checker starts by itself, a moment later)
    await tick(() => f.calls.instructions.length === told + 1);
    assert.equal(j.stateOf(id), "Code Review");
    const again = runOfRow(id);
    w.setCell(id, JOB.verdict, "ÄNDERUNGEN NÖTIG");
    f.runs.get(again)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Zur Prüfung");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a team: 'check again' stops the checker still at it and starts a new one in its column", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { JOB } = j;
  const dbId = j.createJobsDatabase(null, "Team-Neu");
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const f = fakeDeps();
  const cancelled: number[] = [];
  const deps = { ...f.deps, cancel: (id: number) => (cancelled.push(id), void (f.runs.get(id)!.status = "cancelled")) };
  j.useJobDeps(deps);
  const runOfRow = (id: number) => Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
  try {
    const id = j.addJob(dbId, { title: "Neu prüfen", instruction: "x" });
    const impl = await j.dispatchJob(id, deps);
    f.runs.get(impl.run)!.status = "done";
    await j.settleJobs(deps);
    for (let i = 0; i < 50 && f.calls.instructions.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    const first = runOfRow(id);
    const panel = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id];
    assert.equal(panel.recheck, "Code Review", "the card offers it");
    const r = await j.restartStage(id, deps);
    assert.deepEqual(cancelled, [first]);
    assert.equal(j.stateOf(id), "Code Review");
    assert.ok(r && r.run !== first && runOfRow(id) === r.run);
    assert.equal(w.getPage(id)!.props[JOB.implRun], `W-${impl.run}`, "the implementer's run stays the one checked");
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Code Review", "the stopped run is no verdict");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("the AI switched while a job's worker is on the old one: opening the ticket moves it — the old one stopped, the job going on with the new AI", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { JOB } = j;
  const jobs = await autoJobs();
  const f = fakeDeps();
  const provider = new Map<number, string>();
  let next = "copilot";
  let waits: { said?: string } | null = null;
  const cancelled: number[] = [];
  const d = {
    ...f.deps,
    dispatch: (todoId: number, v: { instruction: string }) => {
      const r = f.deps.dispatch(todoId, v);
      provider.set(r.id, next);
      return r;
    },
    previous: (id: number) => (f.runs.has(id) ? { todoId: f.runs.get(id)!.todoId, canContinue: false, provider: provider.get(id) } : undefined),
    nextProvider: () => next,
    cancel: (id: number) => (cancelled.push(id), void (f.runs.get(id)!.status = "cancelled")),
    waiting: async () => waits,
  };
  const runNow = (id: number) => j.runOf(w.getPage(id)!.props[JOB.run])!;
  const id = j.addJob(jobs, { title: "Wechsel", instruction: "Baue es." });
  const first = await j.dispatchJob(id, d);
  assert.equal(await j.switchJobAi(id, d), null, "on the AI set now: nothing to move");
  // Its turn over (done, or asking): settleJobs takes that in — nothing redone.
  next = "claude";
  waits = { said: "Fertig." };
  assert.equal(await j.switchJobAi(id, d), null, "its work written, only its session open: left");
  waits = null;
  const moved = await j.switchJobAi(id, d);
  assert.deepEqual(moved && { from: moved.from, to: moved.to }, { from: "copilot", to: "claude" });
  await moved!.started;
  assert.deepEqual(cancelled, [first.run], "the old worker stopped");
  assert.ok(f.calls.closed.includes(first.todo), "its todo closed");
  assert.notEqual(runNow(id), first.run);
  assert.equal(provider.get(runNow(id)), "claude", "the new one on the AI set now");
  assert.equal(j.stateOf(id), "In Arbeit");
  await j.settleJobs(d);
  assert.equal(j.stateOf(id), "In Arbeit", "not marked failed for the one stopped");
  assert.equal(await j.switchJobAi(id, d), null, "moved once");
  // Asking you: the old session stopped, the question kept — your answer goes to the AI set now.
  const asking = runNow(id);
  w.setCell(id, JOB.question, "Welche Farbe?");
  j.setState(id, "Rückfrage");
  next = "copilot";
  const starts = f.calls.instructions.length;
  const again = await j.switchJobAi(id, d);
  await again!.started;
  assert.deepEqual(cancelled, [first.run, asking]);
  assert.equal(f.calls.instructions.length, starts, "no worker started before your answer");
  assert.equal(j.stateOf(id), "Rückfrage");
  assert.equal(w.getPage(id)!.props[JOB.question], "Welche Farbe?");
  // Zeff's own action on it: no AI to switch.
  const z = j.addJob(jobs, { title: "Zeff", instruction: "x" });
  const zr = await j.dispatchJob(z, d);
  provider.set(zr.run, "zeff");
  next = "claude";
  assert.equal(await j.switchJobAi(z, d), null);
});

test("the ticket workbench: acceptance criteria from the description; the job's stages with where it is; one timeline of the agents' events, reports and verdicts", async () => {
  const { acceptanceCriteria, ticketWorkbench } = await import("@/plugins/workspace/ticket-workbench");
  assert.deepEqual(acceptanceCriteria("Intro\n\nh3. Akzeptanzkriterien\n* Tabs umbrechen mobil\n* Tastatur bedienbar\n\nh3. Notizen\n* nicht das"), ["Tabs umbrechen mobil", "Tastatur bedienbar"]);
  assert.deepEqual(acceptanceCriteria("**Acceptance Criteria:**\n1. One\n2. Two"), ["One", "Two"]);
  assert.deepEqual(acceptanceCriteria("- [ ] a\n- [x] b"), ["a", "b"]);

  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const dbId = j.createJobsDatabase(null, "Werkbank");
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const f = fakeDeps();
  j.useJobDeps(f.deps);
  try {
    const id = j.addJob(dbId, { title: "Werkbank-Job", instruction: "x" });
    const impl = await j.dispatchJob(id, f.deps);
    f.runs.get(impl.run)!.status = "done";
    await j.settleJobs(f.deps);
    for (let i = 0; i < 50 && f.calls.instructions.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    w.setCell(id, j.reportProp("review"), "Fokus fehlt");
    // (the activity lines are written after the job's events — a moment)
    await new Promise((r) => setTimeout(r, 50));
    const wb = await ticketWorkbench(id);
    assert.equal(wb.job?.state, "Code Review");
    const rail = wb.stages.map((s) => `${s.name}:${s.state}`);
    assert.ok(rail.includes("In Arbeit:done") && rail.includes("Code Review:now") && rail.includes("QA:next"), rail.join(" "));
    assert.ok(wb.timeline.some((x) => x.kind === "review" && /Bericht/.test(x.title) && x.body === "Fokus fehlt"), "the report is in the timeline");
    assert.ok(wb.timeline.some((x) => x.kind === "agent" && /→ Code Review/.test(x.title)), "the agents' events are in it");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a worker's session that waits for you (a permission, a turn ended on a question) moves the job to 'Rückfrage' — and back once it works again", async () => {
  const w = await import("@/plugins/workspace/store");
  const { createJobsDatabase, addJob, dispatchJob, settleJobs, stateOf, JOB } = await import("@/plugins/workspace/jobs");
  const jobs = createJobsDatabase(null, "Wartet");
  const id = addJob(jobs, { title: "W", instruction: "w" });
  const f = fakeDeps();
  let waits: { permission?: string; said?: string } | null = null;
  const deps = { ...f.deps, waiting: async () => waits };
  await dispatchJob(id, deps);
  for (const [now, asks] of [[{ said: "Welche Mobile-Darstellung soll es sein?" }, /Mobile-Darstellung/], [{ permission: "Run a command — npm install" }, /npm install/]] as const) {
    waits = now;
    await settleJobs(deps);
    assert.equal(stateOf(id), "Rückfrage");
    assert.match(String(w.getPage(id)!.props[JOB.question]), asks);
    await settleJobs(deps);
    assert.equal(stateOf(id), "Rückfrage", "stays there while it waits");
    waits = null;
    await settleJobs(deps);
    assert.equal(stateOf(id), "In Arbeit");
  }
});

test("a team: a blocked checker asks you instead of sending the job back; your answer starts it again", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { JOB } = j;
  assert.equal(j.verdictOf("BLOCKIERT"), "blocked");
  assert.equal(j.verdictOf("ÄNDERUNGEN NÖTIG, ein Blocker bleibt"), "changes");
  assert.equal(j.verdictOf("Freigegeben, nichts ist blockiert"), "pass");
  const dbId = j.createJobsDatabase(null, "Team-Blockiert");
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const f = fakeDeps();
  j.useJobDeps(f.deps);
  const runOfRow = (id: number) => Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
  const told = async (n: number) => {
    for (let i = 0; i < 50 && f.calls.instructions.length < n; i++) await new Promise((r) => setTimeout(r, 10));
  };
  try {
    const id = j.addJob(dbId, { title: "Blockiert", instruction: "x" });
    const impl = await j.dispatchJob(id, f.deps);
    f.runs.get(impl.run)!.status = "done";
    await j.settleJobs(f.deps);
    await told(2);
    assert.match(f.calls.instructions[1], /BLOCKIERT/);
    w.setCell(id, j.reportProp("review"), "## Befunde\nKeine.\n\n### Was ich von dir brauche\nJennys Mobile-Entscheidung.\n\n## Geprüft\nTests");
    w.setCell(id, JOB.verdict, "BLOCKIERT");
    f.runs.get(runOfRow(id))!.status = "done";
    await j.settleJobs(f.deps);
    await j.settleJobs(f.deps);
    assert.equal(j.stateOf(id), "Rückfrage");
    assert.equal(w.getPage(id)!.props[JOB.question], "Jennys Mobile-Entscheidung.");
    assert.equal(f.calls.instructions.length, 2, "nobody was started");
    await j.answerJob(id, "Umbruch ist in Ordnung", f.deps);
    assert.equal(j.stateOf(id), "Code Review");
    await told(3);
    assert.match(f.calls.instructions[2], /Deine Rolle: Code Review[\s\S]*Umbruch ist in Ordnung/);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a card dragged into 'In Arbeit' by hand gets a worker after a minute — not at once, and not when it has one", async () => {
  const { addJob, pumpJobs, setState, stateOf } = await import("@/plugins/workspace/jobs");
  const jobs = await autoJobs();
  const id = addJob(jobs, { title: "Von Hand verschoben", instruction: "Mach es." });
  setState(id, "In Arbeit");
  const { deps, calls } = fakeDeps();
  await pumpJobs(jobs, deps);
  assert.equal(calls.instructions.length, 0, "first seen: nothing yet (a card just sent back starts its own worker)");
  const real = Date.now;
  Date.now = () => real() + 61_000;
  try {
    await pumpJobs(jobs, deps);
  } finally {
    Date.now = real;
  }
  assert.equal(calls.instructions.length, 1, "a minute later it gets its worker");
  assert.equal(stateOf(id), "In Arbeit");
});

test("a plan approved: the job in Ready at once, each step a todo on the ticket (one reading of the open todos for all), its ids on the job", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("todos", true);
  const src = w.createPage({ kind: "database", title: "Tickets", schema: { titleName: "Summary", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [] } });
  const dbId = j.createJobsDatabase(null, "Plan-Freigabe");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), planning: true } as never });
  j.ensureJobStates(dbId);
  const row = w.addRow(src, { title: "Mobile Navigation", cells: { ticketkey: "PROJ-90" } });
  const { sendRow } = await import("@/plugins/workspace/links");
  const job = sendRow(row, dbId).row;
  j.setState(job, "Plan prüfen");
  w.setCell(job, j.JOB.plan, "1. Burger-Menü einbauen\n2. Untermenüs aufklappbar machen\n3. Tastatur-Bedienung prüfen");
  await j.approvePlan(job);
  assert.equal(j.stateOf(job), "Ready");
  const ids = JSON.parse(String(w.getPage(job)!.props[j.JOB.planTodos])) as number[];
  assert.equal(ids.length, 3);
  const { listTodos } = await import("@/lib/todos/store");
  const mine = listTodos({ status: "open" }).filter((x) => x.ticket === "PROJ-90");
  assert.deepEqual(mine.map((x) => x.id).sort((a, b) => a - b), [...ids].sort((a, b) => a - b));
  assert.match(mine.find((x) => x.id === ids[0])!.text, /^1\. Burger-Menü einbauen/);
  await assert.rejects(() => j.approvePlan(job), /Only a plan that is being checked/, "approved once: not again");
});

test("the plan's steps: the implementer ticks them off (tick: true), one only reported shows so on the card, and each checker gets them with their state — one not ticked off is its to judge", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const store = await import("@/lib/todos/store");
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("todos", true);
  const src = w.createPage({ kind: "database", title: "Tickets", schema: { titleName: "Summary", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [] } });
  const dbId = j.createJobsDatabase(null, "Plan-Schritte");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), planning: true, team: j.DEFAULT_TEAM } as never });
  j.ensureJobStates(dbId);
  const { sendRow } = await import("@/plugins/workspace/links");
  const job = sendRow(w.addRow(src, { title: "Suche", cells: { ticketkey: "PROJ-91" } }), dbId).row;
  j.setState(job, "Plan prüfen");
  w.setCell(job, j.JOB.plan, "1. Index anlegen\n2. Suchfeld bauen\n3. Treffer hervorheben");
  await j.approvePlan(job);
  const [a, b, c] = JSON.parse(String(w.getPage(job)!.props[j.JOB.planTodos])) as number[];

  // the implementer is told to tick each off itself — reporting it only leaves it open
  const told = await j.jobInstruction(job);
  assert.match(told, new RegExp(`Todo am Ticket \\(T-${a}, T-${b}, T-${c}\\)[\\s\\S]*tick: true[\\s\\S]*„## Offen“`));
  assert.doesNotMatch(told, /Stand der Schritte/, "a first round: every step open — the plan says it");

  store.tickAgentTodo(a, "gemacht");
  store.markWorkerDone(b, "W-1", "gemacht, glaube ich");
  const steps = (await j.jobPanels([{ id: job, cells: w.getPage(job)!.props }]))[job].planSteps!;
  assert.deepEqual(steps.map((s) => [s.done, !!s.reported]), [[true, false], [false, true], [false, false]], "ticked, reported (a grey tick), open");

  // a later round (another round from the start, sent back): the steps' state and the open ones as its work — no word from you needed
  const later = await j.jobInstruction(job);
  assert.match(later, new RegExp(`Stand der Schritte \\(jetzt\\)\\n- ✅ abgehakt — T-${a}: [^\\n]+\\n- ☑️ als erledigt gemeldet, nicht abgehakt — T-${b}: [^\\n]+\\n- ⬜ offen — T-${c}: `));
  assert.match(later, new RegExp(`Offen sind noch T-${b}, T-${c}: Sie sind deine Aufgabe in dieser Runde`));

  // a checker: the steps with their state, and the open ones its to judge
  const { deps, calls } = fakeDeps();
  j.setState(job, "Code Review");
  await j.dispatchStage(job, deps);
  const checker = calls.instructions.at(-1)!;
  assert.match(checker, /Die Schritte des Plans am Ticket \(Stand jetzt\)/);
  assert.match(checker, new RegExp(`✅ abgehakt — T-${a}: 1\\. Index anlegen`));
  assert.match(checker, new RegExp(`☑️ als erledigt gemeldet, nicht abgehakt — T-${b}: 2\\. Suchfeld bauen`));
  assert.match(checker, new RegExp(`⬜ offen — T-${c}: 3\\. Treffer hervorheben`));
  assert.match(checker, /Jeden Schritt, der nicht abgehakt ist, prüfst du selbst[\s\S]*„ÄNDERUNGEN NÖTIG“/);

  // all ticked off: listed, nothing to judge
  store.tickAgentTodo(b);
  store.tickAgentTodo(c);
  j.setState(job, "QA");
  w.setCell(job, j.JOB.run, null);
  await j.dispatchStage(job, deps);
  const qa = calls.instructions.at(-1)!;
  assert.match(qa, new RegExp(`✅ abgehakt — T-${c}`));
  assert.doesNotMatch(qa, /Jeden Schritt, der nicht abgehakt ist/);
});

test("an implementer whose round ends with steps of the plan still open goes on with them first — at most twice, then the checkers judge them", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const store = await import("@/lib/todos/store");
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("todos", true);
  const src = w.createPage({ kind: "database", title: "Tickets", schema: { titleName: "Summary", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [] } });
  const dbId = j.createJobsDatabase(null, "Plan-Runden");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), planning: true, team: j.DEFAULT_TEAM } as never });
  j.ensureJobStates(dbId);
  const { sendRow } = await import("@/plugins/workspace/links");
  const planned = async (key: string) => {
    const job = sendRow(w.addRow(src, { title: `Filter ${key}`, cells: { ticketkey: key } }), dbId).row;
    j.setState(job, "Plan prüfen");
    w.setCell(job, j.JOB.plan, "1. Filterleiste bauen\n2. URL-Parameter lesen\n3. Leere Treffer erklären");
    await j.approvePlan(job);
    return { job, ids: JSON.parse(String(w.getPage(job)!.props[j.JOB.planTodos])) as number[] };
  };
  const f = fakeDeps();
  const runOfRow = (id: number) => Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[j.JOB.run]))![1]);
  const roundEnds = async (id: number) => {
    f.runs.get(runOfRow(id))!.status = "done";
    await j.settleJobs(f.deps);
  };
  j.useJobDeps(f.deps);
  try {
    const { job, ids } = await planned("PROJ-92");
    const [a, b, c] = ids;
    await j.dispatchJob(job, f.deps);
    store.tickAgentTodo(a);
    store.markWorkerDone(b, "W-1", "erledigt");

    // its round ends with step 3 open (step 2 is reported done: the checkers look at it): back to it, with that step
    await roundEnds(job);
    assert.equal(j.stateOf(job), "In Arbeit");
    const back = f.calls.instructions.at(-1)!;
    assert.match(back, new RegExp(`Noch offene Schritte des freigegebenen Plans \\(Runde 1 von 2\\)[\\s\\S]*- T-${c}: 3\\. Leere Treffer erklären[\\s\\S]*tick: true[\\s\\S]*dismiss: true`));
    assert.doesNotMatch(back, new RegExp(`- T-(${a}|${b}):`), "only the open one");
    assert.equal(w.getPage(job)!.props[j.JOB.planRounds], "1");

    // still open: once more — then on to the checkers as it is
    await roundEnds(job);
    assert.equal(j.stateOf(job), "In Arbeit");
    assert.match(f.calls.instructions.at(-1)!, /\(Runde 2 von 2\)/);
    await roundEnds(job);
    assert.equal(j.stateOf(job), "Code Review", "after two rounds the checkers judge it");

    // "Another round from the start" (the card back to Ready): the round carries the open step by itself, the rounds count anew
    j.setState(job, "Ready");
    await j.dispatchJob(job, f.deps);
    assert.match(f.calls.instructions.at(-1)!, new RegExp(`Stand der Schritte[\\s\\S]*⬜ offen — T-${c}[\\s\\S]*Offen sind noch T-${b}, T-${c}: Sie sind deine Aufgabe in dieser Runde`));
    assert.equal(w.getPage(job)!.props[j.JOB.planRounds] ?? null, null, "a fresh start: two more rounds for open steps");

    // nothing open (ticked, reported, dismissed): straight to the checkers
    const second = await planned("PROJ-93");
    await j.dispatchJob(second.job, f.deps);
    store.tickAgentTodo(second.ids[0]);
    store.markWorkerDone(second.ids[1], "W-1");
    store.setTodoStatus(second.ids[2], "dismissed", "gehört nicht zum Ticket");
    const sent = f.calls.instructions.length;
    await roundEnds(second.job);
    assert.equal(j.stateOf(second.job), "Code Review");
    assert.ok(!f.calls.instructions.slice(sent).some((x) => /Noch offene Schritte/.test(x)));

    // you send it back to the plan's open steps (its box): not while the agent is at it; from "Zur Prüfung" it goes on with the steps
    // not ticked off — the one reported done said so — and nothing for a plan all ticked off or dismissed
    await assert.rejects(() => j.openStepsToWork(job, f.deps), /at work on it now/);
    f.runs.get(runOfRow(job))!.status = "done";
    j.setState(job, "Zur Prüfung");
    const r = await j.openStepsToWork(job, f.deps);
    assert.equal(r.steps, 2);
    assert.equal(j.stateOf(job), "In Arbeit");
    const told = f.calls.instructions.at(-1)!;
    assert.match(told, new RegExp(`Die offenen Schritte des freigegebenen Plans fertig umsetzen[\\s\\S]*- T-${b}: 2\\. URL-Parameter lesen \\(als erledigt gemeldet, nicht abgehakt\\)[\\s\\S]*- T-${c}: 3\\. Leere Treffer erklären[\\s\\S]*tick: true`));
    assert.doesNotMatch(told, new RegExp(`- T-${a}:`), "a ticked one isn't handed back");
    store.tickAgentTodo(second.ids[1]);
    await assert.rejects(() => j.openStepsToWork(second.job, f.deps), /No step of the plan is open — the rest were dismissed/);
    // the card shows the dismissed one as such (not as open), and offers to take it up again: opened again, handed back marked so
    const panel = (await j.jobPanels([{ id: second.job, cells: w.getPage(second.job)!.props }]))[second.job];
    assert.deepEqual(panel?.planSteps?.map((x) => [x.done, !!x.dismissed]), [[true, false], [true, false], [false, true]]);
    f.runs.get(runOfRow(second.job))!.status = "done";
    j.setState(second.job, "Zur Prüfung");
    assert.equal((await j.openStepsToWork(second.job, f.deps, { dismissed: true })).steps, 1);
    assert.match(f.calls.instructions.at(-1)!, new RegExp(`- T-${second.ids[2]}: .*\\(war verworfen`));
    assert.equal(store.getTodo(second.ids[2])?.status, "open");
    store.tickAgentTodo(second.ids[2]);
    await assert.rejects(() => j.openStepsToWork(second.job, f.deps, { dismissed: true }), /Every step of the plan is ticked off\./);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a plan the agent finished goes to „Plan prüfen“ — on the board's turn, or at your click before it; not while it still plans", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const dbId = j.createJobsDatabase(null, "Planen");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), planning: true } as never });
  j.ensureJobStates(dbId);
  const { deps, runs, calls } = fakeDeps();
  const planning = (title: string) => {
    const job = j.addJob(dbId, { title, instruction: "Plane es." });
    const run = nextRun++;
    runs.set(run, { status: "running", todoId: nextTodo++, summary: null, error: null, result: null });
    j.setState(job, "Planung");
    w.setCell(job, j.JOB.run, `W-${run}`);
    return { job, run: runs.get(run)! };
  };

  // Your click: while it plans, not yet; done, its plan to check (its summary, when it wrote none into the row).
  const a = planning("Footer");
  await assert.rejects(() => j.takeInPlan(a.job, deps), /still planning/);
  assert.equal(j.stateOf(a.job), "Planung");
  Object.assign(a.run, { status: "done", summary: "1. Footer bauen\n2. Logos einsetzen" });
  assert.equal(await j.takeInPlan(a.job, deps), "Plan prüfen");
  assert.match(String(w.getPage(a.job)!.props[j.JOB.plan]), /Footer bauen/);
  assert.ok(calls.closed.includes(a.run.todoId), "its planning todo closed");
  assert.equal(await j.takeInPlan(a.job, deps), "Plan prüfen", "taken in already (by the board, another tab): nothing more");

  // The board's turn: the same — a plan made to check, a planner that failed to failed.
  const b = planning("Header");
  const c = planning("Sidebar");
  Object.assign(b.run, { status: "done", summary: "1. Header bauen" });
  Object.assign(c.run, { status: "failed", error: "The session limit was hit." });
  await j.settleJobs(deps);
  assert.equal(j.stateOf(b.job), "Plan prüfen");
  assert.equal(j.stateOf(c.job), "Fehlgeschlagen");
  assert.match(String(w.getPage(c.job)!.props[j.JOB.result]), /session limit/);
});
