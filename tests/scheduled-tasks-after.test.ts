import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A scheduled task that follows a kind of change (`after`): it runs soon after such a change went quiet, in the account it was made in —
 * an agent board takes in a worker that finished then, not on the next minute. And never two turns of one task at once.
 */
setupTempData();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a task with `after` runs once a change of its topic went quiet — at most a while after the first — in that change's account; others don't", async () => {
  const { scheduledTasks, followChanges } = await import("@/lib/plugin-kit/scheduled-tasks");
  scheduledTasks.contribute("core:test-follow", [
    { id: "follows work", after: ["work"], run: () => undefined },
    { id: "by the clock only", run: () => undefined },
  ]);
  let listener: ((topic: "work" | "todos") => void) | null = null;
  let account = "a";
  const runs: { account: string; topic: string; tasks: string[]; at: number }[] = [];
  const t0 = Date.now();
  const stop = followChanges(
    (fn) => ((listener = fn), () => (listener = null)),
    () => account,
    (who, topic, tasks) => runs.push({ account: who, topic, tasks: tasks.map((x) => x.task.id), at: Date.now() - t0 }),
    { quietMs: 60, mostMs: 200 },
  );
  try {
    // A burst of changes: one turn, after it went quiet.
    for (let i = 0; i < 5; i++) {
      listener!("work");
      await sleep(10);
    }
    await sleep(120);
    assert.deepEqual(runs.map((r) => [r.account, r.topic, r.tasks]), [["a", "work", ["follows work"]]]);
    // A topic no task follows: nothing.
    listener!("todos");
    await sleep(100);
    assert.equal(runs.length, 1);
    // Changes that never go quiet: a turn at most `mostMs` after the first.
    runs.length = 0;
    const start = Date.now() - t0;
    for (let i = 0; i < 14; i++) {
      listener!("work");
      await sleep(25);
    }
    assert.ok(runs.length >= 1, "ran while the changes went on");
    assert.ok(runs[0].at - start <= 260, `within the most wait (${runs[0].at - start} ms)`);
    await sleep(120);
    // Another account's change: run in that account.
    runs.length = 0;
    account = "b";
    listener!("work");
    await sleep(120);
    assert.deepEqual(runs.map((r) => r.account), ["b"]);
  } finally {
    stop();
  }
  assert.equal(listener, null, "stopped following");
});

test("one task never runs twice at once: asked while it runs, it runs once more after — and the one asking waits for that", async () => {
  const { runScheduledTask } = await import("@/lib/plugin-kit/scheduled-tasks");
  let at = 0;
  let most = 0;
  let turns = 0;
  const task = {
    id: "slow",
    run: async () => {
      at++;
      most = Math.max(most, at);
      turns++;
      await sleep(40);
      at--;
    },
  };
  const first = runScheduledTask("core:test-once", task);
  await sleep(5);
  const second = runScheduledTask("core:test-once", task, "a change (work)");
  const third = runScheduledTask("core:test-once", task, "a change (work)");
  assert.deepEqual(await Promise.all([first, second, third]), [true, true, true]);
  assert.equal(most, 1, "never two at once");
  assert.equal(turns, 2, "the ones asked meanwhile: one more turn");
  // A failing one: its plugin's problem, false — and the next turn runs again.
  const failing = { id: "fails", run: () => Promise.reject(new Error("boom")) };
  assert.equal(await runScheduledTask("core:test-once", failing), false);
  assert.equal(await runScheduledTask("core:test-once", task), true);
});

test("the clock's turn waits for a task only so long: one that hangs is a problem and the others run — skipped while it still hangs, ended once through", async () => {
  const { scheduledTasks, runScheduledTasks } = await import("@/lib/plugin-kit/scheduled-tasks");
  const { listProblems } = await import("@/kernel/problems");
  let release: () => void = () => undefined;
  const ran: string[] = [];
  scheduledTasks.contribute("core:test-hang", [
    { id: "hangs", waitMs: 50, run: () => new Promise<void>((r) => ((release = r), ran.push("hangs"))) },
    { id: "after it", run: () => void ran.push("after it") },
  ]);
  const t0 = Date.now();
  await runScheduledTasks();
  assert.ok(Date.now() - t0 < 2000, "the turn went on");
  assert.deepEqual(ran.filter((x) => x === "hangs" || x === "after it"), ["hangs", "after it"]);
  const open = () => listProblems().filter((p) => p.ref === "core:test-hang:hangs");
  assert.equal(open().length, 1, "recorded as hanging");
  assert.match(open()[0].title, /hangs/);
  // The next turn: not waited for again, not started twice.
  ran.length = 0;
  const t1 = Date.now();
  await runScheduledTasks();
  assert.ok(Date.now() - t1 < 1000);
  assert.deepEqual(ran.filter((x) => x === "hangs" || x === "after it"), ["after it"]);
  release();
  await sleep(20);
  assert.equal(open().length, 0, "ended once through");
});
