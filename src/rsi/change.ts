import { getPlugin } from "@/lib/ext/registry";
import { inputHashOf, propose } from "@/lib/proposals";
import { keepPluginTests, runTest, testsOf, type ReproTest, type TestPart, type TestSpec } from "./tests";

/**
 * How RSI changes a building block (docs/rsi.md, "Changes go red first"): everything the assistant writes or changes — a function, a
 * flow — goes through here.
 *
 *   fix / optimize   a test of the part is red now (the failure, or the target: maxMs, maxCalls) — else refused: no test, no change.
 *   refactor         the part has tests and they are all green now (they pin what it does).
 *   new              its test is saved before it is there (red, since nothing is) — then the part, then the test must pass.
 *
 * Then the change is made, and the chain is run: the part's own tests, and the tests of every part built on it (flows that run the
 * function, functions that call it, the tests a plugin brought) — each played through the block as it is now. Anything that was green
 * and is red now breaks the change (put back, refused) — unless the change declared it beforehand (`breaks`: "flow:name", "lambda:name"
 * or "plugin:id"). A declared break is kept and becomes an offer to adapt that part — a red test, then the fix that turns it green
 * (the review queue's "adapt"). Tests are never changed or removed by a change: a test written once stays as it is (tests.ts).
 * Server only.
 */

export type ChangeKind = "fix" | "optimize" | "refactor" | "new";
export type PartRef = TestPart;
const SOURCE = "rsi"; // (RSI_SOURCE of engine.ts — the review queue's source for what RSI proposes)
const ref = (p: TestPart) => `${p.kind}:${p.name}`;

type Run = { test: ReproTest; ok: boolean; why?: string };
async function runAll(part: TestPart, tests: ReproTest[]): Promise<Run[]> {
  const out: Run[] = [];
  for (const test of tests) out.push({ test, ...(await runTest(part, test.spec)) });
  return out;
}

/** The parts built on a function or flow: flows that run the function (lambda.invoke) or call the flow, functions that call it. */
export async function dependentParts(part: TestPart): Promise<TestPart[]> {
  const out = new Map<string, TestPart>();
  const { listFlows } = await import("@/plugins/workspace/flows/store");
  const needle = JSON.stringify(part.name);
  for (const f of listFlows()) {
    if (part.kind === "flow" && f.name === part.name) continue;
    const text = JSON.stringify(f.nodes ?? f);
    if (!text.includes(needle)) continue;
    const calls = part.kind === "lambda" ? /"lambda\.invoke"/.test(text) : /"kind":"call"/.test(text);
    if (calls) out.set(`flow:${f.name}`, { kind: "flow", name: f.name });
  }
  if (part.kind === "block") {
    const { listBlocks } = await import("@/plugins/workspace/block-store");
    for (const b of listBlocks()) if (b.name !== part.name && b.template && new RegExp(`<use\\b[^>]*\\bblock="${part.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(b.template)) out.set(`block:${b.name}`, { kind: "block", name: b.name });
  }
  if (part.kind === "lambda") {
    const { listLambdas } = await import("@/plugins/workspace/lambdas/store");
    for (const l of listLambdas()) {
      if (l.manifest.name === part.name || !l.manifest.zeff?.includes("lambda.invoke")) continue;
      if (Object.values(l.files).some((code) => code.includes(part.name))) out.set(`lambda:${l.manifest.name}`, { kind: "lambda", name: l.manifest.name });
    }
  }
  return [...out.values()];
}

const words = (rs: Run[]) => rs.map((r) => `“${r.test.name}”${r.why ? ` (${r.why})` : ""}`).join(", ");

export type ChangeResult =
  | { ok: true; green: number; dependents: number; unverified: string[]; expected: string[]; offered: number[] }
  | { ok: false; why: string };

/**
 * Change a part through the gate. `apply` makes the change, `revert` puts it back (the caller knows how: a version of the function,
 * the flow's definition before). `breaks`: the dependents the change declares it breaks — "flow:x", "lambda:y", "plugin:z".
 */
export async function guardedChange(o: { part: TestPart; kind: ChangeKind; breaks?: string[]; apply: () => void | Promise<void>; revert: () => void | Promise<void>; why?: string }): Promise<ChangeResult> {
  const { part, kind } = o;
  const own = testsOf(part);
  const { withPlayedThrough } = await import("@/plugins/workspace/lambdas/run");
  const deps = await dependentParts(part);
  const depTests = deps.map((p) => ({ part: p, tests: testsOf(p) }));
  const played = part.kind === "lambda" ? [part.name] : [];
  // (the chain as it is now and as it will be: both played through the block itself, not the answers a test's recording kept)
  const runChain = () => withPlayedThrough(played, async () => ({ own: await runAll(part, own), deps: await Promise.all(depTests.map(async (d) => ({ part: d.part, runs: await runAll(d.part, d.tests) }))) }));
  const before = await runChain();
  const ownBefore = before.own;
  const depBefore = before.deps;

  if (!own.length) return { ok: false, why: `No test first: ${ref(part)} has none. Save one with workspace_repro_test (${kind === "new" ? "before the part exists — it is red then" : kind === "refactor" ? 'mode "green": what it does now' : "red: the failure, or the target — maxMs, maxCalls"}), then make the change.` };
  const red = ownBefore.filter((r) => !r.ok);
  if (kind === "refactor" && red.length) return { ok: false, why: `A refactor starts green: ${words(red)} fail${red.length === 1 ? "s" : ""} now — that is a fix, not a refactor (the failing test is its red).` };
  if ((kind === "fix" || kind === "optimize" || kind === "new") && !red.length) return { ok: false, why: `No red test: every test of ${ref(part)} passes now. A ${kind} starts with one that fails — ${kind === "optimize" ? "the target (maxMs, maxCalls) it should reach" : kind === "new" ? "the new part's test, saved before it" : "the failure"} — or it is a refactor.` };

  await o.apply();
  const after = await runChain();

  const notGreen = after.own.filter((r) => !r.ok);
  if (notGreen.length) {
    await o.revert();
    return { ok: false, why: `Put back — ${notGreen.length === 1 ? "a test of" : "tests of"} ${ref(part)} still red: ${words(notGreen)}. Change it so every test of it passes.` };
  }
  const declared = new Set((o.breaks ?? []).map((b) => b.trim()));
  const broke: { part: TestPart; runs: Run[] }[] = [];
  after.deps.forEach((d, i) => {
    const was = new Map(depBefore[i].runs.map((r) => [r.test.id, r.ok]));
    const runs = d.runs.filter((r) => !r.ok && was.get(r.test.id) !== false);
    if (runs.length) broke.push({ part: d.part, runs });
  });
  const unexpected = broke.filter((b) => !declared.has(ref(b.part)) && !(b.runs.some((r) => r.test.by.startsWith("plugin:") && declared.has(r.test.by))));
  if (unexpected.length) {
    await o.revert();
    return { ok: false, why: `Put back — it breaks what is built on it: ${unexpected.map((b) => `${ref(b.part)} (${words(b.runs)})`).join("; ")}. Keep what they rely on, or — if the break is meant — declare it (breaks: [${unexpected.map((b) => `"${ref(b.part)}"`).join(", ")}]) and Zeff offers to adapt them.` };
  }
  const offered = broke.flatMap((b) =>
    b.runs.map((r) => propose({ source: SOURCE, inputHash: inputHashOf("adapt", ref(part), ref(b.part), r.test.name, o.why ?? ""), kind: "adapt", subjectRef: ref(b.part), why: `${ref(b.part)} fails “${r.test.name}” since ${ref(part)} changed${r.why ? `: ${r.why}` : ""}`, payload: { situation: { kind: "adapt", title: `${ref(b.part)} fails “${r.test.name}” since ${ref(part)} changed`, href: "/studio" }, intent: { name: "adapt", arg: ref(b.part) }, rule: "a declared break: its red test is the failure to turn green" } }).id),
  );
  return { ok: true, green: after.own.length, dependents: deps.length, unverified: deps.filter((_, i) => !depTests[i].tests.length).map(ref), expected: broke.map((b) => ref(b.part)), offered };
}

/** A plugin's tests (its manifest's `tests` file) taken up as the plugin's and run once: one that is red is offered to be fixed — it isn't asked for any more than that. */
export async function adoptPluginTests(pluginId: string): Promise<{ kept: number; red: string[] }> {
  const p = getPlugin(pluginId);
  const file = p?.manifest.tests;
  if (!p || !file) return { kept: 0, red: [] };
  const fs = await import("node:fs");
  const path = await import("node:path");
  let list: (TestSpec & { name: string; part: TestPart })[];
  try {
    list = JSON.parse(fs.readFileSync(path.join(p.dir, file), "utf8"));
    if (!Array.isArray(list)) return { kept: 0, red: [] };
  } catch {
    return { kept: 0, red: [] };
  }
  const tests = list.filter((x) => x && typeof x.name === "string" && x.part && (x.part.kind === "lambda" || x.part.kind === "flow" || x.part.kind === "block") && typeof x.part.name === "string").map((x) => ({ part: x.part, name: x.name, spec: { ...(x.event !== undefined ? { event: x.event } : {}), ...(x.input ? { input: x.input } : {}), ...(x.params ? { params: x.params } : {}), ...(x.data ? { data: x.data } : {}), ...(x.secrets ? { secrets: x.secrets } : {}), ...(x.tape ? { tape: x.tape } : {}), expect: x.expect ?? { ok: true } } as TestSpec }));
  keepPluginTests(pluginId, tests);
  const red: string[] = [];
  for (const t of tests) {
    const r = await runTest(t.part, t.spec);
    if (r.ok) continue;
    red.push(t.name);
    propose({ source: SOURCE, inputHash: inputHashOf("plugin-test", pluginId, p.manifest.version, t.name), kind: "adapt", subjectRef: ref(t.part), why: `${pluginId} ${p.manifest.version}: its test “${t.name}” fails — ${r.why ?? "red"}`, payload: { situation: { kind: "adapt", title: `${pluginId}: “${t.name}” fails — ${r.why ?? "red"}`, href: "/plugins" }, intent: { name: "adapt", arg: ref(t.part) }, rule: "a plugin's own test, red where it was installed: the failure to turn green" } });
  }
  return { kept: tests.length, red };
}

/** An update that waits because plugins built on it don't fit its new version: each is offered to be adapted (the review queue's "adapt"). */
export function noteHeldUpdate(o: { plugin: string; from: string; to: string; dependents: string[] }): void {
  for (const dep of o.dependents)
    propose({ source: SOURCE, inputHash: inputHashOf("held", o.plugin, o.to, dep), kind: "adapt", subjectRef: `plugin:${dep}`, why: `${o.plugin} ${o.to} is waiting: ${dep} is built on ${o.plugin} ${o.from}`, payload: { situation: { kind: "adapt", title: `${o.plugin} ${o.from} → ${o.to} waits for ${dep} to be adapted`, href: "/plugins" }, intent: { name: "adapt", arg: `plugin:${dep}` }, rule: "an update that breaks what is built on it waits; adapting that is the way on" } });
}
