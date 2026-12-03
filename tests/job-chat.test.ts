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

    await c.sendJobChat(id, { text: "Wie pflegt der Redakteur das?", mode: "ask" }, deps);
    assert.equal(j.stateOf(id), "Zur Prüfung");
    let chat = await c.jobChat(id, deps);
    assert.equal(chat[0].status, "working");
    Object.assign(runs.get(chat[0].run!)!, { status: "done", summary: "Im Backend." });
    chat = await c.jobChat(id, deps);
    assert.equal(chat[0].answer, "Im Backend.");

    await c.sendJobChat(id, { text: "Überschrift fett", mode: "work", skip: true }, deps);
    assert.equal(j.stateOf(id), "In Arbeit");
    assert.match(told.at(-1)!, /nur diese[\s\S]*Überschrift fett/);
    chat = await c.jobChat(id, deps);
    Object.assign(runs.get(chat[1].run!)!, { status: "done", summary: "Fett." });
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Zur Prüfung", "no checker");
    assert.match(String(w.getPage(id)!.props[j.JOB.verdict]), /not checked/);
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
