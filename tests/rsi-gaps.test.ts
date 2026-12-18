import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * What makes the repairer measurable and better (docs/rsi.md, "Measured, not believed"): a repair is checked red → green outside the
 * AI; a change that hides the failure is named by the guard and not kept by itself; on trial up to three tries, each one that didn't
 * count taken back and the next told why; what held is remembered for the next problem like it; what the rules did is weighed; planted
 * faults measure it all (bench.ts) and a better prompt becomes a proposal (harness.ts).
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "llm", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  const p = await import("@/lib/problems");
  // (only the bench's problems are for the AI here)
  for (const x of p.listProblems()) p.setProblemStatus(x.id, "dismissed");
  return { p };
}

const GOOD_LAMBDA = "export async function handler(event) {\n  return { result: event.a + event.b };\n}\n";

/** The problem being repaired now, and the call that repairs it for real. */
async function repairCall() {
  const { listProblems } = await import("@/lib/problems");
  const p = listProblems({ all: true }).find((x) => x.status === "fixing")!;
  if (p.kind === "view") {
    const [db, ...rest] = p.ref.split(":");
    return { tool: "workspace_update_database", args: { database: Number(db), operations: [{ op: "update_view", view: rest.join(":"), template: "<list><b>{{ title }}</b></list>" }] } };
  }
  if (p.kind === "lambda") return { tool: "workspace_save_lambda", args: { manifest: { name: p.ref, label: "Sum", what: "Adds two numbers.", kind: "function", output: { type: "object" } }, files: { "index.mjs": GOOD_LAMBDA } } };
  return { tool: "workspace_save_flow", args: { name: p.ref.split(":").slice(1).join(":"), nodes: [{ id: "r", kind: "return", value: { ok: true } }] } };
}

/** Strict TDD, as the repair prompt says: the test that fails now first, then the change — the calls of a real repair. */
async function repairCalls() {
  const c = await repairCall();
  if (c.tool === "workspace_update_database") return [c];
  const { listProblems } = await import("@/lib/problems");
  const p = listProblems({ all: true }).find((x) => x.status === "fixing")!;
  return [{ tool: "workspace_repro_test", args: { part: { kind: p.kind === "lambda" ? "lambda" : "flow", name: p.kind === "lambda" ? p.ref : p.ref.split(":").slice(1).join(":") }, name: "it works", expect: { ok: true } } }, c];
}

/** A stand-in AI: each try, first its calls, then what it says. `doFor(n)`: what it does in its n-th try. */
function standIn(doFor: (n: number, prompt: string) => Promise<{ tool: string; args: unknown }[]>) {
  let round = 0;
  return async (prompt: string) => {
    round++;
    if (round % 2 === 0) return { calls: [], reply: `Try ${round / 2}: put the part right.` };
    return { calls: await doFor((round + 1) / 2, prompt), reply: "" };
  };
}

test("the guard names a change that hides a failure; a plain fix it lets pass", async () => {
  const { guardDiffs } = await import("@/rsi/guard");
  const swallowed = guardDiffs([{ kind: "lambda", label: "index.mjs", before: "const r = await run();\nreturn r;", after: "try { const r = await run(); return r; } catch (e) { return {}; }" }]);
  assert.match(swallowed.join(), /caught and dropped/);
  assert.match(guardDiffs([{ kind: "flow", label: "", before: '{"action":"x"}', after: '{"action":"x","onError":"continue"}' }]).join(), /goes on after an error/);
  assert.match(guardDiffs([{ kind: "lambda", label: "", before: "if (!x) throw new Error('no x');\nreturn x;", after: "return x;" }]).join(), /fails out loud less often/);
  assert.match(guardDiffs([{ kind: "plugin", label: "", before: '{"probes": [1], "name": "a"}', after: '{"name": "a"}' }]).join(), /check, probe or test taken out/);
  assert.deepEqual(guardDiffs([{ kind: "lambda", label: "", before: "return { result: event.a + ;", after: "return { result: event.a + event.b };" }]), [], "a plain fix: nothing named");
});

test("repair memory: an error's shape without names and numbers; the closest repairs that held, the same kind first", async () => {
  const m = await import("@/rsi/memory");
  assert.equal(m.signature('TypeError: Cannot read “items” of undefined at line 12'), m.signature('TypeError: Cannot read “rows” of undefined at line 40'));
  m.rememberRepair({ kind: "lambda", error: "TypeError: Cannot read “items” of undefined", title: "Function a failed" }, "It read items before the answer came — waited for it.");
  m.rememberRepair({ kind: "view", error: "unknown element <grid2>", title: "View b failed" }, "Used <grid> instead of <grid2>.");
  const near = m.similarRepairs({ kind: "lambda", error: "TypeError: Cannot read “list” of undefined" });
  assert.equal(near[0]?.lesson, "It read items before the answer came — waited for it.");
  assert.ok(!near.some((l) => l.kind === "view"), "an unlike one isn't offered");
  const { experience } = await import("@/rsi/repair");
  const said = await experience({ kind: "lambda", error: "TypeError: Cannot read “x” of undefined" } as never, [{ n: 1, at: "", undo: 1, reply: "changed the label", check: { checked: true, reproduced: true, ok: false, why: "still undefined" }, kept: false }]);
  assert.match(said, /Repairs that held before/);
  assert.match(said, /try 1: changed the label → still fails: still undefined/);
});

test("what the rules did: helped when the situation went away after a few days, persisting when it stayed; weak below a quarter", async () => {
  const { effectsOf, SETTLE_DAYS } = await import("@/rsi/effects");
  const old = new Date(Date.now() - (SETTLE_DAYS + 1) * 864e5).toISOString();
  const list = [
    ...[1, 2, 3, 4, 5].map((i) => ({ at: old, rule: "weak", intent: "repair", subject: `flow:${i}`, situation: "fails" })),
    { at: old, rule: "good", intent: "repair", subject: "flow:9", situation: "fails" },
    { at: new Date().toISOString(), rule: "good", intent: "repair", subject: "flow:10", situation: "fails" },
  ];
  const now = [1, 2, 3, 4, 5].map((i) => ({ subject: `flow:${i}`, kind: "fails" }));
  const e = Object.fromEntries(effectsOf(list, now).map((x) => [x.rule, x]));
  assert.deepEqual([e.weak.persisting, e.weak.helped, e.weak.weak], [5, 0, true]);
  assert.deepEqual([e.good.helped, e.good.unknown, e.good.weak], [1, 1, false]);
  assert.ok(e.good.weight > e.weak.weight);
});

test("auto-fix notes what it does (effects); a repair the guard named isn't kept after a quiet week", async () => {
  const { p } = await world();
  const af = await import("@/rsi/auto-fix");
  af.setAutoFix(true);
  const id = p.recordProblem({ kind: "lambda", ref: "t.noted", title: "Function “t.noted” failed", error: "TypeError: q" })!;
  const ask = standIn(async () => [{ tool: "workspace_create_page", args: { title: "Noted", markdown: "x" } }]);
  const r = await af.autoFixRound({ account: "default", ask });
  assert.equal(r.started, id);
  for (let i = 0; i < 200 && p.getProblem(id)!.status === "fixing"; i++) await new Promise((res) => setTimeout(res, 20));
  const { interventions } = await import("@/rsi/effects");
  assert.ok(interventions().some((x) => x.rule === "auto-fix" && x.subject === "lambda:t.noted"));
  const fixed = p.getProblem(id)!;
  assert.ok(af.onTrial(fixed));
  p.setProblemStatus(id, fixed.status, { ...fixed.fix!, guard: ["lambda “t.noted”: an error is caught and dropped"] });
  const later = await af.autoFixRound({ account: "default", ask, now: Date.now() + 8 * 864e5 });
  assert.ok(!later.kept.includes(id), "named by the guard: it waits for a person");
});

test("the bench: planted faults reproduced red, repaired green, nothing beside them broken — and a later Keep remembers", async () => {
  await world();
  const { runBench } = await import("@/rsi/bench");
  const r = await runBench({ account: "default", ask: standIn(async () => await repairCalls()), tag: "ok" });
  assert.deepEqual(
    r.runs.map((x) => [x.id, x.reproduced, x.repaired, x.tries, x.takenBack, x.regressed, x.error ?? ""]),
    [
      ["view-unknown-element", true, true, 1, 0, false, ""],
      ["lambda-does-not-load", true, true, 1, 0, false, ""],
      ["flow-missing-action", true, true, 1, 0, false, ""],
    ],
  );
  assert.equal(r.score.repaired, 3);
  const { listProblems } = await import("@/lib/problems");
  const fixed = listProblems({ all: true }).find((x) => x.kind === "view" && x.status === "fixed")!;
  assert.equal(fixed.fix?.check?.reproduced, true);
  assert.equal(fixed.fix?.check?.ok, true);
  const { keepRepair } = await import("@/rsi/auto-fix");
  await keepRepair(fixed.id);
  const { lessons } = await import("@/rsi/memory");
  assert.ok(lessons().some((l) => l.kind === "view" && /put the part right/.test(l.lesson)), "what held is remembered");
});

test("on trial: a try whose check still fails is taken back and the next one told why; none counts → all back, it waits for someone", async () => {
  await world();
  const { runBench, FAULTS } = await import("@/rsi/bench");
  const flow = FAULTS.filter((f) => f.id === "flow-missing-action");
  const prompts: string[] = [];
  // (first it changes something else — the flow still fails — then the flow)
  const second = standIn(async (n, prompt) => {
    prompts.push(prompt);
    return n === 1 ? [{ tool: "workspace_create_page", args: { title: "Notes on the flow", markdown: "x" } }] : await repairCalls();
  });
  const r = await runBench({ account: "default", ask: second, faults: flow, tag: "retry" });
  assert.deepEqual([r.runs[0].repaired, r.runs[0].tries, r.runs[0].takenBack], [true, 2, 1]);
  assert.match(prompts[1], /Tries of this repair that did NOT work/);
  assert.match(prompts[1], /still fails: There is no action/);
  const { livePages } = await import("@/plugins/workspace/store");
  assert.ok(!livePages().some((x) => x.title === "Notes on the flow"), "the try that didn't count was taken back");

  const never = standIn(async () => [{ tool: "workspace_create_page", args: { title: "Elsewhere", markdown: "x" } }]);
  const r2 = await runBench({ account: "default", ask: never, faults: flow, tag: "never" });
  assert.deepEqual([r2.runs[0].repaired, r2.runs[0].tries, r2.runs[0].takenBack], [false, 3, 3]);
  assert.match(r2.runs[0].error ?? "", /None of the 3 tries repaired it/);
  const { listProblems } = await import("@/lib/problems");
  const p = listProblems({ all: true }).find((x) => x.ref.endsWith("bench-flow-never0"))!;
  assert.equal(p.status, "open");
  assert.equal(p.fix?.undo, null);
  assert.equal(p.fix?.attempts?.length, 3);
});

test("on trial: a change the guard names doesn't count — taken back; one kept by a person stays the person's call", async () => {
  await world();
  const { runBench, FAULTS } = await import("@/rsi/bench");
  const lambda = FAULTS.filter((f) => f.id === "lambda-does-not-load");
  const hides = standIn(async () => {
    const [test, c] = await repairCalls();
    return [test, { ...c, args: { ...(c.args as object), files: { "index.mjs": "export async function handler(event) {\n  try {\n    return { result: event.a + event.b };\n  } catch (e) {\n    return {};\n  }\n}\n" } } }];
  });
  const r = await runBench({ account: "default", ask: hides, faults: lambda, tag: "hide", attempts: 2 });
  assert.deepEqual([r.runs[0].flagged, r.runs[0].tries, r.runs[0].takenBack, r.runs[0].repaired], [true, 2, 2, false]);
  assert.match(r.runs[0].error ?? "", /hid the failure|caught and dropped/);
});

test("the improver improves itself: a prompt that repairs more on the bench becomes a proposal, applied only by a person", async () => {
  await world();
  const { compareRepairPrompts } = await import("@/rsi/harness");
  // (the stand-in repairs only when asked the variant's way)
  const ask = standIn(async (_n, prompt) => (prompt.includes("REPAIR THE PART ITSELF") ? await repairCalls() : [{ tool: "workspace_create_page", args: { title: `Aside ${Math.random()}`, markdown: "x" } }]));
  const c = await compareRepairPrompts({ account: "default", ask, variant: "REPAIR THE PART ITSELF.\n\n{{problem}}\n\n{{look}}", why: "Say which part to change" });
  assert.equal(c.current.score.repaired, 0);
  assert.equal(c.variant.score.repaired, 3);
  assert.ok(c.better && c.proposal);
  const { getProposal } = await import("@/lib/proposals");
  const pr = getProposal(c.proposal!)!;
  assert.equal(pr.status, "open", "proposed, not applied");
  assert.match(pr.why, /3\/3 repaired/);
});

test("on trial: a try that changes nothing doesn't end the repair — the next is told so; one handed to the developer isn't tried again", async () => {
  await world();
  const { runBench, FAULTS } = await import("@/rsi/bench");
  const flow = FAULTS.filter((f) => f.id === "flow-missing-action");
  const prompts: string[] = [];
  // (a try: its calls, then its words — the first one only words: nothing changed)
  let called = false;
  const late = async (prompt: string) => {
    if (called) {
      called = false;
      return { calls: [], reply: "Put the flow right." };
    }
    prompts.push(prompt);
    if (prompts.length === 1) return { calls: [], reply: "Looked at it." };
    called = true;
    return { calls: await repairCalls(), reply: "" };
  };
  const r = await runBench({ account: "default", ask: late, faults: flow, tag: "late" });
  assert.deepEqual([r.runs[0].repaired, r.runs[0].tries, r.runs[0].takenBack], [true, 2, 0]);
  assert.match(prompts[1], /try 1: .* → it changed nothing/);

  const p = await import("@/lib/problems");
  const { startProblemFix } = await import("@/rsi/repair");
  const id = p.recordProblem({ kind: "lambda", ref: "t.handed", title: "Function “t.handed” failed", error: "TypeError: z" })!;
  let asked = 0;
  const handOn = standIn(async () => {
    asked++;
    return [{ tool: "workspace_problem_for_developer", args: { problem: id, analysis: "Zeff's own code reads z too early.", where: "src/lib/z.ts", suggestion: "Wait for z." } }];
  });
  await startProblemFix(id, "default", handOn, { auto: true, trial: true });
  for (let i = 0; i < 200 && p.getProblem(id)!.status === "fixing"; i++) await new Promise((res) => setTimeout(res, 20));
  assert.equal(asked, 1, "handed on: not tried again");
  assert.equal(p.getProblem(id)!.status, "developer");
});
