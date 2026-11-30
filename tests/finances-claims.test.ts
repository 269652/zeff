import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A letter's claim against the debts app: the action "update the debt" sets the open amount (only when you run it); the debts report as a
 * document shows each debt with its figures; the document readers see each new document once.
 */
setupTempData();

async function setup() {
  const { setInstalled } = await import("@/plugins/state");
  for (const p of ["workspace", "people", "todos", "cases", "finances", "documents"]) setInstalled(p, true);
  const { ensureDebtsDatabase } = await import("@/plugins/finances/database");
  return (await ensureDebtsDatabase())!;
}

test("the action 'update the debt' sets a debt of your own to what the letter says — and says what it did", async () => {
  await setup();
  const { createDebt } = await import("@/plugins/finances/own");
  const { runDebtUpdate } = await import("@/plugins/finances/run-debt-update");
  const { getPage } = await import("@/plugins/workspace/store");
  const { DEBT } = await import("@/plugins/finances/fields");
  const id = createDebt({ title: "Kredit Postbank", creditorName: "Postbank", amount: 2000, due: null, installment: 50 });
  assert.equal(getPage(id)!.props[DEBT.open], 2000);
  const r = await runDebtUpdate({ type: "debt-update", debt: id, name: "Postbank", open: "2384.17", total: "", was: "2000.00", doc: "", asOf: "2026-11-28" });
  assert.equal(getPage(id)!.props[DEBT.open], 2384.17);
  assert.equal(getPage(id)!.props[DEBT.total], 2000, "the original amount stays when the letter doesn't name one");
  assert.match(r.what, /2\.384,17/);
  await assert.rejects(() => runDebtUpdate({ type: "debt-update", debt: 999999, name: "x", open: "1.00", total: "", was: "", doc: "", asOf: "" }), /debts app/);
});

test("the action is cleaned: a debt and an amount are needed; amounts in German notation are read", async () => {
  const { FINANCES_ACTIONS } = await import("@/plugins/finances/actions");
  const a = FINANCES_ACTIONS[0];
  assert.equal(a.clean({ debt: 0, open: "12,00" }, {} as never), null);
  const op = a.clean({ debt: 7, open: "2.384,17 €", was: "2000", doc: "doc:3", asOf: "2026-11-28", name: "Postbank" }, {} as never)!;
  assert.equal(op.open, "2384.17");
  assert.equal(op.doc, "doc:3");
});

test("the debts report: each debt with creditor and open amount, the sum — HTML for the PDF", async () => {
  await setup();
  const { createDebt } = await import("@/plugins/finances/own");
  createDebt({ title: "Rechnung Stadtwerke", creditorName: "Stadtwerke", amount: 80, due: null, installment: null });
  const { debtReportHtml } = await import("@/plugins/finances/debt-report");
  const html = debtReportHtml("owe");
  assert.match(html, /Schuldenübersicht/);
  assert.match(html, /Stadtwerke/);
  assert.match(html, /80,00/);
  const { listGenerators } = await import("@/plugins/documents/generators");
  await import("@/plugins/finances/server");
  assert.ok(listGenerators().some((g) => g.id === "core:finances.debts-overview"), "Finances offers it as a document to make");
});

test("document readers: each new document once — none again on the next run", async () => {
  await setup();
  const { docReviewersPoint, runDocumentReviewers } = await import("@/plugins/documents/reviewers");
  const { addDocument } = await import("@/plugins/documents/store");
  const { getSqlite } = await import("@/db");
  const seen: number[] = [];
  docReviewersPoint.contribute("documents", [{ id: "r", source: "Test", review: async (docs) => (seen.push(...docs.map((d) => d.id)), 0) }]);
  const { doc } = addDocument("Intrum.txt", Buffer.from("Forderung 1.234,56 €"), "text/plain");
  getSqlite().prepare("update documents set status = 'ready', text = 'Forderung 1.234,56 €' where id = ?").run(doc.id);
  await runDocumentReviewers();
  assert.ok(seen.includes(doc.id));
  const before = seen.length;
  await runDocumentReviewers();
  assert.equal(seen.length, before, "not again");
});

test("the view language knows a todo's guided steps (<workflow>) and things put in a corner of a card (<check corner>, <dot corner>)", async () => {
  const { renderView } = await import("@/plugins/workspace/view-template");
  const r = renderView(`<box action="state" state="x" value="1"><check bind="checked" value="1" corner=tl/><dot color="#4f46e5" corner=br tip="Unread"/></box><workflow todo="226" summary="{}"/>`, { rows: [], props: [], titleName: "Name", state: {}, app: {}, db: { id: 1, title: "T" } });
  assert.deepEqual(r.errors, []);
  const flat = JSON.stringify(r.nodes);
  assert.match(flat, /"t":"workflow"/);
  assert.match(flat, /"corner":"tl"/);
  assert.match(flat, /"corner":"br"/);
});
