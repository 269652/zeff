import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Problems (lib/problems): what went wrong in a part of Zeff, kept once per part and error with what the AI needs to repair it; a failed
 * flow run and a failed function are kept by themselves, a run that goes well ends them; 🩹 hands one to the assistant (lib/problems/fix)
 * and what it changed is one undo entry; what only Zeff's own code can repair waits for the developer, with a report.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "llm", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  return { p: await import("@/lib/problems"), fix: await import("@/lib/problems/fix") };
}

test("a problem is kept once per part and error (its numbers aside), counted; fixed and back is open again; dismissed stays", async () => {
  const { p } = await world();
  const a = p.recordProblem({ kind: "sync", ref: "teams", title: "Sync “teams” failed", error: "timeout after 30000 ms (run 12)" })!;
  const b = p.recordProblem({ kind: "sync", ref: "teams", title: "Sync “teams” failed", error: "timeout after 45000 ms (run 13)" })!;
  assert.equal(a, b, "the same problem, its numbers aside");
  assert.equal(p.getProblem(a)!.count, 2);
  const other = p.recordProblem({ kind: "sync", ref: "teams", title: "x", error: "sign-in needed" })!;
  assert.notEqual(other, a, "another error is another problem");

  p.setProblemStatus(a, "fixed", { at: new Date().toISOString(), reply: "Raised the time limit.", undo: null });
  p.recordProblem({ kind: "sync", ref: "teams", title: "x", error: "timeout after 1 ms (run 14)" });
  assert.equal(p.getProblem(a)!.status, "open", "it came back after the repair");
  assert.equal(p.getProblem(a)!.returned, true);

  p.setProblemStatus(other, "dismissed");
  p.recordProblem({ kind: "sync", ref: "teams", title: "x", error: "sign-in needed" });
  assert.equal(p.getProblem(other)!.status, "dismissed", "dismissed stays dismissed");

  p.partWentWell("sync", "teams");
  assert.equal(p.getProblem(a)!.status, "gone", "the step went well since");
  assert.equal(p.getProblem(other)!.status, "dismissed");
  assert.ok(!p.listProblems().some((x) => x.id === a), "the list of what needs someone leaves it out");
  assert.ok(p.listProblems({ all: true }).some((x) => x.id === a));
});

test("a failed flow run is a problem of its flow (with the step), a run that goes well ends it; a dry run is neither", async () => {
  const { p } = await world();
  const s = await import("@/plugins/workspace/flows/store");
  const e = await import("@/plugins/workspace/flows/engine");
  const f = s.createFlow({ name: "problem.flow", nodes: [{ id: "x", kind: "script", code: "throw new Error('kaputt')" }] });
  const mine = () => p.listProblems({ all: true }).filter((x) => x.kind === "flow" && x.ref === `${f.pageId}:problem.flow`);
  await e.runFlow(f, {}, { dry: true });
  assert.equal(mine().length, 0, "a dry run is no problem");
  const r = await e.runFlow(f);
  assert.equal(r.status, "failed");
  assert.equal(mine().length, 1);
  const one = mine()[0];
  assert.match(one.error, /kaputt/);
  assert.equal(one.href, `/studio?flow=${f.pageId}`);
  assert.equal(one.detail.runId, r.runId);
  assert.ok(one.detail.node, "the step that failed is named");

  s.saveFlow(f.pageId, { ...f, nodes: [{ id: "x", kind: "script", code: "return 1;" }] });
  const ok = await e.runFlow(s.getFlow(f.pageId)!);
  assert.equal(ok.status, "done");
  assert.equal(p.getProblem(one.id)!.status, "gone");
});

test("a function that throws is a problem of the function, with its stack", async () => {
  const { p } = await world();
  const store = await import("@/plugins/workspace/lambdas/store");
  const run = await import("@/plugins/workspace/lambdas/run");
  const l = store.createLambda({ manifest: { name: "t.problem", label: "Broken", what: "t", kind: "function" }, files: { "index.mjs": "export async function handler() { throw new Error('nope'); }" } } as never);
  const r = await run.runLambda(l, {});
  assert.equal(r.ok, false);
  const one = p.listProblems().find((x) => x.kind === "lambda" && x.ref === "t.problem")!;
  assert.ok(one);
  assert.match(one.error, /nope/);
  assert.equal(one.title, "Function “Broken” failed");
  assert.equal(one.href, "/studio?lambda=t.problem");
});

test("the repair: the assistant gets the problem and how to look into it; what it changed is one undo entry; for the developer when only Zeff's code repairs it", async () => {
  const { p, fix } = await world();
  const id = p.recordProblem({ kind: "lambda", ref: "t.fixme", title: "Function “t.fixme” failed", href: "/studio?lambda=t.fixme", error: "TypeError: x is undefined", detail: { stack: "TypeError: x is undefined\n    at handler (index.mjs:3:9)", logs: ["start", "reading x"] } })!;
  const req = await fix.fixRequest(p.getProblem(id)!);
  assert.ok(req.length <= 6000, "within what it reads whole");
  assert.match(req, /End with two or three sentences/, "the rules are never cut");
  assert.match(req, /workspace_propose_change/, "a prompt or a board's agents: proposed");
  assert.match(req, new RegExp(`Problem ${id}: Function “t\\.fixme” failed`));
  assert.match(req, /workspace_lambda_source/, "how to look into a function");
  assert.match(req, /TypeError: x is undefined/);
  assert.match(req, /workspace_problem_for_developer/);

  // A stand-in for the AI: it makes a page (a change), then answers.
  let round = 0;
  const prompts: string[] = [];
  const ask = async (prompt: string) => {
    prompts.push(prompt);
    return ++round === 1 ? { calls: [{ tool: "workspace_create_page", args: { title: "Repair note", markdown: "x" } }], reply: "" } : { calls: [], reply: "It read x before it was set — I changed that." };
  };
  const { chatJob } = await import("@/plugins/workspace/chat-jobs");
  const { job } = await fix.startProblemFix(id, "default", ask);
  assert.equal(p.getProblem(id)!.status, "fixing");
  for (let i = 0; i < 100 && !chatJob(job)!.done; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(chatJob(job)!.done, true, chatJob(job)!.error);
  const after = p.getProblem(id)!;
  assert.equal(after.status, "fixed");
  assert.equal(after.fix?.reply, "It read x before it was set — I changed that.");
  assert.ok(after.fix?.undo, "what it changed can be taken back");
  assert.match(prompts[0], /Something in Zeff went wrong\. Repair it\./);

  // Only Zeff's code can repair the next one: the assistant says so for the developer.
  const kernel = p.recordProblem({ kind: "action", ref: "saveThing", title: "A server call failed", error: "TypeError: cannot read properties of undefined" })!;
  round = 0;
  const ask2 = async () => (++round === 1 ? { calls: [{ tool: "workspace_problem_for_developer", args: { problem: kernel, analysis: "saveThing reads row.props before the row exists.", where: "src/lib/thing.ts saveThing", suggestion: "Check the row first." } }], reply: "" } : { calls: [], reply: "This needs a change to Zeff's code — it is with the developer." });
  const { job: j2 } = await fix.startProblemFix(kernel, "default", ask2);
  for (let i = 0; i < 100 && !chatJob(j2)!.done; i++) await new Promise((r) => setTimeout(r, 20));
  const k = p.getProblem(kernel)!;
  assert.equal(k.status, "developer");
  assert.match(k.fix!.developer!.analysis, /reads row\.props/);
  const report = p.developerReport(k);
  assert.match(report, /## What the AI found/);
  assert.match(report, /src\/lib\/thing\.ts saveThing/);
  assert.match(report, /## Suggested change\nCheck the row first\./);
});

test("a missing kit capability goes to the developer once and stays dismissed", async () => {
  const { p } = await world();
  const { workspaceChat } = await import("@/plugins/workspace/agent");
  const report = async () => {
    let called = false;
    await workspaceChat([{ role: "user", text: "Report the missing capability." }], undefined, async () => {
      if (called) return { calls: [], reply: "Reported." };
      called = true;
      return { calls: [{ tool: "workspace_kit_gap", args: {
        tried: "Render a sample for example@example.test", missing: "Example chart", suggestion: "Add a chart tag",
      } }], reply: "" };
    });
  };
  assert.equal(p.repairMetrics().openKitGaps, 0);
  await report();
  await report();
  const gap = p.listProblems().find((x) => x.ref === "kit-gap")!;
  assert.equal(gap.count, 2);
  assert.equal(gap.status, "developer");
  assert.equal(gap.owner?.layer, "os");
  assert.match(p.developerReport(gap), /Render a sample for <email>/);
  assert.match(p.developerReport(gap), /Add a chart tag/);
  assert.equal(p.repairMetrics().openKitGaps, 1);
  p.setProblemStatus(gap.id, "dismissed");
  await report();
  assert.equal(p.repairMetrics().openKitGaps, 0);
});

test("a successful retry does not erase the previous change's recurrence", async () => {
  const { p } = await world();
  const input = { kind: "lambda" as const, ref: "retry", title: "Retry", error: "missing chart" };
  const id = p.recordProblem(input)!;
  const before = p.repairMetrics();
  const first = { at: new Date().toISOString(), undo: 123, countAtChange: 1 };
  p.setProblemStatus(id, "fixed", first);
  p.partWentWell(input.kind, input.ref);
  p.recordProblem(input);
  p.setProblemStatus(id, "open", { ...first, rolledBack: new Date().toISOString() });
  p.setProblemStatus(id, "fixing");
  p.setProblemStatus(id, "fixed", { at: new Date().toISOString(), undo: 124, countAtChange: 2 });
  p.partWentWell(input.kind, input.ref);
  const after = p.repairMetrics();
  assert.equal(after.changes, before.changes + 2);
  assert.equal(after.regressed, before.regressed + 1);
  assert.equal(after.verified, before.verified + 1);
  assert.equal(after.regressionShare, after.regressed / after.changes);
});

test("a server error found again by the id the page showed", async () => {
  const { p } = await world();
  const id = p.recordProblem({ kind: "page", ref: "/workspace/[id]", title: "The page failed", error: "Error: boom", detail: { digest: "1234567890" } })!;
  assert.equal(p.problemByDigest("1234567890")?.id, id);
  assert.equal(p.problemByDigest("nope%"), null, "only an id-like digest is looked for");
});
