/**
 * Finances' action: a debt brought up to what a letter says — the open amount (and the original one, when it says that too) set from the
 * document that names it. Zeff puts it on the todo its claim check makes (claim-check.ts); it runs only on your click — the debts app
 * never changes by itself. Client-safe.
 */
import { action, EN, str } from "../actions/types";

declare module "@/lib/todos/shared" {
  interface TodoOpMap {
    /** The debt (its row in the debts database) set to what the document says: `open` (and `total`) in euro ("1234.56"), `was`: the app's amount before. */
    "debt-update": { debt: number; name: string; open: string; total: string; was: string; doc: string; asOf: string };
  }
}

const amount = (v: unknown): string => {
  const s = str(v).replace(/[€\s]|EUR/gi, "");
  if (!s) return "";
  const n = Number(/,\d{1,2}$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 && n < 1e9 ? n.toFixed(2) : "";
};
const euro = (a: string) => (a ? `${Number(a).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €` : "—");

export const FINANCES_ACTIONS = [
  action({
    type: "debt-update",
    // (Zeff's own: the debts database is the built-in Finances' and its port's alike — the action needs that database, not the built-in switched on)
    plugin: null,
    label: "Update the debt",
    verb: "Update",
    clean: (o) => {
      const debt = Number(o.debt);
      const open = amount(o.open);
      if (!Number.isInteger(debt) || debt <= 0 || !open) return null;
      return { type: "debt-update", debt, name: str(o.name).slice(0, 120), open, total: amount(o.total), was: amount(o.was), doc: /^doc:\d+$/.test(str(o.doc)) ? str(o.doc) : "", asOf: /^\d{4}-\d{2}-\d{2}$/.test(str(o.asOf)) ? str(o.asOf) : "" };
    },
    title: (op, t = EN) => t("{name}: {was} → {open}", { name: op.name, was: euro(op.was), open: euro(op.open) }),
    note: (op, t = EN) => ({
      heading: t("Update {name} in the debts app", { name: op.name }),
      detail: [`${euro(op.was)} → ${euro(op.open)}`, op.total ? t("originally {total}", { total: euro(op.total) }) : "", op.asOf ? t("as of {date}", { date: op.asOf }) : ""].filter(Boolean).join(" · "),
      body: t("Sets the open amount to what the letter says (it becomes a source of the case). Nothing changes until you click."),
    }),
  }),
];
