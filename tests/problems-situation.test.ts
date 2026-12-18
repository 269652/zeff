import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Reproduced, then repaired (docs/rsi.md): a problem keeps the situation it happened in and the environment — so the assistant can
 * reproduce it in a test — and a function's run is recorded, so it can be played again without the network and without doing anything.
 * A repair is strict TDD: a test saved only red, and the problem's check runs its part's tests.
 */

type Res = { isError?: boolean; content: { text: string }[] };
const text = (r: Res) => r.content.map((c) => c.text).join("\n");

async function tools() {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const { registerWorkspaceTools } = await import("@/plugins/workspace/mcp");
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  const server = { registerTool: (name: string, _def: unknown, h: (...a: unknown[]) => unknown) => void handlers.set(name, h) };
  const ok = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });
  const run = async (fn: () => unknown) => {
    try {
      return await fn();
    } catch (e) {
      return fail(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  registerWorkspaceTools(server as never, { run, ok, fail } as never);
  return (name: string, args: unknown) => handlers.get(name)!(args, {}) as Promise<Res>;
}

test("a problem keeps the situation it happened in — secrets hidden — the environment, and its last times' situations", async () => {
  const { withSituation } = await import("@/kernel/situation");
  const { getProblem, recordProblem } = await import("@/lib/problems");
  const id = withSituation({ flow: "orders.sync", input: { day: "2026-12-18", apiKey: "abc123", headers: { authorization: "Bearer xyz" } } }, () =>
    recordProblem({ kind: "flow", ref: "1:orders.sync", title: "Orders sync failed", error: "boom", detail: { situation: { step: "fetch" } } }),
  )!;
  const p = getProblem(id)!;
  const s = p.detail.situation as Record<string, unknown>;
  assert.equal(s.flow, "orders.sync");
  assert.equal(s.step, "fetch", "what the recorder adds joins the run's");
  assert.deepEqual(s.input, { day: "2026-12-18", apiKey: "<secret>", headers: { authorization: "<secret>" } }, "values under a secret's name hidden");
  assert.equal(p.detail.env?.node, process.version);
  assert.ok(p.detail.env?.zeff, "Zeff's version");
  // the same failure again, from another input: its earlier situation is kept among the last times
  withSituation({ flow: "orders.sync", input: { day: "2026-12-19" } }, () => recordProblem({ kind: "flow", ref: "1:orders.sync", title: "Orders sync failed", error: "boom" }));
  const again = getProblem(id)!;
  assert.equal((again.detail.situation as { input: { day: string } }).input.day, "2026-12-19");
  assert.equal(again.detail.seen?.length, 1);
  assert.equal((again.detail.seen![0].situation as { input: { day: string } }).input.day, "2026-12-18");
  // a huge one is cut to fit
  const { cleanSituation } = await import("@/lib/problems");
  const big = cleanSituation({ page: "x".repeat(2_000_000) })!;
  assert.ok(JSON.stringify(big).length < 300_000);
  assert.equal(big.truncated, true);
});

test("a function's failed run is kept with its event and what its calls got — played again from that recording, nothing asked", async () => {
  const store = await import("@/plugins/workspace/lambdas/store");
  const { runLambda } = await import("@/plugins/workspace/lambdas/run");
  const { getProblem, listProblems } = await import("@/lib/problems");
  // reads a price; a missing "price" (the API changed) is the failure
  store.saveLambda({
    manifest: { name: "shop.price", label: "Price", what: "A product's price.", kind: "function", web: ["api.example.org"] } as never,
    files: { "index.mjs": 'export async function handler(event) {\n  const r = await fetch(`https://api.example.org/p/${event.id}`);\n  const j = await r.json();\n  return { price: j.price.amount };\n}\n' },
  });
  const l = store.getLambda("shop.price")!;
  const tape = { fetches: [{ method: "GET", url: "https://api.example.org/p/7", status: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ cost: { amount: 12 } })).toString("base64") }], calls: [] };
  // played from a recording: no network — the answer is the recorded one, and it fails as the real run would have
  const played = await runLambda(l, { id: 7 }, { replay: tape });
  assert.equal(played.ok, false);
  assert.match((played as { error: string }).error, /amount|undefined/);
  // a call the recording lacks is said so
  const off = await runLambda(l, { id: 8 }, { replay: tape });
  assert.match((off as { error: string }).error, /Not in the recording: GET https:\/\/api\.example\.org\/p\/8/);
  assert.equal(listProblems({ all: true }).filter((p) => p.ref === "shop.price").length, 0, "a replay is never a problem");

  // the real run (here: the address can't be reached — its failure is recorded with the event and the call's outcome)
  const real = await runLambda(l, { id: 7 }, { resolve: async () => ["127.0.0.1"] });
  assert.equal(real.ok, false);
  const p = listProblems({ all: true }).find((x) => x.ref === "shop.price")!;
  const s = getProblem(p.id)!.detail.situation as { lambda: string; event: { id: number }; tape?: { fetches: { url: string }[] } };
  assert.equal(s.lambda, "shop.price");
  assert.deepEqual(s.event, { id: 7 });
  assert.equal(s.tape?.fetches[0]?.url, "https://api.example.org/p/7", "what its call got (here: the failure) is recorded");
});

test("strict TDD: a reproduction test is saved only red; the problem's check runs its part's tests — red before the repair, green after", async () => {
  const call = await tools();
  const store = await import("@/plugins/workspace/lambdas/store");
  const { recordProblem } = await import("@/lib/problems");
  const { checkPart } = await import("@/rsi/verify");
  const { getProblem } = await import("@/lib/problems");
  const body = Buffer.from(JSON.stringify({ cost: { amount: 12 } })).toString("base64");
  const tape = { fetches: [{ method: "GET", url: "https://api.example.org/p/7", status: 200, headers: {}, body }], calls: [] };
  const id = recordProblem({ kind: "lambda", ref: "shop.price", title: "Function “Price” failed", error: "Cannot read properties of undefined (reading 'amount')", detail: { situation: { lambda: "shop.price", event: { id: 7 }, tape } } })!;

  // the situation is there to read
  assert.match(text(await call("workspace_problem_situation", { id })), /"lambda": "shop.price"[\s\S]*cost/);
  // a test that passes already reproduces nothing: refused
  const green = await call("workspace_repro_test", { problem: id, part: { kind: "lambda", name: "shop.price" }, name: "wrong", event: { id: 7 }, tape, expect: { error: "amount" } });
  assert.ok(green.isError);
  assert.match(text(green), /passes already/);
  // red now: saved
  const red = await call("workspace_repro_test", { problem: id, part: { kind: "lambda", name: "shop.price" }, name: "price under cost", from_situation: true, expect: { ok: true, result: { price: 12 } } });
  assert.ok(!red.isError, text(red));
  assert.match(text(red), /RED now/);
  // the check runs it: red before the repair …
  const before = await checkPart(getProblem(id)!);
  assert.deepEqual({ checked: before.checked, ok: before.ok }, { checked: true, ok: false });
  // … the repair (reads both shapes) …
  store.saveLambda({
    manifest: { name: "shop.price", label: "Price", what: "A product's price.", kind: "function", web: ["api.example.org"] } as never,
    files: { "index.mjs": 'export async function handler(event) {\n  const r = await fetch(`https://api.example.org/p/${event.id}`);\n  const j = await r.json();\n  return { price: (j.price ?? j.cost).amount };\n}\n' },
  }, { by: "ai" });
  // … green after — though what the AI wrote stays switched off: a replay does nothing for real
  const after = await checkPart(getProblem(id)!);
  assert.deepEqual({ checked: after.checked, ok: after.ok }, { checked: true, ok: true });
  assert.match(text(await call("workspace_run_tests", { kind: "lambda", name: "shop.price" })), /1 green, 0 red/);
  // the check before a change, with no check of its own: a test proven red during the repair counts as reproduced
  const { withProvenRed } = await import("@/rsi/verify");
  assert.deepEqual(await withProvenRed({ checked: false }, id, "2000-01-01"), { checked: true, ok: false, why: "red first: price under cost" });
});

test("the repair's words: strict TDD — reproduce in a test first (red), then repair, then every test green", async () => {
  const { FIX_INSTRUCTIONS, FIX_ALL_INSTRUCTIONS } = await import("@/rsi/repair");
  for (const words of [FIX_INSTRUCTIONS, FIX_ALL_INSTRUCTIONS]) {
    assert.match(words, /Strict TDD, red first, then green/);
    assert.match(words, /workspace_problem_situation/);
    assert.match(words, /workspace_repro_test/);
    assert.match(words, /workspace_run_tests/);
    assert.match(words, /failing unit test that reproduces it/);
  }
});
