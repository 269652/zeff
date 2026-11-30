import type { DocReviewer, ReviewDoc } from "@/plugins/documents/reviewers";
import { localDay } from "@/lib/dates";
import { debtPlans, debtsDbId } from "./debts";

/**
 * The claim check (a reader of new documents — documents/reviewers.ts): a letter that names what is owed (a collection agency, a reminder,
 * a statement of the claim) compared with the debts app. Its amount differs: a todo "update the debt" with the action that sets it — your
 * click, never by itself. A claim the app doesn't know: a todo to add it. Server only.
 */

const MONEY_LETTER = /(forderung|inkasso|mahnung|zahlungsaufforderung|offene[nrs]?\s+betrag|restschuld|saldo|hauptforderung|gesamtbetrag|vollstreckung|schuld)/i;
const AMOUNT = /\d{1,3}(?:\.\d{3})*,\d{2}\s*(?:€|eur)|(?:€|eur)\s*\d/i;

const SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          doc: { type: "string", description: "Die Kennung des Dokuments, z. B. doc:12" },
          debt: { type: "integer", description: "Die Nummer der Schuld aus der Liste, um die es geht — 0, wenn keine passt" },
          creditor: { type: "string", description: "Der ursprüngliche Gläubiger (z. B. Postbank)" },
          collector: { type: "string", description: "Wer einzieht (Inkasso, Kanzlei) — leer, wenn der Gläubiger selbst" },
          caseNumber: { type: "string", description: "Aktenzeichen / Kundennummer im Schreiben" },
          open: { type: "number", description: "Die aktuelle Gesamtforderung laut Schreiben in Euro (was jetzt insgesamt zu zahlen ist)" },
          total: { type: "number", description: "Die ursprüngliche Hauptforderung, wenn genannt — sonst 0" },
          asOf: { type: "string", description: "Stand / Datum des Schreibens, JJJJ-MM-TT" },
          why: { type: "string", description: "Ein Satz: woraus sich der Betrag zusammensetzt" },
        },
        required: ["doc", "debt", "creditor", "open"],
      },
    },
  },
  required: ["findings"],
};
type Finding = { doc: string; debt: number; creditor: string; collector?: string; caseNumber?: string; open: number; total?: number; asOf?: string; why?: string };

const euro = (n: number) => `${n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const deDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("de-DE");

async function review(docs: ReviewDoc[]): Promise<number> {
  if (!debtsDbId()) return 0;
  const letters = docs.filter((d) => MONEY_LETTER.test(`${d.name}\n${d.text}`) && AMOUNT.test(d.text));
  if (!letters.length) return 0;
  const today = localDay();
  const debts = [...debtPlans(today, "owe").debts, ...debtPlans(today, "owed").debts];
  const list = debts
    .map((d) => `${d.id}. ${d.dir === "owe" ? "Ich schulde" : "Mir geschuldet von"} ${d.creditor}${d.collector ? ` (eingezogen von ${d.collector})` : ""}${d.label ? `, Az. ${d.label}` : ""} — „${d.title}“: offen ${euro(d.open)}${d.total ? `, ursprünglich ${euro(d.total)}` : ""}`)
    .join("\n");
  const prompt = [
    "Du prüfst Schreiben, die eine Geldforderung nennen (Inkasso, Mahnung, Forderungsaufstellung), gegen meine Schulden-App.",
    "Für jedes Schreiben, das eine konkrete aktuelle Forderung gegen mich (oder von mir) beziffert: gib die Schuld aus der Liste an, um die es geht (am Gläubiger, am Inkassounternehmen, am Aktenzeichen oder an der Sache erkennbar — ein Inkassobüro zieht oft die Forderung eines anderen Gläubigers ein, etwa Intrum für die Postbank), und den Betrag, den das Schreiben als aktuell offen nennt (Gesamtforderung inkl. Zinsen und Kosten, wenn so angegeben).",
    "Passt keine Schuld, debt = 0. Schreiben ohne bezifferte Forderung (AGB, Werbung, Belege über Bezahltes) lässt du weg. Erfinde nichts: nur Beträge, die im Text stehen.",
    "",
    "# Meine Schulden-App",
    list || "(leer)",
    "",
    "# Schreiben",
    ...letters.map((d) => `[${d.ref}] ${d.name} (abgelegt ${d.createdAt.slice(0, 10)})\n${d.text.slice(0, 6000)}`),
  ].join("\n");
  const { runAi } = await import("@/lib/ai");
  const answer = await runAi<{ findings?: Finding[] }>(prompt, SCHEMA, { task: "claim-check", timeoutMs: 4 * 60000, maxBudgetUsd: 0.4 });
  const { addRefTodo, listTodos, setTodoOps } = await import("@/lib/todos/store");
  const open = listTodos({ status: "open" });
  let made = 0;
  for (const f of answer.output?.findings ?? []) {
    if (!/^doc:\d+$/.test(f.doc) || !letters.some((l) => l.ref === f.doc) || !(f.open > 0)) continue;
    const debt = debts.find((d) => d.id === f.debt);
    const who = `${f.creditor}${f.collector ? ` (${f.collector})` : ""}`;
    if (debt) {
      if (Math.abs(debt.open - f.open) < 0.5) continue; // (it says what the app says)
      // (the same proposal still open: not again)
      if (open.some((x) => x.ops.some((o) => o.type === "debt-update" && o.debt === debt.id && Math.abs(Number(o.open) - f.open) < 0.5))) continue;
      const text = `Schulden-App abgleichen: ${who} fordert laut Schreiben ${euro(f.open)}${f.asOf ? ` (Stand ${deDay(f.asOf)})` : ""}, die App hat ${euro(debt.open)}`;
      // (not merged into a similar one: each debt its own todo with its own action — two letters, two debts)
      const g = addRefTodo({ ticket: "", text, kind: "do", refs: [f.doc], runId: null }, { source: "Forderungsabgleich", prefix: "doc:", gate: false }) as { id?: number; todo?: { id: number } } | null;
      const id = g?.id ?? g?.todo?.id;
      if (!id) continue;
      setTodoOps(
        id,
        [{ type: "debt-update", debt: debt.id, name: debt.creditor + (debt.label ? ` · ${debt.label}` : ""), open: f.open.toFixed(2), total: f.total && f.total > 0 ? f.total.toFixed(2) : "", was: debt.open.toFixed(2), doc: f.doc, asOf: f.asOf && /^\d{4}-\d{2}-\d{2}$/.test(f.asOf) ? f.asOf : "" }],
        undefined,
        true,
      );
      made++;
    } else {
      const text = `Forderung von ${who} über ${euro(f.open)}${f.caseNumber ? ` (Az. ${f.caseNumber})` : ""} in die Schulden-App aufnehmen — sie steht dort noch nicht`;
      if (open.some((x) => x.text === text)) continue;
      const g = addRefTodo({ ticket: "", text, kind: "do", refs: [f.doc], runId: null }, { source: "Forderungsabgleich", prefix: "doc:" });
      if (g) made++;
    }
  }
  return made;
}

export const CLAIM_CHECK: DocReviewer = { id: "claims", source: "Forderungsabgleich", review };
