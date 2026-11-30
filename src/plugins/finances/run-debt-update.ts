import type { TodoOp } from "@/lib/todos/shared";
import { t } from "@/lib/i18n/server";
import { getPage, setCell } from "@/plugins/workspace/store";
import type { ActionResult } from "../actions/run-types";
import { debtsDbId } from "./debts";
import { DEBT } from "./fields";

type Op = Extract<TodoOp, { type: "debt-update" }>;

/**
 * The debt set to what the letter says (your click on the todo's action): a debt of your own — its cells; a case's — the case's money
 * overridden (what its letters say: this one too, as its source) and the row at once (the pipeline brings the same on its next run). Server only.
 */
export async function runDebtUpdate(op: Op): Promise<ActionResult> {
  const row = getPage(op.debt);
  if (!row?.dbId || row.dbId !== debtsDbId()) throw new Error(t("That debt isn't in the debts app any more."));
  const open = Number(op.open);
  const total = op.total ? Number(op.total) : null;
  const ref = /^case:(\d+)$/.exec(String(row.props.srcref ?? ""));
  if (ref) {
    const caseId = Number(ref[1]);
    const { casesDb, addSource } = await import("@/plugins/cases/store");
    const d = casesDb();
    const had = (d.prepare("select overrides from cases where id = ?").get(caseId) as { overrides: string | null } | undefined)?.overrides;
    let o: Record<string, unknown> = {};
    try {
      o = had ? (JSON.parse(had) as Record<string, unknown>) : {};
    } catch {
      // none
    }
    d.prepare("update cases set overrides = ?, updated_at = ? where id = ?").run(JSON.stringify({ ...o, open, ...(total !== null ? { total } : {}) }), new Date().toISOString(), caseId);
    if (op.doc) {
      const { getDocument } = await import("@/plugins/documents/store");
      const doc = getDocument(Number(op.doc.slice(4)));
      addSource(caseId, { ref: op.doc, kind: "doc", at: op.asOf || new Date().toISOString().slice(0, 10), title: doc?.name ?? op.doc });
    }
  } else {
    const { setDebtMoney } = await import("./own");
    setDebtMoney(op.debt, { open, ...(total !== null ? { total } : {}) });
  }
  // (the row shows it now — a case's too)
  setCell(op.debt, DEBT.open, open);
  if (total !== null) setCell(op.debt, DEBT.total, total);
  const what = t("{name}: open amount set to {open} (was {was}).", { name: op.name, open: `${open.toLocaleString("de-DE", { minimumFractionDigits: 2 })} €`, was: op.was ? `${Number(op.was).toLocaleString("de-DE", { minimumFractionDigits: 2 })} €` : "—" });
  return { what, todoNote: what };
}
