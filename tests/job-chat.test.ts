import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zeff-chat-")), "zeff.db");

type Run = { status: string; todoId: number; summary: string | null; error: string | null; result: string | null };

test("chat: a question changes nothing; an instruction without checks comes straight back", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const c = await import("@/plugins/workspace/job-chat");
  const runs = new Map<number, Run>();
  const told: string[] = [];
  let next = 1;
  const deps = {
    addTodo: () => ({ id: next++ }),
    dispatch: (todoId: number, v: { instruction: string }) => {
      told.push(v.instruction);
      const id = next++;
      runs.set(id, { status: "running", todoId, summary: null, error: null, result: null });
      return { id };
    },
    run: (id: number) => runs.get(id),
    closeTodo: () => {},
  };
  j.useJobDeps(deps);
  try {
    const dbId = j.createJobsDatabase(null, "Chat");
    w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
    j.ensureJobStates(dbId);
    const id = j.addJob(dbId, { title: "Element", instruction: "Baue es." });
    j.moveJob(id, "Zur Prüfung");

    // A question: answered quickly from what is known (no worker) — in the chat at once, the answer a moment later.
    let asked = "";
    c.useChatAi(async (prompt) => {
      asked = prompt;
      return { answer: "Im Backend unter **Inhalte**.", needsCode: true };
    });
    await c.sendJobChat(id, { text: "Wo pflegt man das?", mode: "ask" }, deps);
    assert.equal(told.length, 0, "no worker for a quick answer");
    await c.quickAnswersDone();
    let chat = await c.jobChat(id, deps);
    assert.deepEqual([chat[0].status, chat[0].answer, chat[0].quick, chat[0].needsCode], ["done", "Im Backend unter **Inhalte**.", true, true]);
    assert.match(asked, /Job „Element“[\s\S]*Baue es\.[\s\S]*## Die Frage\nWo pflegt man das\?/);
    c.useChatAi(async () => {
      throw new Error("offline");
    });
    await c.sendJobChat(id, { text: "Und das?", mode: "ask" }, deps);
    await c.quickAnswersDone();
    chat = await c.jobChat(id, deps);
    assert.equal(chat[1].status, "failed");
    assert.match(chat[1].answer!, /offline/);
    c.useChatAi(undefined);

    // Asked "in the code": a worker reads it.
    await c.sendJobChat(id, { text: "Wie pflegt der Redakteur das?", mode: "ask", deep: true }, deps);
    assert.equal(j.stateOf(id), "Zur Prüfung");
    chat = (await c.jobChat(id, deps)).slice(2);
    assert.equal(chat[0].status, "working");
    Object.assign(runs.get(chat[0].run!)!, { status: "done", summary: "Im Backend." });
    chat = (await c.jobChat(id, deps)).slice(2);
    assert.equal(chat[0].answer, "Im Backend.");

    await c.sendJobChat(id, { text: "Überschrift fett", mode: "work", skip: true }, deps);
    assert.equal(j.stateOf(id), "In Arbeit");
    assert.match(told.at(-1)!, /nur diese[\s\S]*Überschrift fett/);
    chat = (await c.jobChat(id, deps)).slice(2);
    Object.assign(runs.get(chat[1].run!)!, { status: "done", summary: "Fett." });
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Zur Prüfung", "no checker");
    assert.match(String(w.getPage(id)!.props[j.JOB.verdict]), /not checked/);

    // Feedback from the chat: the checkers keep the commit they checked last — the next review looks at what changed since, not at all of it
    const rounds = await import("@/plugins/workspace/checker-rounds");
    rounds.keepChecked(id, "review", "abc1234", 1);

    // Only QA afterwards (a pull, a fix for QA): Code Review is skipped and keeps its verdict, the round goes straight to QA
    w.setCell(id, j.JOB.verdicts, JSON.stringify({ review: "pass", qa: "pass" }));
    await c.sendJobChat(id, { text: "Pull main und mach QA noch einmal", mode: "work", checks: "last" }, deps);
    assert.equal(j.stateOf(id), "In Arbeit");
    assert.match(told.at(-1)!, /Pull main[\s\S]*nur der letzte Prüfer des Teams \(QA\)/);
    chat = (await c.jobChat(id, deps)).slice(2);
    assert.deepEqual([chat[2].skip, chat[2].checks], [false, "last"]);
    Object.assign(runs.get(chat[2].run!)!, { status: "done", summary: "Gepullt." });
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "QA", "straight to the last checker");
    assert.equal(JSON.parse(String(w.getPage(id)!.props[j.JOB.verdicts])).review, "pass", "Code Review's verdict stays");
    assert.equal(rounds.lastChecked(id, "review"), "abc1234");

    // Feedback with both checkers: the verdicts start over, what was checked stays — Code Review goes on from its commit
    runs.get(Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[j.JOB.run]))![1]))!.status = "done";
    j.moveJob(id, "Zur Prüfung");
    await c.sendJobChat(id, { text: "Den Befund aus dem MR umsetzen", mode: "work", checks: "all" }, deps);
    assert.equal(w.getPage(id)!.props[j.JOB.verdicts] ?? null, null, "a new verdict from each");
    assert.equal(rounds.lastChecked(id, "review"), "abc1234", "incremental: it checks what changed since");

    // A start from scratch (no chat): all anew
    runs.get(Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[j.JOB.run]))![1]))!.status = "done";
    j.moveJob(id, "Ready");
    await j.dispatchJob(id, deps);
    assert.equal(rounds.lastChecked(id, "review"), null);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a test link: up when its page answers, down when nothing listens", async () => {
  const { checkLink } = await import("@/plugins/workspace/link-check");
  const server = http.createServer((q, r) => void r.writeHead(q.url === "/ok" ? 200 : 404).end());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  assert.deepEqual(await checkLink(`${base}/ok`), { ok: true, status: 200 });
  assert.deepEqual(await checkLink(`${base}/no`), { ok: false, status: 404 });
  await new Promise((r) => server.close(r));
  assert.deepEqual(await checkLink(`${base}/ok`), { ok: false, status: null });
});
