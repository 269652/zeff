import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Self-repair coverage (docs/kernel-and-os.md, phase 1): failures that only went to the console are problems now (a job on the clock, a
 * sync flow that ends saying it didn't work, a check that couldn't be asked), each with whose it is; an outside answer in a new shape is
 * kept with a redacted sample; the plugins' probes record and end problems; flows waiting for permissions are found and granted at once;
 * Zeff repairs a part in its own language by itself, on trial — rolled back when it comes back, kept after a quiet week.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "llm", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  return { p: await import("@/lib/problems") };
}

const mine = async (kind: string, ref: string) => (await import("@/lib/problems")).listProblems({ all: true }).filter((x) => x.kind === kind && x.ref === ref);

test("new kinds and an owner: kept with the problem, the first one known stays; an outside answer in a new shape is kept redacted", async () => {
  const { p } = await world();
  const id = p.recordProblem({ kind: "task", ref: "news:feeds", title: "The job feeds failed", error: "boom", owner: { layer: "app", plugin: "news", part: "task feeds" } })!;
  assert.deepEqual(p.getProblem(id)!.owner, { layer: "app", plugin: "news", part: "task feeds" });
  p.recordProblem({ kind: "task", ref: "news:feeds", title: "The job feeds failed", error: "boom" });
  assert.equal(p.getProblem(id)!.owner?.plugin, "news", "an owner once known stays");
  assert.equal(p.getProblem(id)!.count, 2);

  const d = p.noteDrift({ part: "jira.boards", title: "Boards in a new shape", expected: "a list", got: { page: { items: [{ id: 1, lead: "ann.smith@example.com", token: "abcd1234efgh5678", auth: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig" }] }, key: "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFy" } })!;
  const drift = p.getProblem(d)!;
  assert.equal(drift.kind, "drift");
  assert.ok(drift.detail.sample, "a sample is kept");
  for (const secret of ["ann.smith@example.com", "abcd1234efgh5678", "eyJhbGciOiJIUzI1NiJ9", "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFy"]) assert.ok(!drift.detail.sample!.includes(secret), `redacted: ${secret}`);
  assert.match(drift.detail.sample!, /<email>/);
  assert.match(drift.detail.sample!, /items/, "its shape stays readable");
  assert.match(p.developerReport(drift), /## What came \(sample, redacted\)/);
  const { problemBlock } = await import("@/rsi/repair");
  assert.match(problemBlock(drift), /What came \(sample, redacted\)/);
});

test("whose a problem is: a flow in a package is that app's, a built-in sync or a server call is the kernel's", async () => {
  await world();
  const { ownerOf } = await import("@/rsi/owners");
  assert.equal((await ownerOf({ kind: "flow", ref: "12:movie.enrich", owner: null })).layer, "app");
  assert.equal((await ownerOf({ kind: "lambda", ref: "t.x", owner: null })).layer, "app");
  assert.equal((await ownerOf({ kind: "sync", ref: "flow:mail.sync", owner: null })).layer, "app");
  assert.equal((await ownerOf({ kind: "sync", ref: "jira", owner: null })).layer, "kernel");
  assert.equal((await ownerOf({ kind: "action", ref: "saveThing", owner: null })).layer, "kernel");
  assert.deepEqual(await ownerOf({ kind: "probe", ref: "team-setup:jira-connected", owner: null }), { layer: "app", plugin: "team-setup", part: "probe jira-connected" });
});

test("a job on the clock that fails is a problem of its plugin, with its stack; one that runs well again ends it", async () => {
  await world();
  const { scheduledTasks, runScheduledTasks } = await import("@/lib/plugin-kit/scheduled-tasks");
  let fail = true;
  scheduledTasks.contribute("core", [
    {
      id: "flaky",
      run: () => {
        if (fail) throw new Error("the feed answered 500");
      },
    },
    { id: "held", safeModeOff: true, run: () => {} },
  ]);
  const r = await runScheduledTasks();
  assert.ok(r.failed >= 1);
  const [one] = await mine("task", "core:flaky");
  assert.ok(one, "kept as a problem");
  assert.match(one.error, /answered 500/);
  assert.ok(one.detail.stack);
  assert.deepEqual(one.owner, { layer: "os", plugin: "core", part: "task flaky" });
  fail = false;
  await runScheduledTasks();
  assert.equal((await mine("task", "core:flaky"))[0].status, "gone");
  const safe = await runScheduledTasks({ safe: true });
  assert.ok(safe.ran < r.ran, "safe mode: the tasks marked safeModeOff sit out");
  scheduledTasks.contribute("core", []);
});

test("a sync flow that runs to its end but says ok: false is a problem of its sync step; one that works ends it", async () => {
  await world();
  const s = await import("@/plugins/workspace/flows/store");
  const e = await import("@/plugins/workspace/flows/engine");
  const f = s.createFlow({ name: "probe.sync", sync: { label: "Probe sync" }, nodes: [{ id: "x", kind: "script", code: "return 1;" }], output: { ok: false, message: "Signed out of the service" } });
  const r = await e.runFlow(f);
  assert.equal(r.status, "done");
  const [one] = await mine("sync", "flow:probe.sync");
  assert.ok(one, "kept as a problem of its step");
  assert.equal(one.error, "Signed out of the service");
  assert.equal((await mine("flow", `${f.pageId}:probe.sync`)).length, 0, "the flow itself didn't fail");
  s.saveFlow(f.pageId, { ...s.getFlow(f.pageId)!, output: { ok: true } });
  await e.runFlow(s.getFlow(f.pageId)!);
  assert.equal((await mine("sync", "flow:probe.sync"))[0].status, "gone");
});

test("a check: alternatives with ||, && binding closer; one that can't be asked is a problem of its plugin", async () => {
  await world();
  const { holds, checkHolds } = await import("@/plugins/workspace/flows/view-actions");
  assert.equal(holds({ ok: false, configured: false }, "ok || !configured"), true);
  assert.equal(holds({ ok: false, configured: true }, "ok || !configured"), false);
  assert.equal(holds({ a: 1, b: 0, c: 1 }, "a && b || c"), true);
  assert.equal(holds({ a: 1, b: 0, c: 0 }, "a && b || c"), false);
  assert.equal(await checkHolds({ do: "no.such-action", is: "x" }, "setup step nothing", "team-setup"), false);
  const [one] = await mine("probe", "team-setup:setup step nothing");
  assert.ok(one, "the check that couldn't be asked is a problem");
  assert.equal(one.owner?.plugin, "team-setup");
});

test("a probe that doesn't hold is a problem of its plugin, saying what it read; it holds again: over", async () => {
  await world();
  const { runProbe, probeStates } = await import("@/rsi/probes");
  const probe = { plugin: "team-setup", version: "1.0.1", id: "agents-board-made", label: "The agents board is made", check: { do: "workspace.agents-board", with: {}, is: "board" }, every: 60, fix: "Make it in the setup.", href: "/setup" };
  const s1 = await runProbe(probe);
  assert.equal(s1.ok, false);
  const [one] = await mine("probe", "team-setup:agents-board-made");
  assert.ok(one);
  assert.match(one.error, /board = null/, "what it read");
  assert.equal(one.owner?.part, "probe agents-board-made");
  assert.equal(one.href, "/setup");
  assert.match(one.detail.note ?? "", /Make it in the setup/);
  (await import("@/plugins/workspace/agents-board")).ensureAgentsBoard();
  const s2 = await runProbe(probe);
  assert.equal(s2.ok, true);
  assert.equal((await mine("probe", "team-setup:agents-board-made"))[0].status, "gone");
  assert.equal(probeStates()["team-setup:agents-board-made"].ok, true, "how it went is kept");
});

test("flows waiting for permissions: found, all granted at once (only what each asked for), one Undo takes it back; the 🔔 shows them", async () => {
  await world();
  const s = await import("@/plugins/workspace/flows/store");
  const a = s.createFlow({ name: "asks.ai", nodes: [], requested: { ai: true } });
  const b = s.createFlow({ name: "asks.send", nodes: [], permissions: { ai: true }, requested: { send: true } });
  s.createFlow({ name: "asks.nothing", nodes: [] });
  const { flowsAwaitingPermissions, grantAllAsked } = await import("@/os/flow-permissions");
  const waiting = await flowsAwaitingPermissions();
  assert.deepEqual(waiting.map((f) => f.name).sort(), ["asks.ai", "asks.send"]);
  assert.ok(waiting.every((f) => f.asks.length === 1));

  const { osAttention } = await import("@/os/notifications");
  const bell = (await osAttention()).find((x) => x.kind === "permissions");
  assert.ok(bell, "the 🔔 shows them");
  assert.equal(bell!.flows?.length, 2);

  const { granted, undoId } = await grantAllAsked();
  assert.equal(granted.length, 2);
  assert.equal(s.getFlow(a.pageId)!.permissions.ai, true);
  assert.equal(s.getFlow(a.pageId)!.permissions.send, undefined, "nothing it didn't ask for");
  assert.equal(s.getFlow(b.pageId)!.permissions.send, true);
  assert.equal(s.getFlow(b.pageId)!.permissions.ai, true, "what it held stays");
  assert.equal(s.getFlow(b.pageId)!.requested, undefined);
  assert.deepEqual(await flowsAwaitingPermissions(), []);
  assert.ok(!(await osAttention()).some((x) => x.kind === "permissions"));

  assert.ok(undoId, "one undo entry");
  await (await import("@/plugins/workspace/undo")).undo(undoId!);
  assert.deepEqual((await flowsAwaitingPermissions()).map((f) => f.name).sort(), ["asks.ai", "asks.send"], "Undo: they ask again");
  await grantAllAsked([a.pageId]);
  assert.deepEqual((await flowsAwaitingPermissions()).map((f) => f.name), ["asks.send"], "only those named");
});

test("Self Improvement reads the problems: an open one is a finding, with whose it is", async () => {
  const { p } = await world();
  const id = p.recordProblem({ kind: "probe", ref: "team-setup:repos-there", title: "“The cloned projects are where Repos says” doesn't hold", error: "reposOk = false", owner: { layer: "app", plugin: "team-setup", part: "probe repos-there" } })!;
  const { kitHealth } = await import("@/plugins/workspace/kit-health");
  const h = await kitHealth();
  const f = h.findings.find((x) => x.key === `health.problem.${id}`);
  assert.ok(f);
  assert.equal(f!.kind, "problem");
  assert.match(f!.why, /team-setup/);
  assert.ok(h.counts.problem >= 1);
});

async function settled(id: number) {
  const { getProblem } = await import("@/lib/problems");
  for (let i = 0; i < 200 && getProblem(id)!.status === "fixing"; i++) await new Promise((r) => setTimeout(r, 20));
  return getProblem(id)!;
}

test("repairs by Zeff itself, on trial: a part of an app is handed over, its change held; it comes back → rolled back, not tried again; quiet a week → kept", async () => {
  const { p } = await world();
  const af = await import("@/rsi/auto-fix");
  // (the earlier tests' problems are kernel's or tried: only this one is for the AI — the others set aside)
  for (const x of p.listProblems()) p.setProblemStatus(x.id, "dismissed");
  const kernel = p.recordProblem({ kind: "action", ref: "saveThing", title: "A server call failed", error: "TypeError: x" })!;
  assert.equal(await af.mayAutoFix(p.getProblem(kernel)!), false, "Zeff's own code: never by itself");

  const id = p.recordProblem({ kind: "lambda", ref: "t.auto", title: "Function “t.auto” failed", error: "TypeError: y is undefined" })!;
  assert.equal(await af.mayAutoFix(p.getProblem(id)!), true);
  let round = 0;
  const ask = async () => (++round % 2 === 1 ? { calls: [{ tool: "workspace_create_page", args: { title: `Repair ${round}`, markdown: "x" } }], reply: "" } : { calls: [], reply: "It read y before it was set — changed that." });

  af.setAutoFix(false);
  assert.equal((await af.autoFixRound({ account: "default", ask })).started, null, "off: nothing started");
  af.setAutoFix(true);
  p.setProblemStatus(kernel, "dismissed");
  const r1 = await af.autoFixRound({ account: "default", ask });
  assert.equal(r1.started, id);
  const fixed = await settled(id);
  assert.equal(fixed.status, "fixed");
  assert.equal(fixed.fix?.auto, true);
  assert.equal(fixed.fix?.trial, true);
  assert.ok(fixed.fix?.undo);
  assert.ok(af.onTrial(fixed));
  assert.equal(fixed.fix?.countAtChange, fixed.count);
  assert.deepEqual(af.repairsOnTrial().map((x) => x.id), [id]);
  const { undoEntries } = await import("@/plugins/workspace/undo");
  assert.equal(undoEntries(100).find((e) => e.id === fixed.fix!.undo)?.held, true, "its change is held");
  const { osAttention } = await import("@/os/notifications");
  assert.ok((await osAttention()).some((x) => x.kind === "trial" && x.problemId === id), "the 🔔 offers Keep and Roll back");

  // It fails again: the change didn't hold — rolled back, and the problem waits for someone (no automatic try again).
  p.recordProblem({ kind: "lambda", ref: "t.auto", title: "Function “t.auto” failed", error: "TypeError: y is undefined" });
  p.partWentWell("lambda", "t.auto");
  assert.equal(p.getProblem(id)!.status, "gone", "a later success before the scheduler runs");
  const r2 = await af.autoFixRound({ account: "default", ask });
  assert.deepEqual(r2.rolledBack, [id]);
  const back = p.getProblem(id)!;
  assert.equal(back.status, "open");
  assert.ok(back.fix?.rolledBack && back.fix.autoFailed);
  assert.equal(undoEntries(100).find((e) => e.id === fixed.fix!.undo)?.undone, true, "its change taken back");
  assert.equal(await af.mayAutoFix(back), false);
  assert.equal(r2.started, null, "nothing else to try");

  // Another one, quiet for a week after its repair: kept.
  const id2 = p.recordProblem({ kind: "view", ref: "5:Board", title: "The view “Board” failed", error: "unknown element <grid2>" })!;
  const r3 = await af.autoFixRound({ account: "default", ask });
  assert.equal(r3.started, id2);
  const fixed2 = await settled(id2);
  assert.ok(af.onTrial(fixed2));
  const before = p.repairMetrics();
  p.partWentWell(fixed2.kind, fixed2.ref);
  const after = p.repairMetrics();
  assert.equal(after.verified, before.verified + 1);
  assert.ok(after.regressed >= 1, "the first failure returned even though rollback cleared its returned flag");
  assert.equal(after.medianToSuccessMs, Date.parse(p.getProblem(id2)!.fix!.verifiedAt!) - Date.parse(fixed2.firstAt));
  const r4 = await af.autoFixRound({ account: "default", ask, now: Date.now() + 8 * 864e5 });
  assert.deepEqual(r4.kept, [id2]);
  assert.ok(p.getProblem(id2)!.fix?.kept);
  // (kept: no longer on trial — but kept as a patch, its entry stays held: the Fixes tab switches it off and on)
  assert.equal(undoEntries(100).find((e) => e.id === fixed2.fix!.undo)?.held, true, "held for its patch");
  assert.equal((await (await import("@/rsi/patches")).listPatches()).find((x) => x.undo === fixed2.fix!.undo)?.state, "on", "its patch: on, no longer on trial");
  assert.equal(af.onTrial(p.getProblem(id2)!), false);
  assert.deepEqual(p.repairMetrics(), after, "keeping the change preserves the first success");

  // At most a few a day.
  for (let i = 0; i < 5; i++) p.recordProblem({ kind: "lambda", ref: `t.many${i}`, title: `Function t.many${i} failed`, error: "nope" });
  const started: number[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await af.autoFixRound({ account: "default", ask });
    if (!r.started) continue;
    started.push(r.started);
    await settled(r.started);
  }
  assert.ok(started.length <= af.MAX_PER_DAY - 2, `at most ${af.MAX_PER_DAY} a day (two were today already)`);
});
