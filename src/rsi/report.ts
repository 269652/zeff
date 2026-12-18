import type { Effect } from "./effects";
import type { LedgerLine } from "./ledger";

/**
 * A benchmark from real use (docs/rsi.md, "Benchmarks from real use"): the repairs of real problems in this account (ledger.ts) and what
 * the rules achieved (effects.ts), over a period — a JSON to download and publish. Anonymous: no part's name, no title, no error text,
 * nothing the AI said; your own rules and the plugins' rules only numbered (Zeff's default rules are public, so their text is given).
 * Times are days and durations; the lines are numbered anew. Server only (`reportOf` is pure).
 */

export const REPORT_SCHEMA = "zeff-repair-report/1";

export type RuleRef = { text: string; from: string };

const median = (xs: number[]): number | null => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
/** A share, or null when there is nothing to divide by (unknown, never 0). */
const share = (n: number, of: number): number | null => (of ? Math.round((n / of) * 1000) / 1000 : null);

function summaryOf(lines: Omit<LedgerLine, "key">[]) {
  const checked = lines.filter((l) => l.reproduced !== null);
  const changed = lines.filter((l) => l.ended === "changed");
  const decided = changed.filter((l) => l.kept || l.rolledBack || l.verified || l.recurred);
  return {
    repairs: lines.length,
    byZeff: lines.filter((l) => l.by === "zeff").length,
    byPerson: lines.filter((l) => l.by === "person").length,
    ended: Object.fromEntries((["changed", "handed", "none", "failed", "error"] as const).map((k) => [k, lines.filter((l) => l.ended === k).length])),
    checked: checked.length,
    reproduced: checked.filter((l) => l.reproduced).length,
    green: checked.filter((l) => l.reproduced && l.green).length,
    reproducedShare: share(checked.filter((l) => l.reproduced).length, checked.length),
    greenShare: share(checked.filter((l) => l.reproduced && l.green).length, checked.filter((l) => l.reproduced).length),
    tries: lines.reduce((s, l) => s + l.tries, 0),
    takenBack: lines.reduce((s, l) => s + l.takenBack, 0),
    unchangedTries: lines.reduce((s, l) => s + l.unchanged, 0),
    flagged: lines.filter((l) => l.flagged).length,
    kept: changed.filter((l) => l.kept).length,
    rolledBack: changed.filter((l) => l.rolledBack).length,
    verified: changed.filter((l) => l.verified).length,
    recurred: changed.filter((l) => l.recurred).length,
    /** Of the changes whose fate is known: verified by a later success and not come back. */
    heldShare: share(decided.filter((l) => l.verified && !l.recurred && !l.rolledBack).length, decided.length),
    recurredShare: share(changed.filter((l) => l.recurred).length, changed.length),
    medianMsToChange: median(lines.map((l) => l.msToChange ?? NaN)),
    medianMsToVerified: median(changed.map((l) => l.msToVerified ?? NaN)),
  };
}

/** The report from ledger lines and rule effects (`rules`: the rules in force, to name them without their text where it is private). */
export function reportOf(o: { lines: LedgerLine[]; effects: Effect[]; rules: RuleRef[]; days?: number; now?: number; version?: string }) {
  const now = o.now ?? Date.now();
  const from = o.days ? new Date(now - o.days * 864e5).toISOString().slice(0, 10) : null;
  const lines = o.lines
    .filter((l) => !from || l.day >= from)
    .sort((a, b) => a.day.localeCompare(b.day))
    .map((l, i) => {
      // (the local key — a problem's id and time — stays in this account)
      const rest: Partial<LedgerLine> = { ...l };
      delete rest.key;
      return { n: i + 1, ...(rest as Omit<LedgerLine, "key">) };
    });
  const days = lines.map((l) => l.day);
  // (a rule's name: Zeff's own with its text — public; yours and a plugin's only numbered; the automatic repair by its name)
  const own = new Map<string, string>();
  const name = (rule: string): string => {
    if (rule === "auto-fix") return "auto-fix";
    const r = o.rules.find((x) => x.text === rule);
    if (r?.from === "zeff") return `zeff: ${rule}`;
    const prefix = r?.from === "you" ? "own" : r ? "plugin" : "gone";
    if (!own.has(rule)) own.set(rule, `${prefix}-${[...own.values()].filter((v) => v.startsWith(prefix)).length + 1}`);
    return own.get(rule)!;
  };
  const by = <K extends keyof (typeof lines)[number]>(k: K) => Object.fromEntries([...new Set(lines.map((l) => String(l[k])))].sort().map((v) => [v, summaryOf(lines.filter((l) => String(l[k]) === v))]));
  return {
    schema: REPORT_SCHEMA,
    zeff: o.version ?? null,
    generated: new Date(now).toISOString().slice(0, 10),
    period: { from: from ?? days[0] ?? null, to: days.at(-1) ?? null, days: o.days ?? null },
    summary: summaryOf(lines),
    byKind: by("kind"),
    byErrorClass: by("errorClass"),
    byStarter: by("by"),
    rules: o.effects.map((e) => ({ rule: name(e.rule), tries: e.tries, helped: e.helped, persisting: e.persisting, unknown: e.unknown, weight: Math.round(e.weight * 1000) / 1000, weak: e.weak })),
    repairs: lines,
    notes: [
      "Real problems of one Zeff installation, anonymous: kinds, classes, counts and times only.",
      "A share is null when there is nothing to divide by. 'held': verified by a later success of the same part and not come back.",
      "Fates are followed while a problem is kept (30 days after it is over); later ones are unknown.",
    ],
  };
}

export type RepairReport = ReturnType<typeof reportOf>;

/** The report of this account now (the fates brought up to date first). */
export async function repairReport(days?: number): Promise<RepairReport> {
  const { listProblems } = await import("@/lib/problems");
  const { followRepairs, ledger } = await import("./ledger");
  const { ruleEffects } = await import("./effects");
  const { rulesInForce } = await import("./rules");
  try {
    followRepairs(listProblems({ all: true, limit: 2000 }));
  } catch {
    // (the problems can't be read: the lines as they are)
  }
  const [effects, rules] = await Promise.all([ruleEffects().catch(() => []), rulesInForce().then((r) => r.rules.map((x) => ({ text: x.text, from: x.from })))]);
  return reportOf({ lines: ledger(), effects, rules, days, version: await zeffVersion() });
}

/** Zeff's version, from the checkout it runs from — null when it can't be read. */
async function zeffVersion(): Promise<string | null> {
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    return (JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ path.join(process.cwd(), "package.json"), "utf8")) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}
