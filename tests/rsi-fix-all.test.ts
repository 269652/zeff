import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Fix all (the Problems page): the open problems handed to the assistant in ONE session — it is shown all of them side by side and
 * asked to repair a cause they share once; each problem then checked red before / green after on its own, said fixed or open, and
 * noted in the ledger; what it changed is one undo entry.
 */
test("Fix all hands the open problems to the AI in one session: one request with all of them, one undo entry, each checked and noted on its own", async () => {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "llm", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  const p = await import("@/lib/problems");
  const { FAULTS } = await import("@/rsi/bench");
  const fault = FAULTS.find((f) => f.id === "flow-missing-action")!;
  const a = await fault.plant("first");
  const b = await fault.plant("second");
  const c = await fault.plant("third");
  const ids = [a, b, c].map((x, i) => p.recordProblem({ kind: "flow", ref: x.ref, title: `Flow ${i} failed`, error: "There is no action “bench.nothere”.", owner: { layer: "app", plugin: "bench", part: "flow" } })!);

  // The stand-in AI: asked once, it repairs two of the three flows in that one turn, then says what it did.
  const asked: string[] = [];
  let turn = 0;
  const ai = async (prompt: string) => {
    if (turn++ === 0) {
      asked.push(prompt);
      const save = (ref: string) => ({ tool: "workspace_save_flow", args: { name: ref.split(":").slice(1).join(":"), nodes: [{ id: "r", kind: "return", value: { ok: true } }] } });
      const test = (ref: string) => ({ tool: "workspace_repro_test", args: { part: { kind: "flow", name: ref.split(":").slice(1).join(":") }, name: "it works", expect: { ok: true } } });
      return { calls: [test(a.ref), save(a.ref), test(b.ref), save(b.ref)], reply: "" };
    }
    return { calls: [], reply: `- ${ids[0]}, ${ids[1]}: the step named a missing action — taken out.\n- ${ids[2]}: left as it was.` };
  };
  const { startProblemsFix } = await import("@/rsi/repair");
  const started = await startProblemsFix(ids, "default", ai as never);
  assert.deepEqual(started.ids, ids);
  assert.ok(ids.every((id) => p.getProblem(id)!.status === "fixing"), "all of them being repaired at once");
  assert.equal((await startProblemsFix(ids, "default", ai as never)).job, started.job, "pressed again while it runs: the same job");
  for (let i = 0; i < 400 && ids.some((id) => p.getProblem(id)!.status === "fixing"); i++) await new Promise((r) => setTimeout(r, 20));

  // What the box shows: each problem checked first, the AI's steps, each checked again — in that order, as the job's steps.
  const { chatJob } = await import("@/plugins/workspace/chat-jobs");
  const steps = chatJob(started.job)!.steps;
  const kinds = steps.map((x) => (x.tool === "zeff.check-before" ? "before" : x.tool.startsWith("zeff.after-") ? "after" : x.tool === "zeff.group" ? "group" : "ai"));
  assert.deepEqual(kinds, ["before", "before", "before", "group", "ai", "ai", "ai", "ai", "after", "after", "after"]);
  assert.deepEqual(steps.slice(-3).map((x) => x.tool), ["zeff.after-works", "zeff.after-works", "zeff.after-fails"], "each problem's outcome said as such");
  assert.match(steps[0].summary, new RegExp(`^${ids[0]} · Flow 0 failed — fails`));
  assert.deepEqual(steps.slice(-3).map((x) => x.ok), [true, true, false], "the one that still fails marked");
  assert.equal(asked.length, 1, "one session");
  for (const id of ids) assert.match(asked[0], new RegExp(`Problem ${id}:`), "each problem in the one request");
  assert.match(asked[0], /in common/, "told to look for a cause they share");

  const [pa, pb, pc] = ids.map((id) => p.getProblem(id)!);
  assert.equal(pa.status, "fixed");
  assert.equal(pb.status, "fixed");
  assert.equal(pc.status, "open", "its own check still fails: open, not fixed by the others' change");
  assert.ok(pa.fix?.undo && pa.fix.undo === pb.fix?.undo && pb.fix.undo === pc.fix?.undo, "one undo entry for all of it");
  assert.deepEqual([pc.fix?.check?.reproduced, pc.fix?.check?.ok], [true, false], "red before, still red after");
  assert.deepEqual([pa.fix?.check?.reproduced, pa.fix?.check?.ok], [true, true], "red before, green after");

  const { ledger } = await import("@/rsi/ledger");
  assert.equal(ledger().length, 3, "each noted for the benchmark");
  assert.deepEqual(ledger().map((l) => l.ended).sort(), ["changed", "changed", "failed"]);

  const fixes = await (await import("@/rsi/patches")).listPatches();
  assert.equal(fixes.length, 1, "one patch for the one session");
  assert.deepEqual([fixes[0].problems, fixes[0].origin, fixes[0].undo], [ids, "fix-all", pa.fix!.undo]);

  await assert.rejects(startProblemsFix([pa.id + 1000], "default", ai as never), /no open problem/);
});

test("many problems go in groups of related ones, one turn each — the later told what the earlier found; one handed to the developer is said so, not counted as working", async () => {
  const p = await import("@/lib/problems");
  for (const x of p.listProblems({ all: true })) p.setProblemStatus(x.id, "dismissed");
  // Seven pages of Zeff's own code that failed (one group of five, one of two) and a sync of a plugin.
  const pages = Array.from({ length: 7 }, (_, i) => p.recordProblem({ kind: "page", ref: `/p${i}/page`, title: `The page /p${i}/page failed`, error: `TypeError: x${i} is undefined`, owner: { layer: "kernel" } })!);
  const sync = p.recordProblem({ kind: "sync", ref: "clock", title: "Sync clock failed", error: "signed out", owner: { layer: "app", plugin: "clock-plugin" } })!;
  const asked: string[] = [];
  let first = true;
  const ai = async (prompt: string) => {
    // (each group's turn: its first answer hands the first page of the request to the developer; then its words)
    if (!prompt.includes("Was du in dieser Antwort schon getan hast")) {
      asked.push(prompt);
      const id = Number(/Problem (\d+):/.exec(prompt.split("# Gespräch")[1] ?? prompt)?.[1]);
      if (first && pages.includes(id)) {
        first = false;
        return { calls: [{ tool: "workspace_problem_for_developer", args: { problem: id, analysis: "The page reads a value that isn't there." } }], reply: "" };
      }
      return { calls: [], reply: "Nothing to change in what was built in Zeff." };
    }
    return { calls: [], reply: "One for the developer; the rest is Zeff's own code too." };
  };
  const { startProblemsFix, fixGroups, FIX_GROUP_MAX } = await import("@/rsi/repair");
  assert.deepEqual(fixGroups([...pages, sync].map((id) => p.getProblem(id)!)).map((g) => g.length), [FIX_GROUP_MAX, 2, 1]);
  const started = await startProblemsFix([...pages, sync], "default", ai as never);
  for (let i = 0; i < 400 && [...pages, sync].some((id) => p.getProblem(id)!.status === "fixing"); i++) await new Promise((r) => setTimeout(r, 20));

  assert.equal(asked.length, 3, "a turn per group");
  assert.match(asked[1], /Earlier in this session/, "the next group is told what the earlier found");
  assert.doesNotMatch(asked[0], /Earlier in this session/);
  const { chatJob } = await import("@/plugins/workspace/chat-jobs");
  const steps = chatJob(started.job)!.steps;
  assert.equal(steps.filter((x) => x.tool === "zeff.group").length, 3);
  const after = steps.filter((x) => x.tool.startsWith("zeff.after-")).map((x) => x.tool);
  assert.equal(after.filter((x) => x === "zeff.after-developer").length, 1, "the one handed over said so");
  assert.equal(after.filter((x) => x === "zeff.after-works").length, 0, "nothing counted as working that wasn't checked");
  assert.equal(after.filter((x) => x === "zeff.after-unchanged").length, 7);
  assert.equal(pages.filter((id) => p.getProblem(id)!.status === "developer").length, 1);
});
