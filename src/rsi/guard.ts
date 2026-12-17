/**
 * The guard (docs/rsi.md, "Gaming the judge"): a repair could make a failure go away without repairing it — swallow the error, take the
 * failing step out, loosen a check. The guard reads what a change did (its undo entry, the change card's diffs: each part as it was and
 * as it is) and names what looks like that. A repair the guard names is never kept by itself: it waits for a person, with the reasons.
 * It reads only; it can be wrong both ways — it is one more judge, not the last one. Server only (`guardDiffs` is pure).
 */

export type GuardDiff = { kind: string; label: string; before: string; after: string };

const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length;

/** An empty catch, or one that only logs or returns: the error goes nowhere. */
const SWALLOW = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:(?:\/\/[^\n]*\n\s*)*|(?:console\.\w+\([^;]*\);?\s*)|(?:return\b[^;}]*;?\s*))\}/g;
/** Failing out loud: a throw, an assertion, a reject. */
const LOUD = /\bthrow\b|\bassert\w*\s*\(|\breject\s*\(|"?status"?\s*:\s*"failed"/g;
/** Failures let pass: options that go on after an error. */
const LET_PASS = /\b(?:continueOnError|ignoreErrors?|skipOnError|failSilently)\b\s*[:=]\s*true|"?onError"?\s*[:=]\s*"?(?:continue|ignore|skip)"?/gi;
/** A check's own words: a probe, a test, an expectation. */
const CHECKS = /"?(?:probes?|tests?|expect|check)"?\s*:/g;

/** What looks like a failure hidden instead of repaired, in words — none: nothing seen. */
export function guardDiffs(diffs: GuardDiff[]): string[] {
  const out: string[] = [];
  for (const d of diffs) {
    const where = `${d.kind} ${d.label}`.trim();
    if (count(d.after, SWALLOW) > count(d.before, SWALLOW)) out.push(`${where}: an error is caught and dropped`);
    if (count(d.after, LET_PASS) > count(d.before, LET_PASS)) out.push(`${where}: it goes on after an error now`);
    if (count(d.before, LOUD) > 0 && count(d.after, LOUD) < count(d.before, LOUD)) out.push(`${where}: it fails out loud less often (a throw or assertion taken out)`);
    if (count(d.after, CHECKS) < count(d.before, CHECKS)) out.push(`${where}: a check, probe or test taken out`);
    const lines = (s: string) => s.split("\n").filter((l) => l.trim()).length;
    const b = lines(d.before);
    const a = lines(d.after);
    if (b >= 8 && a < b * 0.5) out.push(`${where}: more than half of it taken out (${b} → ${a} lines)`);
  }
  return [...new Set(out)];
}

/** What the guard finds in a change (its undo entry) — none: nothing seen, or nothing to read. */
export async function guardChange(undoId: number | null | undefined): Promise<string[]> {
  if (!undoId) return [];
  try {
    const { undoChanges } = await import("@/plugins/workspace/undo-changes");
    const set = await undoChanges(undoId);
    if (!set) return [];
    return guardDiffs(set.changes.flatMap((c) => c.diffs.map((d) => ({ kind: c.kind, label: `“${c.title}”${d.label ? ` (${d.label})` : ""}`, before: d.before, after: d.after }))));
  } catch {
    return [];
  }
}
