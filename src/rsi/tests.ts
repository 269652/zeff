import type Database from "better-sqlite3";
import { getSqlite } from "@/kernel/storage/db";
import type { Problem } from "@/lib/problems";

/**
 * Reproduction tests of kit parts (docs/rsi.md, "Reproduced, then repaired"): a function (lambda) played from a recording of what its
 * calls got — no network, nothing done — or a flow run dry, each with what must hold (it works; or its error says …; or its result
 * has …). A repair is strict TDD: the assistant first saves a test that fails now (red — refused when it passes already: it wouldn't
 * reproduce anything), then changes the part, then the test must pass (green). The tests of a part stay, and every later repair of it
 * runs them all: what was repaired once stays repaired. They are the check (rsi/verify.ts) of a problem that has no other. Server only.
 */

export type TestPart = { kind: "lambda" | "flow"; name: string };
export type Expect = { ok?: boolean; error?: string; result?: unknown };
export type TestSpec = { event?: unknown; input?: Record<string, unknown>; tape?: import("@/plugins/workspace/lambdas/run").LambdaTape; expect?: Expect };
export type ReproTest = { id: number; part: TestPart; name: string; problemId: number | null; spec: TestSpec; createdAt: string; by: string };
export type TestOutcome = { ok: boolean; why?: string };

const ready = new WeakSet<Database.Database>();
function table(): Database.Database {
  const d = getSqlite();
  if (ready.has(d)) return d;
  d.exec(`create table if not exists rsi_tests (
    id integer primary key autoincrement,
    kind text not null,
    ref text not null,
    name text not null,
    problem_id integer,
    spec text not null,
    created_at text not null,
    by text not null default 'ai',
    unique (kind, ref, name)
  )`);
  ready.add(d);
  return d;
}

type Raw = { id: number; kind: string; ref: string; name: string; problem_id: number | null; spec: string; created_at: string; by: string };
const toTest = (r: Raw): ReproTest => ({ id: r.id, part: { kind: r.kind as TestPart["kind"], name: r.ref }, name: r.name, problemId: r.problem_id, spec: JSON.parse(r.spec) as TestSpec, createdAt: r.created_at, by: r.by });

/** A part's tests (oldest first). */
export function testsOf(part: TestPart): ReproTest[] {
  return (table().prepare("select * from rsi_tests where kind = ? and ref = ? order by id").all(part.kind, part.name) as Raw[]).map(toTest);
}

/** The tests written for a problem (whatever part they test). */
export function testsForProblem(problemId: number): ReproTest[] {
  return (table().prepare("select * from rsi_tests where problem_id = ? order by id").all(problemId) as Raw[]).map(toTest);
}

/** Whether `got` has everything `want` has (objects: their keys, recursively; lists and the rest: equal). */
export function hasAll(got: unknown, want: unknown): boolean {
  if (want === null || typeof want !== "object") return Object.is(got, want) || JSON.stringify(got) === JSON.stringify(want);
  if (Array.isArray(want)) return JSON.stringify(got) === JSON.stringify(want);
  if (!got || typeof got !== "object") return false;
  return Object.entries(want as Record<string, unknown>).every(([k, v]) => hasAll((got as Record<string, unknown>)[k], v));
}

/** What a run gave, held against what must hold. */
export function judgeRun(run: { ok: boolean; error?: string | null; result?: unknown }, expect: Expect = {}): TestOutcome {
  const wantOk = expect.ok ?? !expect.error;
  if (wantOk && !run.ok) return { ok: false, why: `it fails: ${String(run.error ?? "").slice(0, 300)}` };
  if (!wantOk && run.ok) return { ok: false, why: "it works, where it should fail" };
  if (expect.error && !String(run.error ?? "").includes(expect.error)) return { ok: false, why: `its error is “${String(run.error ?? "").slice(0, 200)}”, not one with “${expect.error}”` };
  if (expect.result !== undefined && !hasAll(run.result, expect.result)) return { ok: false, why: `its result ${JSON.stringify(run.result ?? null).slice(0, 300)} lacks ${JSON.stringify(expect.result).slice(0, 200)}` };
  return { ok: true };
}

/** A test run now, against the part as it is: a function played from its recording (nothing done), a flow dry. */
export async function runTest(part: TestPart, spec: TestSpec): Promise<TestOutcome> {
  try {
    if (part.kind === "lambda") {
      const { getLambda } = await import("@/plugins/workspace/lambdas/store");
      const l = getLambda(part.name);
      if (!l) return { ok: false, why: `there is no function “${part.name}”` };
      if (l.manifest.kind === "driver") return { ok: false, why: "a driver isn't played from a recording" };
      const { runLambda } = await import("@/plugins/workspace/lambdas/run");
      const r = await runLambda(l, spec.event ?? {}, { replay: spec.tape ?? { fetches: [], calls: [] } });
      return judgeRun(r.ok ? { ok: true, result: r.result } : { ok: false, error: r.error }, spec.expect);
    }
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const r = await runFlow(part.name, spec.input ?? {}, { dry: true });
    return judgeRun({ ok: r.status !== "failed", error: r.error, result: r.output }, spec.expect);
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  }
}

/** The test as a problem's situation has it: a function's event and the recording of what its calls got; a flow's input. */
export function specFromProblem(p: Problem): { part: TestPart; spec: TestSpec } | null {
  const s = p.detail.situation as { lambda?: unknown; event?: unknown; tape?: unknown; flow?: unknown; input?: unknown } | undefined;
  if (s && typeof s.lambda === "string") return { part: { kind: "lambda", name: s.lambda }, spec: { event: s.event ?? {}, ...(s.tape ? { tape: s.tape as TestSpec["tape"] } : {}) } };
  if (s && typeof s.flow === "string") return { part: { kind: "flow", name: s.flow }, spec: { input: (s.input as Record<string, unknown>) ?? {} } };
  if (p.kind === "lambda") return { part: { kind: "lambda", name: p.ref }, spec: { event: {} } };
  return null;
}

/**
 * Strict TDD's first step: the test saved only when it fails now (red) — one that passes already reproduces nothing and is refused.
 * Kept per part, under a name (the same name again: replaced, and checked red again).
 */
export async function addReproTest(v: { part: TestPart; name: string; spec: TestSpec; problemId?: number | null; by?: string }): Promise<{ saved: true; id: number; why: string } | { saved: false; why: string }> {
  const name = v.name.trim().slice(0, 120);
  if (!name) return { saved: false, why: "The test needs a name." };
  const now = await runTest(v.part, v.spec);
  if (now.ok) return { saved: false, why: "It passes already (green) — it doesn't reproduce the failure. Make it fail the way the problem does: the input, the recording, what must hold." };
  const d = table();
  d.prepare("delete from rsi_tests where kind = ? and ref = ? and name = ?").run(v.part.kind, v.part.name, name);
  const r = d.prepare("insert into rsi_tests (kind, ref, name, problem_id, spec, created_at, by) values (?, ?, ?, ?, ?, ?, ?)").run(v.part.kind, v.part.name, name, v.problemId ?? null, JSON.stringify(v.spec), new Date().toISOString(), v.by ?? "ai");
  return { saved: true, id: Number(r.lastInsertRowid), why: now.why ?? "it fails" };
}

/** All tests of a part run now: each one's outcome. */
export async function runTestsOf(part: TestPart): Promise<{ test: ReproTest; outcome: TestOutcome }[]> {
  const out: { test: ReproTest; outcome: TestOutcome }[] = [];
  for (const test of testsOf(part)) out.push({ test, outcome: await runTest(part, test.spec) });
  return out;
}

/** A test taken away (by a person: the Problems page — the assistant doesn't remove a test, it repairs the part). */
export function removeTest(id: number): void {
  table().prepare("delete from rsi_tests where id = ?").run(id);
}
