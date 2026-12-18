import type Database from "better-sqlite3";
import { getSqlite } from "@/kernel/storage/db";
import type { Problem } from "@/lib/problems";

/**
 * Reproduction tests of kit parts (docs/rsi.md, "Reproduced, then repaired"): a function (lambda) played from a recording of what its
 * calls got — no network, nothing done — or a flow run dry, each with what must hold (it works; or its error says …; or its result
 * has …). A repair is strict TDD: the assistant first saves a test that fails now (red — refused when it passes already: it wouldn't
 * reproduce anything), then changes the part, then the test must pass (green). The tests of a part stay, and every later repair of it
 * runs them all: what was repaired once stays repaired. They are the check (rsi/verify.ts) of a problem that has no other. Server only.
 *
 * Not only repairs: everything the assistant writes or changes goes red first (rsi/change.ts) — a new part's test saved before the part
 * is there, an optimization's target (it answers within maxMs, it calls ai.* at most once) red before it — and a refactor pins what the
 * part does now with a test saved green ("green" mode). A plugin ships its own (its manifest's `tests`): kept here as the plugin's.
 */

/** What a test is of: a function (lambda), a flow, or a block (drawn with its params and data). Everything above the RSI layer is one of these. */
export type TestPart = { kind: "lambda" | "flow" | "block"; name: string };
/** What must hold: it works (or fails with …), its result has …; an optimization's target: within maxMs, at most n calls whose name starts with each key ("ai." → 1, "*": any). */
export type Expect = { ok?: boolean; error?: string; result?: unknown; maxMs?: number; maxCalls?: Record<string, number>; /** A block's drawn text has all of these / none of these. */ contains?: string[]; notContains?: string[] };
export type TestSpec = { event?: unknown; input?: Record<string, unknown>; /** A block: its parameters, and the data its view has. */ params?: Record<string, string>; data?: Record<string, unknown>; /** A block made for rows: the database (its page id) whose rows and fields it is drawn on. */ database?: number; /** A block: the markup that draws it, when not just `<use block=…/>` (a block made for a row stands in a list: `<list source="rows"><use block="x.y"/></list>`). */ use?: string; /** A function: made-up secrets (never real ones) for the run. */ secrets?: Record<string, string>; tape?: import("@/plugins/workspace/lambdas/run").LambdaTape; expect?: Expect };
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

/** Whether `got` has everything `want` has (objects: their keys, recursively; lists: as long, element by element; the rest: equal). */
export function hasAll(got: unknown, want: unknown): boolean {
  if (want === null || typeof want !== "object") return Object.is(got, want) || JSON.stringify(got) === JSON.stringify(want);
  // (lists: as long, and each element holds what its wanted element has — objects by their keys)
  if (Array.isArray(want)) return Array.isArray(got) && got.length === want.length && want.every((w, i) => hasAll(got[i], w));
  if (!got || typeof got !== "object") return false;
  return Object.entries(want as Record<string, unknown>).every(([k, v]) => hasAll((got as Record<string, unknown>)[k], v));
}

/** What a run gave, held against what must hold. */
export function judgeRun(run: { ok: boolean; error?: string | null; result?: unknown; ms?: number; calls?: string[]; text?: string }, expect: Expect = {}): TestOutcome {
  const wantOk = expect.ok ?? !expect.error;
  if (wantOk && !run.ok) return { ok: false, why: `it fails: ${String(run.error ?? "").slice(0, 300)}` };
  if (!wantOk && run.ok) return { ok: false, why: "it works, where it should fail" };
  if (expect.error && !String(run.error ?? "").includes(expect.error)) return { ok: false, why: `its error is “${String(run.error ?? "").slice(0, 200)}”, not one with “${expect.error}”` };
  if (expect.result !== undefined && !hasAll(run.result, expect.result)) return { ok: false, why: `its result ${JSON.stringify(run.result ?? null).slice(0, 300)} lacks ${JSON.stringify(expect.result).slice(0, 200)}` };
  for (const s of expect.contains ?? []) if (!(run.text ?? "").includes(s)) return { ok: false, why: `what it draws lacks “${s}”` };
  for (const s of expect.notContains ?? []) if ((run.text ?? "").includes(s)) return { ok: false, why: `what it draws has “${s}”` };
  if (expect.maxMs !== undefined && (run.ms ?? 0) > expect.maxMs) return { ok: false, why: `it took ${run.ms} ms, more than ${expect.maxMs} ms` };
  for (const [prefix, max] of Object.entries(expect.maxCalls ?? {})) {
    const n = (run.calls ?? []).filter((c) => prefix === "*" || c.startsWith(prefix)).length;
    if (n > max) return { ok: false, why: `it made ${n} call(s) of ${prefix === "*" ? "Zeff's functions" : `${prefix}*`}, more than ${max}` };
  }
  return { ok: true };
}

/** A test run now, against the part as it is: a function played from its recording (nothing done), a flow dry. */
export async function runTest(part: TestPart, spec: TestSpec): Promise<TestOutcome> {
  // (the building blocks other plugins are built on are played themselves, not answered from a recording: a test of what is built on them meets them as they are)
  const { enabledPlugins } = await import("@/os/apps");
  const { withPlayedThrough } = await import("@/plugins/workspace/lambdas/run");
  return withPlayedThrough(
    enabledPlugins().flatMap((p) => p.manifest.exports?.lambdas ?? []),
    () => runTestNow(part, spec),
  );
}

type VText = string | { t: string; a: Record<string, string>; c: VText[] };
const textOf = (nodes: VText[]): string => nodes.map((n) => (typeof n === "string" ? n : [n.a.label, n.a.title, n.a.text, n.a.placeholder, textOf(n.c)].filter(Boolean).join(" "))).join(" ");

async function runTestNow(part: TestPart, spec: TestSpec): Promise<TestOutcome> {
  try {
    if (part.kind === "block") {
      const { listBlocks } = await import("@/plugins/workspace/block-store");
      const { renderView } = await import("@/plugins/workspace/view-template");
      const { viewMay } = await import("@/os/rights");
      const blocks = listBlocks();
      const b = blocks.find((x) => x.name === part.name);
      if (!b) return { ok: false, why: `there is no block “${part.name}”` };
      const params = Object.entries(spec.params ?? {}).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, "&quot;")}"`).join("");
      const t0 = Date.now();
      const { getDatabase, rowsOf } = await import("@/plugins/workspace/store");
      const d = spec.database ? getDatabase(Number(spec.database)) : null;
      const r = renderView(spec.use?.trim() || `<use block="${b.name}" id="t"${params}/>`, { rows: d ? rowsOf(d.page.id).rows.slice(0, 50) : [], props: d?.schema.properties ?? [], titleName: d?.schema.titleName ?? "Name", state: {}, app: {}, data: Object.fromEntries(Object.entries(spec.data ?? {}).map(([k, v]) => [`_t_${k}`, v])), db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks });
      const refused = [...b.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)].filter((m) => !viewMay(m[1], "view")).map((m) => `it can't read ${m[1]} by itself`).concat([...b.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)].filter((m) => !viewMay(m[1], "click")).map((m) => `its button can't do ${m[1]}`));
      const errors = [...r.errors.map((e) => (e.line ? `line ${e.line}: ${e.message}` : e.message)), ...refused];
      return judgeRun({ ok: !errors.length, error: errors.slice(0, 3).join("; "), result: { text: textOf(r.nodes as VText[]) }, text: textOf(r.nodes as VText[]), ms: Date.now() - t0 }, spec.expect);
    }
    if (part.kind === "lambda") {
      const { getLambda } = await import("@/plugins/workspace/lambdas/store");
      const l = getLambda(part.name);
      if (!l) return { ok: false, why: `there is no function “${part.name}”` };
      if (l.manifest.kind === "driver") return { ok: false, why: "a driver isn't played from a recording" };
      const { runLambda } = await import("@/plugins/workspace/lambdas/run");
      const r = await runLambda(l, spec.event ?? {}, { replay: spec.tape ?? { fetches: [], calls: [] }, ...(spec.secrets ? { secrets: spec.secrets } : {}) });
      const calls = (r.tape?.calls ?? []).map((c) => c.name);
      return judgeRun(r.ok ? { ok: true, result: r.result, ms: r.ms, calls } : { ok: false, error: r.error, ms: r.ms, calls }, spec.expect);
    }
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const { flowByName, getFlowRun } = await import("@/plugins/workspace/flows/store");
    if (!flowByName(part.name)) return { ok: false, why: `there is no flow “${part.name}”` };
    const t0 = Date.now();
    const r = await runFlow(part.name, spec.input ?? {}, { dry: true });
    const calls = (getFlowRun(r.runId)?.log ?? []).flatMap((l) => (l.action ? [l.action] : []));
    return judgeRun({ ok: r.status !== "failed", error: r.error, result: r.output, ms: Date.now() - t0, calls }, spec.expect);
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
 * Kept per part, under a name. A test that is there stays as it is: the same name again is refused (a test changed to pass would
 * prove nothing — a person takes one away, on the Problems page). "green": a refactor's pin of what the part does now, saved only
 * when it passes now.
 */
export async function addReproTest(v: { part: TestPart; name: string; spec: TestSpec; problemId?: number | null; by?: string; mode?: "red" | "green" }): Promise<{ saved: true; id: number; why: string } | { saved: false; why: string }> {
  const name = v.name.trim().slice(0, 120);
  if (!name) return { saved: false, why: "The test needs a name." };
  if (testsOf(v.part).some((x) => x.name === name)) return { saved: false, why: `${v.part.kind} ${v.part.name} has a test “${name}” already — a test isn't changed or replaced (that would make it pass without the part doing it). Give the new one a name of its own.` };
  const now = await runTest(v.part, v.spec);
  if (v.mode === "green") {
    if (!now.ok) return { saved: false, why: `It fails now (${now.why ?? "red"}) — a refactor's test pins what the part does NOW, so it must pass before the change.` };
  } else if (now.ok) return { saved: false, why: "It passes already (green) — it doesn't reproduce the failure. Make it fail the way the problem does: the input, the recording, what must hold. (An optimization: what it should reach — maxMs, maxCalls; a new part: its test before the part.)" };
  const d = table();
  const r = d.prepare("insert into rsi_tests (kind, ref, name, problem_id, spec, created_at, by) values (?, ?, ?, ?, ?, ?, ?)").run(v.part.kind, v.part.name, name, v.problemId ?? null, JSON.stringify(v.spec), new Date().toISOString(), v.by ?? "ai");
  return { saved: true, id: Number(r.lastInsertRowid), why: now.why ?? (now.ok ? "it passes" : "it fails") };
}

/** A test as it is written (name and spec) — what a change may not alter: the tamper guard of rsi/change.ts. */
export const testPrint = (x: Pick<ReproTest, "name" | "spec">): string => JSON.stringify([x.name, x.spec]);

/**
 * A plugin's own tests (its manifest's `tests` file), kept as the plugin's: those of an earlier version replaced, yours and the
 * assistant's left alone. How many.
 */
export function keepPluginTests(plugin: string, list: { part: TestPart; name: string; spec: TestSpec }[]): number {
  const d = table();
  const by = `plugin:${plugin}`;
  const at = new Date().toISOString();
  d.transaction(() => {
    d.prepare("delete from rsi_tests where by = ?").run(by);
    const put = d.prepare("insert or ignore into rsi_tests (kind, ref, name, problem_id, spec, created_at, by) values (?, ?, ?, null, ?, ?, ?)");
    for (const x of list) put.run(x.part.kind, x.part.name, x.name.slice(0, 120), JSON.stringify(x.spec), at, by);
  })();
  return list.length;
}

/** The tests a plugin brought (by its id). */
export function testsOfPlugin(plugin: string): ReproTest[] {
  return (table().prepare("select * from rsi_tests where by = ? order by id").all(`plugin:${plugin}`) as Raw[]).map(toTest);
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
