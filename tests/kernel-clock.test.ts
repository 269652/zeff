import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * The kernel extracted (docs/kernel-and-os.md, phase 2): the kernel's clock runs turns and knows no feature — a turn that throws is a
 * problem, the next one comes all the same; the OS's scheduler runs the plugins' tasks (a fast lane for the watches) and their sync jobs,
 * each plugin bringing its own in the order the scheduler had them; the kernel's database takes the tables a layer above registers,
 * also into a database already open; the old paths still answer with the kernel's code.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Until `ok` holds (asked every few ms), at most 5 s. */
async function until(ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 5000; !ok() && Date.now() < end; ) await wait(3);
}
const problemsOf = async (kind: string, ref: string) => (await import("@/kernel/problems")).listProblems({ all: true }).filter((p) => p.kind === kind && p.ref === ref);

test("the clock: turns one after the other; a turn that throws is a problem and the next one comes; one that runs well ends it", async () => {
  const { every } = await import("@/kernel/clock");
  let n = 0;
  let fail = true;
  const seen: number[] = [];
  every("test.turns", { ms: 15, firstAfterMs: 0 }, async () => {
    n++;
    seen.push(n);
    if (fail && n === 2) throw new Error("turn two broke");
  });
  await until(() => n >= 4);
  assert.ok(n >= 4, `it went on after the failing turn (${n} turns)`);
  const [p] = await problemsOf("task", "clock:test.turns");
  assert.ok(p, "the failing turn is a problem");
  assert.equal(p.owner?.layer, "kernel");
  assert.equal(p.status, "gone", "the turns after it ran well: ended");
  // Started again (a hot reload): the newer work, on the one timer — six turns 15 ms apart take at least 75 ms (two timers: half that).
  const before = n;
  let other = 0;
  fail = false;
  every("test.turns", { ms: 15 }, () => {
    other++;
  });
  await until(() => other >= 1);
  const from = Date.now();
  await until(() => other >= 7);
  assert.equal(n, before, "the older work no longer runs");
  assert.ok(Date.now() - from >= 60, `one timer, not two (six turns in ${Date.now() - from} ms)`);
  every("test.turns", { ms: 1e9 }, () => {}); // (quiet for the rest of the file)
});

test("scheduled tasks: the fast lane every few seconds, the minute's once a minute; safe mode leaves out what is marked so", async () => {
  const { scheduledTasks, runScheduledTasks } = await import("@/lib/plugin-kit/scheduled-tasks");
  const ran: string[] = [];
  scheduledTasks.contribute("core:test", [
    { id: "fast", fast: true, run: () => void ran.push("fast") },
    { id: "minute", run: () => void ran.push("minute") },
    { id: "built", safeModeOff: true, run: () => void ran.push("built") },
  ]);
  await runScheduledTasks({ fast: true });
  assert.deepEqual(ran, ["fast"]);
  ran.length = 0;
  await runScheduledTasks({ safe: true });
  assert.deepEqual(ran, ["minute"]);
  ran.length = 0;
  // A task that fails is a problem of its own (Zeff's own: the OS's), ended once it runs well again.
  let broken = true;
  scheduledTasks.contribute("core:test", [{ id: "flaky", run: () => { if (broken) throw new Error("no"); } }]);
  assert.equal((await runScheduledTasks()).failed, 1);
  const [p] = await problemsOf("task", "core:test:flaky");
  assert.equal(p.owner?.layer, "os");
  broken = false;
  await runScheduledTasks();
  assert.equal((await problemsOf("task", "core:test:flaky"))[0].status, "gone");
  scheduledTasks.contribute("core:test", []);
});

test("the plugins bring their sync jobs — the scheduler's list as it was, in its order; the Workspace its watches, fast and not in safe mode", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  const { syncJobs } = await import("@/lib/plugin-kit/sync-jobs");
  const jobs = syncJobs.all().flatMap((c) => c.impl).sort((a, b) => a.order - b.order);
  assert.deepEqual(
    jobs.map((j) => j.name),
    ["jira", "calendar", "whatsapp", "signal", "keep", "gcalendar", "drivebackup", "drivedocs", "localdocs", "teams", "mail", "gitlab", "boards", "recap"],
  );
  assert.deepEqual(jobs.filter((j) => j.direct).map((j) => j.name), ["teams", "mail", "gitlab"], "run here: the scheduler keeps how they went");
  for (const j of jobs) assert.equal(typeof j.settings().syncMinutes, "number", `${j.name}: its settings answer`);
  const { scheduledTasks } = await import("@/lib/plugin-kit/scheduled-tasks");
  const watches = scheduledTasks.list().find((c) => c.plugin === "workspace")?.impl.find((t) => t.id === "watches");
  assert.ok(watches?.fast && watches.safeModeOff);
});

test("the kernel's database: a layer's tables registered after it opened are made in it at once; the old path still has the Workspace's", async () => {
  const { getSqlite, registerTables } = await import("@/db");
  const sqlite = getSqlite();
  const has = (t: string) => !!sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(t);
  assert.ok(has("ws_pages") && has("ws_versions"), "the Workspace's tables");
  let made = 0;
  registerTables("test-layer", (d) => {
    made++;
    d.exec("create table if not exists test_layer_things (id integer primary key)");
  });
  assert.ok(has("test_layer_things"));
  registerTables("test-layer", () => {
    made++;
  });
  assert.equal(made, 1, "registered again (a hot reload): not again in the open ones");
});

test("the old paths answer with the kernel's code: one module, not a copy", async () => {
  assert.equal((await import("@/lib/prefs")).getPref, (await import("@/kernel/storage/prefs")).getPref);
  assert.equal((await import("@/lib/problems")).recordProblem, (await import("@/kernel/problems")).recordProblem);
  assert.equal((await import("@/db/accounts")).withAccount, (await import("@/kernel/storage/accounts")).withAccount);
  assert.equal((await import("@/plugins/drivers")).automationUp, (await import("@/kernel/connections/chrome")).automationUp);
  assert.equal((await import("@/lib/ext/plugin-settings")).seal, (await import("@/kernel/seal")).seal);
  const k = await import("@/kernel");
  assert.equal(typeof k.every, "function");
  assert.equal(typeof k.registerTables, "function");
});
