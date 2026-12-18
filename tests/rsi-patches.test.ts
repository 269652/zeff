import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Fixes as patches (the Problems page's Fixes tab, src/rsi/patches.ts): a repair that changed something is kept as a patch — switched
 * off (what it changed taken back) and on again as often as you like, removed; the repairs from before there were patches taken in.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "llm", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  return import("@/lib/problems");
}

/** A broken flow (bench.ts) and the stand-in AI that repairs it: its one step that names a missing action replaced by a return. */
async function brokenFlow(tag: string) {
  const p = await world();
  const { FAULTS } = await import("@/rsi/bench");
  const planted = await FAULTS.find((f) => f.id === "flow-missing-action")!.plant(tag);
  const id = p.recordProblem({ kind: "flow", ref: planted.ref, title: `Flow ${tag} failed`, error: planted.error, owner: { layer: "app", plugin: "bench-plugin", part: "flow" } })!;
  let turn = 0;
  const ai = async () =>
    turn++ === 0
      ? { calls: [{ tool: "workspace_repro_test", args: { part: { kind: "flow", name: planted.ref.split(":").slice(1).join(":") }, name: "it works", expect: { ok: true } } }, { tool: "workspace_save_flow", args: { name: planted.ref.split(":").slice(1).join(":"), nodes: [{ id: "r", kind: "return", value: { ok: true } }] } }], reply: "" }
      : { calls: [], reply: "The step named a missing action — replaced it." };
  const pageId = Number(planted.ref.split(":")[0]);
  const { getFlow } = await import("@/plugins/workspace/flows/store");
  const repaired = () => !JSON.stringify(getFlow(pageId)?.nodes ?? []).includes("bench.nothere");
  return { p, id, ai, repaired };
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
};

test("a repair is kept as a patch: switched off takes it back, on brings it back — again and again; removed when off, it stays off and is gone", async () => {
  const { p, id, ai, repaired } = await brokenFlow("toggle");
  const { startProblemFix } = await import("@/rsi/repair");
  await startProblemFix(id, "default", ai as never);
  await until(() => p.getProblem(id)!.status !== "fixing");
  assert.equal(p.getProblem(id)!.status, "fixed");
  assert.ok(repaired());

  const patches = await import("@/rsi/patches");
  const [patch] = await patches.listPatches();
  assert.deepEqual({ problems: patch.problems, plugin: patch.plugin, origin: patch.origin, state: patch.state, undo: patch.undo }, { problems: [id], plugin: "bench-plugin", origin: "fix", state: "on", undo: p.getProblem(id)!.fix!.undo });

  for (let round = 0; round < 2; round++) {
    assert.equal((await patches.setPatchOn(patch.id, false)).state, "off");
    assert.equal(repaired(), false, "off: the flow as it was before the fix");
    assert.equal((await patches.setPatchOn(patch.id, true)).state, "on");
    assert.equal(repaired(), true, "on: the fix again");
  }
  assert.equal((await patches.setPatchOn(patch.id, true)).state, "on", "switched on when on: nothing happens");

  await patches.removePatch(patch.id);
  assert.equal(repaired(), false, "removed: what it changed taken back");
  assert.equal(await patches.getPatch(patch.id), null);
});

test("a patch whose entry was undone in the history says so and can only be removed; the repairs from before patches are taken in", async () => {
  const { p, id, ai, repaired } = await brokenFlow("history");
  const { startProblemFix } = await import("@/rsi/repair");
  await startProblemFix(id, "default", ai as never);
  await until(() => p.getProblem(id)!.status !== "fixing");
  const patches = await import("@/rsi/patches");
  const patch = (await patches.listPatches()).find((x) => x.problems.includes(id))!;
  const { undo } = await import("@/os/apps");
  await undo(patch.undo);
  assert.equal(repaired(), false);
  assert.equal((await patches.getPatch(patch.id))!.state, "elsewhere");
  await assert.rejects(patches.setPatchOn(patch.id, false), /taken back in the history/);
  await patches.removePatch(patch.id);

  // A repair from before there were patches: its problem's fix, its entry still there — taken in once, listed.
  const old = await brokenFlow("before");
  await startProblemFix(old.id, "default", old.ai as never);
  await until(() => old.p.getProblem(old.id)!.status !== "fixing");
  const made = (await patches.listPatches()).find((x) => x.problems.includes(old.id))!;
  const { getSqlite } = await import("@/db");
  getSqlite().prepare("delete from rsi_patches where id = ?").run(made.id);
  assert.equal(await patches.backfillPatches(), 1);
  assert.equal(await patches.backfillPatches(), 0, "once");
  const back = (await patches.listPatches()).find((x) => x.problems.includes(old.id))!;
  assert.equal(back.state, "on");
  assert.equal((await patches.setPatchOn(back.id, false)).state, "off");
  assert.equal(old.repaired(), false);
});
