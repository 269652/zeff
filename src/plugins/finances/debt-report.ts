import type { DocGenerator } from "@/plugins/documents/generators";
import { t } from "@/lib/i18n/server";
import { localDay } from "@/lib/dates";
import { listTodos } from "@/lib/todos/store";
import { debtPlans, debtsDbId } from "./debts";

/**
 * The debts app's report as a file — the same figures its printed page ("Print / save as PDF") shows: each debt with its creditor, who
 * collects it, its case number, what is open, the instalment and the next payment; the sums, the monthly rates and the day you are
 * debt-free. Made on request (a todo that needs "a list of my debts" for a creditor or a debt counselling). Server only.
 */

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const eur = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("de-DE", { style: "currency", currency: "EUR" }));
const day = (d: string | null | undefined) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString("de-DE") : "—");

export function debtReportHtml(dir: "owe" | "owed"): string {
  const today = localDay();
  const { debts, summary } = debtPlans(today, dir);
  const open = debts.reduce((s, d) => s + (d.open || 0), 0);
  const title = dir === "owe" ? "Schuldenübersicht" : "Forderungsübersicht";
  const rows = debts
    .map(
      (d) => `<tr>
  <td><b>${esc(d.creditor || d.title)}</b>${d.collector && d.collector !== d.creditor ? `<div class="sub">über ${esc(d.collector)}</div>` : ""}</td>
  <td>${esc(d.label || "—")}</td>
  <td class="num">${eur(d.total)}</td>
  <td class="num"><b>${eur(d.open)}</b></td>
  <td class="num">${d.installment ? `${eur(d.installment)}${d.day ? `<div class="sub">zum ${d.day}.</div>` : ""}` : "—"}</td>
  <td>${day(d.nextDue)}</td>
  <td class="small">${esc(d.contact).replace(/\n/g, "<br>")}</td>
</tr>`,
    )
    .join("\n");
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${title}</title><style>
  body { font: 10.5pt/1.4 "Segoe UI", Arial, sans-serif; color: #18181b; margin: 0; }
  h1 { font-size: 18pt; margin: 0 0 2pt; } .as-of { color: #71717a; margin-bottom: 12pt; }
  .tiles { display: flex; gap: 8pt; margin-bottom: 14pt; } .tile { flex: 1; border: 1px solid #e4e4e7; border-radius: 6pt; padding: 6pt 8pt; }
  .tile .k { color: #71717a; font-size: 8.5pt; text-transform: uppercase; letter-spacing: .03em; } .tile .v { font-size: 13pt; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; } th { text-align: left; font-size: 8.5pt; color: #52525b; text-transform: uppercase; border-bottom: 1.5px solid #18181b; padding: 4pt; }
  td { border-bottom: 1px solid #e4e4e7; padding: 5pt 4pt; vertical-align: top; } .num { text-align: right; white-space: nowrap; }
  .sub { color: #71717a; font-size: 8.5pt; } .small { font-size: 8.5pt; color: #3f3f46; } tfoot td { font-weight: 700; border-top: 1.5px solid #18181b; border-bottom: 0; }
  tr { page-break-inside: avoid; }
</style></head><body>
<h1>${title}</h1>
<div class="as-of">Stand ${day(today)}</div>
<div class="tiles">
  <div class="tile"><div class="k">${dir === "owe" ? "Offen insgesamt" : "Ausstehend insgesamt"}</div><div class="v">${eur(open)}</div></div>
  <div class="tile"><div class="k">Raten im Monat</div><div class="v">${eur(summary.monthlyRates)}</div></div>
  <div class="tile"><div class="k">${dir === "owe" ? "Schuldenfrei am" : "Ausgeglichen am"}</div><div class="v">${day(summary.debtFree)}</div></div>
  <div class="tile"><div class="k">Positionen</div><div class="v">${debts.length}</div></div>
</div>
<table>
  <thead><tr><th>${dir === "owe" ? "Gläubiger" : "Schuldner"}</th><th>Aktenzeichen</th><th class="num">Ursprünglich</th><th class="num">Offen</th><th class="num">Rate</th><th>Nächste Zahlung</th><th>Kontakt</th></tr></thead>
  <tbody>${rows || `<tr><td colspan="7">Keine Einträge.</td></tr>`}</tbody>
  <tfoot><tr><td colspan="3">Summe</td><td class="num">${eur(open)}</td><td class="num">${eur(summary.monthlyRates)}</td><td colspan="2"></td></tr></tfoot>
</table>
</body></html>`;
}

/** Debts still to be brought up to what their letters say (the claim check's todos, open): the overview would show the old amounts. */
function pendingUpdates(): string[] {
  try {
    return listTodos({ status: "open" })
      .filter((x) => x.ops.some((o) => o.type === "debt-update"))
      .map((x) => `${x.ref}: ${x.text}`);
  } catch {
    return [];
  }
}

const make = (dir: "owe" | "owed") => async () => {
  const { htmlToPdf } = await import("@/lib/web/pdf");
  const data = await htmlToPdf(debtReportHtml(dir));
  return { name: `${dir === "owe" ? "Schuldenuebersicht" : "Forderungsuebersicht"}-${localDay()}.pdf`, mime: "application/pdf", data };
};

export const DEBT_REPORTS: DocGenerator[] = [
  {
    id: "debts-overview",
    label: () => t("Debts overview (PDF)"),
    describe: () => "Schuldenübersicht / Aufstellung der Verbindlichkeiten als PDF: jede Schuld mit Gläubiger, Inkasso, Aktenzeichen, ursprünglichem und offenem Betrag, Rate, nächster Zahlung und Kontakt; Summe der offenen Schulden, monatliche Raten, Datum schuldenfrei. Passt für Nachweise über Verbindlichkeiten (Vermögensaufstellung, Schuldnerberatung, Inkasso, Ratenzahlungsvereinbarung).",
    available: () => debtsDbId() !== null,
    blockers: pendingUpdates,
    generate: make("owe"),
  },
  {
    id: "claims-overview",
    label: () => t("Claims overview (PDF)"),
    describe: () => "Forderungsübersicht als PDF: was andere dir schulden, je Schuldner mit offenem Betrag, Rate und nächster Zahlung.",
    available: () => debtsDbId() !== null,
    generate: make("owed"),
  },
];
