/**
 * Which acceptance criteria the last checker (QA) verified: from its report ("## Akzeptanzkriterien" — "1. ✅ …", or "AC1 ✅ …"
 * anywhere), and where its run's log says so. Pure.
 */
export type AcCheck = { ok: boolean; note: string };

const MARK = /(✅|❌)/;

/** The report's verdict per criterion, by its number (1 = the first). */
export function acChecks(report: string): Map<number, AcCheck> {
  const out = new Map<number, AcCheck>();
  let section = false;
  for (const raw of report.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) {
      section = /akzeptanzkriterien|acceptance criteria/i.test(line);
      continue;
    }
    const m = /^(?:[-*]\s*)?(?:\*\*)?AC\s?(\d+)(?:\*\*)?\s*[:.)-]?\s*(✅|❌)\s*(.*)$/i.exec(line) ?? (section ? /^(\d+)[.)]\s*(✅|❌)\s*(.*)$/.exec(line) : null);
    if (m) out.set(Number(m[1]), { ok: m[2] === "✅", note: m[3].replace(/[`*]/g, "").trim() });
  }
  return out;
}

/** The log line where criterion `n` was checked: the last one naming it with a mark; none: -1. */
export function acLogLine(lines: readonly string[], n: number): number {
  const re = new RegExp(`\\bAC\\s?${n}\\b`, "i");
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].split("\n").some((l) => re.test(l) && MARK.test(l))) return i;
  return -1;
}
