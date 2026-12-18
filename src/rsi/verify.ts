import type { Problem, ProblemFix } from "@/lib/problems";

/**
 * A repair's check at once (docs/rsi.md, "Judged outside the AI"): the part a problem is about is asked again — without doing anything
 * for real — before the change (does the failure show? red) and after it (does it work now? green). Only then is a repair taken for one
 * that works; the other judges (the problem coming back, a person, a week) stay.
 *
 * - a flow: its failed run again, dry (nothing written, nothing sent), with the input it had;
 * - a view: its template checked against its database (the view language's checker);
 * - a probe: asked again (a probe only reads);
 * - a function (lambda): only whether its code loads — a function the AI changed stays switched off until a person switches it on, so
 *   it isn't run here (not checked: the problem coming back judges it);
 * - first of all, for any kind: its reproduction tests (rsi/tests.ts) — those written for the problem and those of its part — all run;
 * - none yet, a function with its situation recorded: that run played again from the recording (nothing done);
 * - anything else: not checked.
 * Server only.
 */

export type Check = NonNullable<ProblemFix["check"]>;

const NOT: Check = { checked: false };

/** The input a flow's failed run had (its run's), else none. */
async function inputOf(p: Problem): Promise<Record<string, unknown>> {
  const runId = Number(p.detail.runId);
  if (Number.isInteger(runId) && runId > 0) {
    try {
      const { getFlowRun } = await import("@/plugins/workspace/flows/store");
      const run = getFlowRun(runId);
      if (run?.input && typeof run.input === "object") return run.input;
    } catch {
      // (the run is gone: no input)
    }
  }
  try {
    const v = p.detail.input ? JSON.parse(p.detail.input) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/**
 * The problem's tests run — the ones written for it and every one of its part (what was repaired once stays repaired); none: its
 * recorded situation played again, for a function. Null: nothing to run.
 */
async function checkByTests(p: Problem): Promise<{ checked: boolean; ok?: boolean; why?: string } | null> {
  const t = await import("./tests");
  const from = t.specFromProblem(p);
  const parts = new Map<string, import("./tests").TestPart>();
  for (const x of t.testsForProblem(p.id)) parts.set(`${x.part.kind}:${x.part.name}`, x.part);
  if (from) parts.set(`${from.part.kind}:${from.part.name}`, from.part);
  const red: string[] = [];
  let ran = 0;
  for (const part of parts.values())
    for (const r of await t.runTestsOf(part)) {
      ran++;
      if (!r.outcome.ok) red.push(`${r.test.name}: ${r.outcome.why ?? "fails"}`);
    }
  if (!ran && from?.part.kind === "lambda" && from.spec.tape) {
    const r = await t.runTest(from.part, from.spec);
    return r.ok ? { checked: true, ok: true } : { checked: true, ok: false, why: `its recorded run, played again: ${r.why ?? "fails"}`.slice(0, 300) };
  }
  if (!ran) return null;
  return red.length ? { checked: true, ok: false, why: `${red.length} of ${ran} test(s) fail — ${red.slice(0, 2).join("; ")}`.slice(0, 300) } : { checked: true, ok: true };
}

/** Whether the part works now, asked without doing anything for real. */
export async function checkPart(p: Problem): Promise<{ checked: boolean; ok?: boolean; why?: string }> {
  try {
    const tested = await checkByTests(p);
    if (tested) return tested;
    if (p.kind === "flow") {
      const name = p.ref.split(":").slice(1).join(":");
      if (!name) return NOT;
      const { runFlow } = await import("@/plugins/workspace/flows/engine");
      const r = await runFlow(name, await inputOf(p), { dry: true });
      return r.status === "failed" ? { checked: true, ok: false, why: (r.error ?? "failed").slice(0, 300) } : { checked: true, ok: true };
    }
    if (p.kind === "view") {
      const [head, ...rest] = p.ref.split(":");
      const dbId = Number(head);
      const name = rest.join(":");
      const { getDatabase } = await import("@/plugins/workspace/store");
      const db = Number.isInteger(dbId) ? getDatabase(dbId) : null;
      const view = db?.schema.views?.find((v) => v.name === name || v.id === name);
      if (!db || !view?.template) return NOT;
      const { checkViewTemplate } = await import("@/plugins/workspace/view-check");
      const { errors } = checkViewTemplate(dbId, view.template, db.schema);
      return errors.length ? { checked: true, ok: false, why: errors.slice(0, 3).map((e) => `line ${e.line}: ${e.message}`).join("; ") } : { checked: true, ok: true };
    }
    if (p.kind === "probe") {
      const { allProbes, probeRef, runProbe } = await import("./probes");
      const probe = (await allProbes()).find((x) => probeRef(x) === p.ref);
      if (!probe) return NOT;
      const s = await runProbe(probe);
      return s.ok ? { checked: true, ok: true } : { checked: true, ok: false, why: (s.error ?? "").slice(0, 300) };
    }
    if (p.kind === "lambda") {
      const { getLambda } = await import("@/plugins/workspace/lambdas/store");
      const l = getLambda(p.ref);
      if (!l) return NOT;
      const { syntaxProblem } = await import("@/plugins/workspace/mcp-lambdas");
      const bad = await syntaxProblem(l.files);
      // (loads: no verdict — it isn't run; doesn't load: it surely doesn't work)
      return bad ? { checked: true, ok: false, why: bad.slice(0, 300) } : NOT;
    }
  } catch (e) {
    return { checked: true, ok: false, why: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
  }
  return NOT;
}

/**
 * The check of a change: `before` — what the part said before it (red: it failed); `after` — what it says now. Decisive only when the
 * failure showed before the change: then green means the change repaired what was seen, red that it didn't.
 */
export function judge(before: { checked: boolean; ok?: boolean }, after: { checked: boolean; ok?: boolean; why?: string }): Check {
  if (!after.checked) return NOT;
  const reproduced = before.checked && before.ok === false;
  return { checked: true, reproduced, ok: !!after.ok, ...(after.why ? { why: after.why } : {}) };
}

/**
 * The check before a change, as strict TDD has it: a part with no check of its own before, for which the assistant saved a test during
 * the repair — saved only red (rsi/tests addReproTest) — counts as reproduced: the failure showed before the change.
 */
export async function withProvenRed(before: { checked: boolean; ok?: boolean; why?: string }, problemId: number, since: string): Promise<{ checked: boolean; ok?: boolean; why?: string }> {
  if (before.checked) return before;
  const { testsForProblem } = await import("./tests");
  const red = testsForProblem(problemId).filter((t) => t.createdAt >= since);
  return red.length ? { checked: true, ok: false, why: `red first: ${red.map((t) => t.name).join(", ")}` } : before;
}

/** Whether a judged check says the change didn't repair it: the failure showed before and still shows after. */
export const failsCheck = (c: Check | undefined): boolean => !!c?.checked && !!c.reproduced && c.ok === false;
