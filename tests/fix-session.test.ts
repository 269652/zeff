import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zeff-fix-")), "zeff.db");

test("a dead test link is handed to a code session once, and its report is kept", async () => {
  const j = await import("@/plugins/workspace/jobs");
  const w = await import("@/plugins/workspace/store");
  const f = await import("@/plugins/workspace/fix-session");
  const runs = new Map<number, { status: string; todoId: number; summary: string | null; error: string | null; result: string | null }>();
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
  const dbId = j.createJobsDatabase(null, "Fix");
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const id = j.addJob(dbId, { title: "Story", instruction: "x" });
  w.setCell(id, j.JOB.howto, "- [Story](http://127.0.0.1:1/story) — Tabs");
  const first = await f.startFix(id, "test-links", deps);
  assert.match(told[0], /http:\/\/127\.0\.0\.1:1\/story \(keine Verbindung\)/);
  assert.deepEqual(await f.startFix(id, "test-links", deps), first, "no second session while one works");
  Object.assign(runs.get(first.run)!, { status: "done", summary: "Storybook gestartet." });
  assert.deepEqual(await f.fixState(id, "test-links", deps), { run: first.run, status: "done", said: "Storybook gestartet." });
  await assert.rejects(f.startFix(id, "job-failed", deps), /nothing to fix/);
});

test("a report from before is marked old while a new round runs or is to come", async () => {
  const { oldReport } = await import("@/plugins/workspace/jobs");
  const gates = ["Code Review", "QA"];
  assert.equal(oldReport("Code Review", gates, "QA"), true);
  assert.equal(oldReport("QA", gates, "Code Review"), false);
  assert.equal(oldReport("QA", gates, "QA"), true);
  assert.equal(oldReport("In Arbeit", gates, "Code Review"), true);
  assert.equal(oldReport("Zur Prüfung", gates, "QA"), false);
});

test("a model chosen on a job goes to the workers it starts afterwards", async () => {
  const { keepJobModel, jobModel } = await import("@/plugins/workspace/job-model");
  const j = await import("@/plugins/workspace/jobs");
  const w = await import("@/plugins/workspace/store");
  const f = await import("@/plugins/workspace/fix-session");
  const dbId = j.createJobsDatabase(null, "Model");
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const id = j.addJob(dbId, { title: "M", instruction: "x" });
  w.setCell(id, j.JOB.howto, "- [Seite](http://127.0.0.1:1/x) — x");
  keepJobModel(id, "mai-code-2");
  let got: string | undefined;
  await f.startFix(id, "test-links", { addTodo: () => ({ id: 1 }), dispatch: (_t: number, v: { model?: string }) => ((got = v.model), { id: 2 }), run: () => undefined, closeTodo: () => {} } as never);
  assert.equal(got, "mai-code-2");
  keepJobModel(id, "");
  assert.equal(jobModel(id), null);
});
