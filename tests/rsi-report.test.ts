import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Benchmarks from real use (docs/rsi.md): every repair of a real problem is noted in the ledger as it ends — anonymous — and its fate
 * followed while its problem is kept; the report sums it up over a period, with the rules' records, as JSON to download (<download>).
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "llm", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  const p = await import("@/lib/problems");
  for (const x of p.listProblems()) p.setProblemStatus(x.id, "dismissed");
  return { p };
}

/** A stand-in AI that repairs the flow being repaired (its calls, then its words). */
function fixer() {
  let called = false;
  return async () => {
    if (called) {
      called = false;
      return { calls: [], reply: "Took the step that names a missing action out." };
    }
    called = true;
    const { listProblems } = await import("@/lib/problems");
    const p = listProblems({ all: true }).find((x) => x.status === "fixing")!;
    return { calls: [{ tool: "workspace_repro_test", args: { part: { kind: "flow", name: p.ref.split(":").slice(1).join(":") }, name: "it works", expect: { ok: true } } }, { tool: "workspace_save_flow", args: { name: p.ref.split(":").slice(1).join(":"), nodes: [{ id: "r", kind: "return", value: { ok: true } }] } }], reply: "" };
  };
}

test("an error's class from its words — never kept itself", async () => {
  const { errorClass } = await import("@/rsi/ledger");
  assert.equal(errorClass("SyntaxError: Unexpected token ';'"), "syntax");
  assert.equal(errorClass("There is no action “x.y”."), "missing");
  assert.equal(errorClass("unknown element <grid2>"), "missing");
  assert.equal(errorClass("TypeError: Cannot read properties of undefined"), "type");
  assert.equal(errorClass("The Copilot CLI took longer than 10 minutes — stopped."), "timeout");
  assert.equal(errorClass("Your plan's monthly quota is used up"), "quota");
  assert.equal(errorClass("fetch failed: ECONNREFUSED"), "network");
  assert.equal(errorClass("Not allowed: the flow wasn't granted db:5"), "permission");
  assert.equal(errorClass("Rechnung Mai fehlt"), "other");
});

test("a real repair is noted as it ends, its fate followed; the report says it all without a name, a title or an error's text", async () => {
  const { p } = await world();
  const { FAULTS } = await import("@/rsi/bench");
  const planted = await FAULTS.find((f) => f.id === "flow-missing-action")!.plant("secretname");
  const id = p.recordProblem({ kind: "flow", ref: planted.ref, title: "The flow “Invoices for Ann Example” failed", error: "There is no action “bench.nothere”. ann@example.com", owner: { layer: "app", plugin: "acme-private", part: "flow x" } })!;
  const { startProblemFix } = await import("@/rsi/repair");
  await startProblemFix(id, "default", fixer(), { auto: true, trial: true });
  for (let i = 0; i < 300 && p.getProblem(id)!.status === "fixing"; i++) await new Promise((r) => setTimeout(r, 20));

  const { ledger, followRepairs } = await import("@/rsi/ledger");
  const line = ledger()[0];
  assert.deepEqual(
    { kind: line.kind, layer: line.layer, errorClass: line.errorClass, by: line.by, reproduced: line.reproduced, green: line.green, tries: line.tries, ended: line.ended, verified: line.verified },
    { kind: "flow", layer: "app", errorClass: "missing", by: "zeff", reproduced: true, green: true, tries: 1, ended: "changed", verified: false },
  );

  // It works again afterwards: verified — noted even after its problem is gone.
  p.partWentWell("flow", planted.ref);
  followRepairs(p.listProblems({ all: true }));
  assert.equal(ledger()[0].verified, true);
  assert.equal(followRepairs([]), 0, "no problem kept any more: the line stays as it was");
  assert.equal(ledger()[0].verified, true);

  // A rule of yours and Zeff's own, with records.
  const { setPref } = await import("@/lib/prefs");
  const { EFFECTS_PREF } = await import("@/rsi/effects");
  const old = new Date(Date.now() - 5 * 864e5).toISOString();
  setPref(EFFECTS_PREF, [
    { at: old, rule: "when flow:Invoices-for-Ann fails => repair", intent: "repair", subject: "flow:9", situation: "fails" },
    { at: old, rule: "auto-fix", intent: "repair", subject: `flow:${planted.ref}`, situation: "fails" },
  ]);
  const { saveOwnRules } = await import("@/rsi/rules");
  saveOwnRules("when flow:Invoices-for-Ann fails => repair");

  const { repairReport, REPORT_SCHEMA } = await import("@/rsi/report");
  const r = await repairReport();
  assert.equal(r.schema, REPORT_SCHEMA);
  assert.equal(r.summary.repairs, 1);
  assert.equal(r.summary.reproduced, 1);
  assert.equal(r.summary.green, 1);
  assert.equal(r.summary.verified, 1);
  assert.equal(r.summary.heldShare, 1);
  assert.equal(r.summary.rolledBack, 0);
  assert.equal(r.byKind.flow.repairs, 1);
  assert.deepEqual(r.repairs.map((x) => x.n), [1], "lines numbered anew");
  assert.ok(!("key" in r.repairs[0]), "the local key stays home");
  assert.deepEqual(r.rules.map((x) => x.rule).sort(), ["auto-fix", "own-1"]);

  const json = JSON.stringify(r);
  for (const secret of ["secretname", "Invoices", "Ann", "ann@example.com", "acme-private", "bench.nothere", "Took the step", planted.ref]) assert.ok(!json.includes(secret), `not in the report: ${secret}`);

  const { RSI_FLOW_ACTIONS } = await import("@/rsi/flow-actions");
  const action = RSI_FLOW_ACTIONS.find((a) => a.name === "rsi.report")!;
  assert.equal(action.view, "auto");
  const out = (await action.run({ days: 30 }, { dryRun: false } as never)) as { kinds: { kind: string; repairs: number; green: number }[]; json: string };
  assert.deepEqual(out.kinds, [{ kind: "flow", repairs: 1, reproduced: 1, green: 1, kept: 0, rolledBack: 0, verified: 1, recurred: 0, flagged: 0 }]);
  assert.equal(JSON.parse(out.json).summary.repairs, 1);
});

test("<download>: a text saved as a file — checked like any element, its type one of a few", async () => {
  const { createPage } = await import("@/plugins/workspace/store");
  const { checkViewTemplate } = await import("@/plugins/workspace/view-check");
  const db = createPage({ kind: "database", title: "Exports", schema: { titleName: "Name", properties: [], views: [] } as never });
  assert.deepEqual(checkViewTemplate(db, '<download text="{{ state.x }}" name="a.json" type=json label="Download"/>').errors, []);
  const c = checkViewTemplate(db, '<download text="x" type=exe/>');
  assert.ok([...c.errors, ...c.warnings].some((w) => /exe/.test(w.message)), "an executable isn't a type it makes: named");
});
