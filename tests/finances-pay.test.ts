import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

setupTempData();

/**
 * The debts screen's own parts (zeff-plugins/plugins/finances-ext): private loans can be left out, and the tab "What I can pay" works out
 * what one creditor can get — the attachable amount less the instalments to the others, and how that grows as those end.
 */

const skip = skipWithoutRepo("finances-ext");
const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString("sv-SE");

type Pay = {
  ready: boolean;
  targets: [string, string][];
  deducted: number;
  free: number;
  offer: number;
  over: number;
  under: number;
  rows: { who: string; rate: number }[];
  waiting: { who: string }[];
  steps: { amount: number; ended: string }[];
  months: number | null;
  paidBy: string | null;
};
type App = { debts: { creditor: string }[]; open: number; fixedOn: boolean; hidden: { count: number; open: number } | null; pay: Pay | null };

test("private loans left out, and what one creditor can get after the instalments to the others", { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-finances-pay-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("finances-ext"), path.join(dir, "finances-ext"), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "people", "cases", "finances"]) setInstalled(id as never, true);
  await import("@/plugins/contributions");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("finances-ext", true);

  const { ensureDebtsDatabase } = await import("@/plugins/finances/database");
  assert.ok(await ensureDebtsDatabase());
  const { createDebt } = await import("@/plugins/finances/own");
  const org = "organization" as const;
  createDebt({ title: "Loan", creditorName: "Bank AG", creditorKind: org, amount: 6000, due: day(5), installment: 300 });
  const claim = createDebt({ title: "Claim", creditorName: "Inkasso GmbH", creditorKind: org, amount: 25000, due: day(5), installment: 500 });
  createDebt({ title: "Phone", creditorName: "Telco", creditorKind: org, amount: 200, due: day(5), installment: 100 }); // two months
  createDebt({ title: "Open bill", creditorName: "Stadtwerke", creditorKind: org, amount: 80, due: null, installment: null }); // no plan
  createDebt({ title: "From a friend", creditorName: "Alex", creditorKind: "person", amount: 400, due: day(5), installment: 200 });
  const stale = createDebt({ title: "Sam", creditorName: "Sam", creditorKind: "person", amount: 50, due: null, installment: null });
  // (a creditor link that points nowhere — a contact since removed: the contact of the debt's name decides)
  const { setCell } = await import("@/plugins/workspace/store");
  const { DEBT } = await import("@/plugins/finances/fields");
  setCell(stale, DEBT.creditor, [99999]);

  const { getLambda } = await import("@/plugins/workspace/lambdas/store");
  const { runLambda } = await import("@/plugins/workspace/lambdas/run");
  const lambda = getLambda("finances.debts-app");
  assert.ok(lambda, "the plugin's lambda is there");
  const read = async (event: Record<string, unknown>) => {
    const r = await runLambda(lambda!, { dir: "owe", withFixed: "true", noPrivate: "", ...event });
    assert.ok(r.ok, r.ok ? "" : r.error);
    return JSON.parse(JSON.stringify((r as { result: unknown }).result)) as App;
  };

  const all = await read({});
  assert.equal(all.hidden, null);
  assert.equal(all.pay, null);
  assert.ok(all.debts.some((d) => d.creditor === "Alex"));
  const without = await read({ noPrivate: "true" });
  assert.deepEqual(without.hidden, { count: 2, open: 450 });
  assert.deepEqual(without.debts.map((d) => d.creditor).sort(), ["Bank AG", "Inkasso GmbH", "Stadtwerke", "Telco"]);
  assert.equal(without.open, all.open - 450);
  assert.equal((await read({ withFixed: "" })).fixedOn, false, "a switch turned off counts as off");

  const pay = async (event: Record<string, unknown> = {}) => (await read({ dir: "pay", noPrivate: "true", to: String(claim), attachable: "1.000,50", stepup: "true", ...event })).pay!;
  const p = await pay();
  assert.equal(p.ready, true);
  assert.deepEqual(p.rows.map((r) => [r.who, r.rate]), [["Telco", 100], ["Bank AG", 300]], "the instalments to the others, the one ending first on top — not the creditor's own");
  assert.equal(p.deducted, 400);
  assert.equal((p as unknown as { unsure: string }).unsure, "", "all have a due day");
  assert.equal(p.free, 600.5);
  assert.equal(p.offer, 600, "no offer of your own: what is free, in whole euros");
  assert.deepEqual(p.waiting.map((w) => w.who), ["Stadtwerke"]);
  assert.deepEqual(p.steps.map((x) => [x.amount, x.ended]), [[600, ""], [700, "Telco"], [1000, "Bank AG"]]);
  assert.ok(p.paidBy && p.months! < 42, "freed instalments bring it forward");
  assert.ok(p.targets.length === 5 && p.targets[0][0] === "", "a choice per debt listed, and none");

  const flat = await pay({ stepup: "" });
  assert.deepEqual(flat.steps.map((x) => x.amount), [600]);
  assert.equal(flat.months, 42);
  assert.equal((await pay({ offer: "350" })).under, 250.5);
  assert.equal((await pay({ offer: "700" })).over, 99.5);
  assert.equal((await pay({ attachable: "" })).ready, false);
  assert.equal((await pay({ to: "" })).ready, false);

  // The screen draws the sheet, and says on paper that private loans are not on it.
  const { renderView } = await import("@/plugins/workspace/view-template");
  const template = fs.readFileSync(path.join(repoPlugin("finances-ext"), "views", "debts.html"), "utf8");
  const draw = (state: Record<string, string>, app: unknown) => renderView(template, { rows: [], props: [], titleName: "Name", state, app: {}, data: { app }, db: { id: 1, title: "Debts" }, now: new Date(), locale: "de-DE" } as never, { parts: [], actions: [] });
  const sheet = draw({ dir: "pay", noprivate: "true" }, await read({ dir: "pay", noPrivate: "true", to: String(claim), attachable: "1000.50" }));
  assert.deepEqual(sheet.errors, []);
  const text = JSON.stringify(sheet.nodes);
  for (const s of ["What I can pay each month", "Private loans are not listed here.", "Instalments to other creditors", "What this creditor gets", "Telco"]) assert.ok(text.includes(s), s);
  assert.ok(!text.includes("Alex"), "nothing of the private loans on it");
  assert.ok(!text.includes("Monthly payments until debt-free"), "the overview isn't drawn with it");
  const empty = draw({ dir: "pay" }, await read({ dir: "pay" }));
  assert.deepEqual(empty.errors, []);
  assert.ok(JSON.stringify(empty.nodes).includes("Choose the creditor"));
  assert.ok(JSON.stringify(draw({}, all).nodes).includes("Monthly payments until debt-free"), "the overview as before");

  // Printed, the overview keeps its names and figures (links that are marked to print), and its words are said in your language —
  // also those a condition chooses and those under a tile.
  type Node = { t: string; a: Record<string, string>; c: unknown[] } | string;
  const buttons = (nodes: unknown[]): Record<string, string>[] => (nodes as Node[]).flatMap((n) => (typeof n === "string" ? [] : [...(n.t === "button" ? [n.a] : []), ...buttons(n.c)]));
  const links = buttons(draw({}, all).nodes).filter((a) => a.variant === "link");
  assert.ok(links.some((a) => a.label === "Bank AG") && links.every((a) => a.print === "true" || a.label === "Set your income"), "a name or a figure that can be clicked is printed too");
  const words: Record<string, string> = { Creditor: "Gläubiger", "Open in all": "Offen insgesamt", "of {0} in all": "von insgesamt {0}", "Creditors overview": "Gläubigerübersicht" };
  const german = JSON.stringify(renderView(template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data: { app: all }, db: { id: 1, title: "Debts" }, now: new Date(), locale: "de-DE", tr: (k: string) => words[k] ?? k } as never, { parts: [], actions: [] }).nodes);
  for (const w of ["Gläubiger", "Offen insgesamt", "von insgesamt", "Gläubigerübersicht"]) assert.ok(german.includes(w), w);
});
