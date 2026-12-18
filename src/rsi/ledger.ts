import { getPref, setPref } from "@/lib/prefs";
import type { Problem, ProblemFix } from "@/lib/problems";

/**
 * The repair ledger (docs/rsi.md, "Benchmarks from real use"): every repair of a real problem — by Zeff on trial or started by a person —
 * noted as it ends, and its fate followed while its problem is kept (kept, rolled back, verified by a later success, come back). A
 * problem that is over is deleted after 30 days; its line here stays (the newest MAX), so a report can span months.
 *
 * Anonymous by construction: the kind of part, whose layer, a coarse class of the error, who started it, counts, booleans and times.
 * Never a part's name, a title, an error's text, what the AI said, or what a page holds. The key (problem id and repair time) stays in
 * this account; a report numbers the lines instead. Server only (`errorClass` and `lineOf` are pure).
 */

export const LEDGER_PREF = "rsi.repairLedger";
const MAX = 3000;

export type ErrorClass = "syntax" | "missing" | "type" | "validation" | "permission" | "timeout" | "network" | "quota" | "other";

export type LedgerLine = {
  key: string;
  /** The day the repair ended (YYYY-MM-DD). */
  day: string;
  kind: string;
  layer: string;
  errorClass: ErrorClass;
  by: "zeff" | "person";
  /** The part's check before the change showed the failure (red) — null: not checkable. */
  reproduced: boolean | null;
  /** The check after the change passed (green) — null: not checkable. */
  green: boolean | null;
  tries: number;
  /** Tries that changed something and were taken back (check still failing, or named by the guard). */
  takenBack: number;
  /** Tries that changed nothing. */
  unchanged: number;
  /** The guard named the change it ended with. */
  flagged: boolean;
  /** How it ended: changed (a change stands), handed (to the developer or as a proposal), none (nothing changed), failed (no try counted), error. */
  ended: "changed" | "handed" | "none" | "failed" | "error";
  /** From the problem's first occurrence to the change. */
  msToChange: number | null;
  /** Its fate, followed while the problem is kept. */
  kept: boolean;
  rolledBack: boolean;
  verified: boolean;
  msToVerified: number | null;
  /** The failure came back after the change. */
  recurred: boolean;
};

/** An error's coarse class — words of the error only, never kept. */
export function errorClass(error: string): ErrorClass {
  const e = error.toLowerCase();
  if (/quota|rate limit|too many requests|\b429\b/.test(e)) return "quota";
  if (/syntaxerror|unexpected token|unterminated|parse error|not json/.test(e)) return "syntax";
  if (/timed? ?out|took longer|timeout/.test(e)) return "timeout";
  if (/econn|enotfound|network|fetch failed|socket|\b50[234]\b/.test(e)) return "network";
  if (/permission|not allowed|forbidden|unauthori[sz]ed|\b40[13]\b|denied|grant/.test(e)) return "permission";
  if (/there is no|not found|unknown (element|action|tag|block|field|property)|no such|missing|doesn't exist|does not exist|\b404\b/.test(e)) return "missing";
  if (/typeerror|undefined|null|is not a function|cannot read/.test(e)) return "type";
  if (/invalid|expected|must be|schema|required|validation/.test(e)) return "validation";
  return "other";
}

export function ledger(): LedgerLine[] {
  return getPref<LedgerLine[]>(LEDGER_PREF, []);
}

const keyOf = (p: Pick<Problem, "id">, fix: Pick<ProblemFix, "at">) => `${p.id}:${fix.at}`;

/** The fate of a repair as its problem says it now (only while the problem still has this repair). */
function fateOf(p: Problem): Pick<LedgerLine, "kept" | "rolledBack" | "verified" | "msToVerified" | "recurred"> {
  const f = p.fix ?? ({} as ProblemFix);
  const verifiedAt = f.verifiedAt ? Date.parse(f.verifiedAt) : NaN;
  return {
    kept: !!f.kept,
    rolledBack: !!f.rolledBack,
    verified: !!f.verifiedAt && !f.rolledBack,
    msToVerified: Number.isFinite(verifiedAt) ? Math.max(0, verifiedAt - Date.parse(p.firstAt)) : null,
    recurred: typeof f.countAtChange === "number" && p.count > f.countAtChange,
  };
}

/** A repair's line, from its problem as the repair left it (`tries`: this repair's own). */
export function lineOf(p: Problem, tries: NonNullable<ProblemFix["attempts"]>, ended: LedgerLine["ended"]): LedgerLine {
  const f = p.fix ?? ({ at: new Date().toISOString() } as ProblemFix);
  const at = Date.parse(f.at);
  return {
    key: keyOf(p, f),
    day: f.at.slice(0, 10),
    kind: p.kind,
    layer: p.owner?.layer ?? "unknown",
    errorClass: errorClass(p.error ?? ""),
    by: f.auto ? "zeff" : "person",
    reproduced: f.check?.checked ? !!f.check.reproduced : null,
    green: f.check?.checked ? !!f.check.ok : null,
    tries: tries.length,
    takenBack: tries.filter((a) => !a.kept && !a.unchanged).length,
    unchanged: tries.filter((a) => a.unchanged).length,
    flagged: !!f.guard?.length,
    ended,
    msToChange: Number.isFinite(at) ? Math.max(0, at - Date.parse(p.firstAt)) : null,
    ...fateOf(p),
  };
}

/** A repair that ended, noted (the same repair again: its line replaced). */
export function noteRepair(p: Problem, tries: NonNullable<ProblemFix["attempts"]>, ended: LedgerLine["ended"]): void {
  if (!p.fix?.at) return;
  const line = lineOf(p, tries, ended);
  setPref(LEDGER_PREF, [line, ...ledger().filter((l) => l.key !== line.key)].slice(0, MAX));
}

/** The fates brought up to date from the problems still kept (kept, rolled back, verified, come back) — before they are deleted. */
export function followRepairs(problems: Problem[]): number {
  const lines = ledger();
  if (!lines.length) return 0;
  const byKey = new Map(problems.filter((p) => p.fix?.at).map((p) => [keyOf(p, p.fix!), p]));
  let changed = 0;
  const next = lines.map((l) => {
    const p = byKey.get(l.key);
    if (!p) return l;
    const fate = fateOf(p);
    if ((Object.keys(fate) as (keyof typeof fate)[]).every((k) => fate[k] === l[k])) return l;
    changed++;
    return { ...l, ...fate };
  });
  if (changed) setPref(LEDGER_PREF, next);
  return changed;
}
