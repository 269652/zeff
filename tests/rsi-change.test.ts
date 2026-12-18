import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Changes go red first (docs/rsi.md, "The building-block layer" and "Changes go red first"): a part's change needs a red test (a
 * refactor a green pin), runs the chain of what is built on it, puts back what breaks it unless declared, offers to adapt what a declared
 * break leaves red; tests are never replaced; a plugin's update that its dependents don't fit waits.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  return { store: await import("@/plugins/workspace/lambdas/store"), tests: await import("@/rsi/tests"), change: await import("@/rsi/change") };
}
const fn = (name: string, code: string, extra: Record<string, unknown> = {}) => ({ manifest: { name, label: name, what: name, kind: "function", ...extra }, files: { "index.mjs": code } });
const BASE = (v: number) => `export async function handler() { return { v: ${v} }; }`;
const CALLER = `export async function handler(e, ctx) { const r = await ctx.zeff.call("lambda.invoke", { name: "chain.base", event: {} }); return { out: r.v }; }`;

test("uses: what a plugin needs is checked, dependents found through others, a new major version is a declared break", async () => {
  const u = await import("@/plugins/workspace/uses");
  const have = [{ id: "kit-core", version: "1.2.0" }, { id: "mid", version: "1.0.0", uses: { "kit-core": "^1.0.0" } }, { id: "app", version: "1.0.0", uses: { mid: "^1.0.0" } }];
  assert.deepEqual(u.unmetUses({ id: "x", version: "1.0.0", uses: { "kit-core": "^1.1.0", other: "*" } }, have), [{ id: "other", range: "*", have: null }]);
  assert.deepEqual(u.unmetUses({ id: "x", version: "1.0.0", uses: { "kit-core": "^2.0.0" } }, have), [{ id: "kit-core", range: "^2.0.0", have: "1.2.0" }]);
  assert.deepEqual(u.dependentsOf("kit-core", have), ["mid", "app"]);
  assert.deepEqual(u.heldBy("kit-core", "2.0.0", have).map((x) => x.id), ["mid"]);
  assert.deepEqual(u.heldBy("kit-core", "1.9.0", have), []);
  assert.equal(u.isBreaking("1.2.0", "2.0.0"), true);
  assert.equal(u.isBreaking("1.2.0", "1.3.0"), false);
  assert.equal(u.isBreaking("0.1.0", "0.2.0"), true);
});

test("the targets of an optimization are judged, and a test is never replaced; a refactor's pin must pass now", async () => {
  const { store, tests } = await world();
  assert.equal(tests.judgeRun({ ok: true, ms: 40, calls: ["ai.ask", "ai.ask"] }, { maxMs: 100, maxCalls: { "ai.": 1 } }).ok, false);
  assert.equal(tests.judgeRun({ ok: true, ms: 400, calls: [] }, { maxMs: 100 }).ok, false);
  assert.equal(tests.judgeRun({ ok: true, ms: 40, calls: ["ai.ask"] }, { maxMs: 100, maxCalls: { "ai.": 1 } }).ok, true);
  store.createLambda(fn("pin.sum", BASE(1)));
  const part = { kind: "lambda" as const, name: "pin.sum" };
  assert.equal((await tests.addReproTest({ part, name: "pin", spec: { expect: { result: { v: 1 } } } })).saved, false, "green is refused as a red test");
  assert.equal((await tests.addReproTest({ part, name: "pin", spec: { expect: { result: { v: 1 } } }, mode: "green" })).saved, true);
  assert.equal((await tests.addReproTest({ part, name: "wrong", spec: { expect: { result: { v: 2 } } }, mode: "green" })).saved, false, "a pin that fails now is no pin");
  const again = await tests.addReproTest({ part, name: "pin", spec: { expect: { result: { v: 2 } } } });
  assert.equal(again.saved, false);
  assert.match(again.why, /already/);
});

test("a change needs its red test, runs the chain, is put back when it breaks what is built on it — unless declared, then it is offered to be adapted", async () => {
  const { store, tests, change } = await world();
  store.createLambda(fn("chain.base", BASE(1)));
  store.createLambda(fn("chain.caller", CALLER, { zeff: ["lambda.invoke"] }));
  const base = { kind: "lambda" as const, name: "chain.base" };
  // the dependent's test, brought by a plugin (kept as its own): it expects what the base gives now
  tests.keepPluginTests("chain-app", [{ part: { kind: "lambda", name: "chain.caller" }, name: "caller passes the value on", spec: { event: {}, expect: { result: { out: 1 } } } }]);
  assert.deepEqual((await change.dependentParts(base)).map((p) => p.name), ["chain.caller"]);
  const set = (v: number) => () => void store.saveLambda(fn("chain.base", BASE(v)));
  const revert = () => void store.saveLambda(fn("chain.base", BASE(1)));
  const value = async () => ((await (await import("@/plugins/workspace/lambdas/run")).invokeLambda("chain.base", {})) as { result: { v: number } }).result.v;

  // no test: no change
  const none = await change.guardedChange({ part: base, kind: "fix", apply: set(2), revert });
  assert.equal(none.ok, false);
  assert.match(none.ok ? "" : none.why, /No test first/);
  // a test that is red: the target
  assert.equal((await tests.addReproTest({ part: base, name: "gives two", spec: { expect: { result: { v: 2 } } } })).saved, true);
  // the change makes it green but breaks the caller (it expected 1): put back, named
  const broke = await change.guardedChange({ part: base, kind: "fix", apply: set(2), revert });
  assert.equal(broke.ok, false);
  assert.match(broke.ok ? "" : broke.why, /chain\.caller/);
  assert.equal(await value(), 1, "put back");
  // declared: kept, adapting offered
  const kept = await change.guardedChange({ part: base, kind: "fix", breaks: ["lambda:chain.caller"], apply: set(2), revert });
  assert.equal(kept.ok, true);
  assert.equal(await value(), 2);
  assert.deepEqual(kept.ok ? kept.expected : [], ["lambda:chain.caller"]);
  const { openProposals } = await import("@/lib/proposals");
  assert.ok(openProposals("rsi").some((p) => p.kind === "adapt" && p.subjectRef === "lambda:chain.caller"), "an offer to adapt the caller");
  // a refactor starts green: now the caller's test is red but it is not the base's own; the base's tests are green
  const refactor = await change.guardedChange({ part: base, kind: "refactor", apply: set(2), revert });
  assert.equal(refactor.ok, true);
});

test("a plugin's own tests are taken up and a red one is offered to be fixed; an update its dependents don't fit waits", async () => {
  const { change } = await world();
  change.noteHeldUpdate({ plugin: "kit-core", from: "1.2.0", to: "2.0.0", dependents: ["app"] });
  const { openProposals } = await import("@/lib/proposals");
  const p = openProposals("rsi").find((x) => x.subjectRef === "plugin:app");
  assert.ok(p && p.kind === "adapt" && /kit-core 1\.2\.0 → 2\.0\.0/.test(JSON.stringify(p.payload)));
  const again = change.noteHeldUpdate({ plugin: "kit-core", from: "1.2.0", to: "2.0.0", dependents: ["app"] });
  assert.equal(again, undefined);
  assert.equal(openProposals("rsi").filter((x) => x.subjectRef === "plugin:app").length, 1, "named again: still one");
});
