/**
 * What Zeff notes about its own use (docs/usage.md): a page opened, a flow, a function, a button's action, a tool or an AI step
 * run — its name, when, how long, whether it failed. Names and counts only; never a text of yours, never what a page showed.
 * Kept in the account's own database on this PC (usage_events: one row per use, 90 days; usage_days: a day's totals, two
 * years) and sent nowhere. On unless you switch it off (Privacy → What Zeff notes about its use); a demo account's use is never
 * noted. What reads it: that page, and a flow you granted the two tables (permissions.sql) — nothing else.
 *
 * Noting never gets in the way of what is noted: it doesn't throw, and a use is one small insert. Server only.
 */
import { getSqlite } from "@/db";
import { signal } from "@/kernel/signals";
import { currentAccountId, isDemoAccount } from "@/db/accounts";
import { localDay } from "@/lib/dates";
import { getPref, setPref } from "@/lib/prefs";
import { cleanName, cleanRoute, isUseKind, KEEP_EVENT_DAYS, KEEP_TOTAL_DAYS, MAX_VIEW_MS, RECORDING_PREF, type Use, type UseEvent, type UseKind, type UseTotal } from "./shared";

export * from "./shared";

/** Whether uses are noted in this account: the switch is on (it is unless you turned it off) and it isn't a demo account. */
export function recordingOn(): boolean {
  try {
    return !isDemoAccount() && getPref<boolean>(RECORDING_PREF, true) !== false;
  } catch {
    return false; // (no database to note it in)
  }
}

/** The switch as you set it (a demo account's is on too — it just never notes). */
export const recordingWanted = (): boolean => getPref<boolean>(RECORDING_PREF, true) !== false;

export function setRecording(on: boolean): void {
  setPref(RECORDING_PREF, on);
}

const ms = (v: unknown, max = 24 * 3600_000): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : null);

const TOTAL = "insert into usage_days (day, kind, name, ref, via, n, fails, ms) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict (day, kind, name, ref, via) do update set n = n + excluded.n, fails = fails + excluded.fails, ms = ms + excluded.ms";

/** The day the old rows of an account were last removed in (per account; once a day is enough). */
const pruned = ((globalThis as { __zeffUsagePruned?: Map<string, string> }).__zeffUsagePruned ??= new Map<string, string>());

/**
 * One use noted — its id, or null when nothing is noted (the switch is off, a demo account, a name that is none). Never throws.
 * A page's name is its route (shared.ts routeName — the page's beacon makes it; cleaned here once more).
 */
export function recordUse(use: Use, at = new Date()): number | null {
  try {
    if (!isUseKind(use.kind) || !recordingOn()) return null;
    const name = use.kind === "page" || use.kind === "error" ? cleanRoute(String(use.name ?? "")) : cleanName(use.name);
    if (!name) return null;
    const ref = /^\d{1,12}$/.test(String(use.ref ?? "")) ? String(use.ref) : "";
    const via = cleanName(use.via).slice(0, 24);
    const took = ms(use.ms, use.kind === "page" ? MAX_VIEW_MS : undefined);
    const ok = use.ok !== false;
    const day = localDay(at);
    const d = getSqlite();
    const id = d.transaction(() => {
      const r = d.prepare("insert into usage_events (at, day, hour, kind, name, ref, via, ms, ok) values (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(at.toISOString(), day, at.getHours(), use.kind, name, ref, via, took, ok ? 1 : 0);
      d.prepare(TOTAL).run(day, use.kind, name, ref, via, 1, ok ? 0 : 1, took ?? 0);
      return Number(r.lastInsertRowid);
    })();
    // (said to the layer that makes something of it — src/rsi — names and numbers only)
    signal({ kind: `use.${use.kind}`, subject: `${use.kind}:${ref || name}`, ok, ...(took != null ? { ms: took } : {}) });
    const account = currentAccountId();
    if (pruned.get(account) !== day) {
      pruned.set(account, day);
      pruneUsage(at);
    }
    return id;
  } catch {
    return null;
  }
}

/**
 * How long a page was in view, said by the page while it is open and when you leave it (each time the whole time so far): the
 * use's time grows to it, the day's total by the difference. Only a page's, and never less than before. Never throws.
 */
export function pageSeen(id: number, seenMs: number): void {
  try {
    const d = getSqlite();
    const e = d.prepare("select day, kind, name, ref, via, ms from usage_events where id = ?").get(id) as { day: string; kind: UseKind; name: string; ref: string; via: string; ms: number | null } | undefined;
    const took = ms(seenMs, MAX_VIEW_MS);
    if (!e || e.kind !== "page" || took === null || took <= (e.ms ?? 0)) return;
    d.transaction(() => {
      d.prepare("update usage_events set ms = ? where id = ?").run(took, id);
      d.prepare("update usage_days set ms = ms + ? where day = ? and kind = ? and name = ? and ref = ? and via = ?").run(took - (e.ms ?? 0), e.day, e.kind, e.name, e.ref, e.via);
    })();
  } catch {
    // (noting it must never be what fails)
  }
}

/**
 * `fn` run and noted as one use: how long it took, and whether it failed — it threw (thrown on), or `failed` says so about what
 * it gave ({ ok: false }, a run's status "failed").
 */
export async function noted<T>(use: Omit<Use, "ms" | "ok">, fn: () => T | Promise<T>, failed: (r: T) => boolean = () => false): Promise<T> {
  const t0 = Date.now();
  try {
    const r = await fn();
    recordUse({ ...use, ms: Date.now() - t0, ok: !failed(r) });
    return r;
  } catch (e) {
    recordUse({ ...use, ms: Date.now() - t0, ok: false });
    throw e;
  }
}

/** The single uses older than 90 days and the day totals older than two years removed — how many of each. */
export function pruneUsage(now = new Date()): { events: number; days: number } {
  const d = getSqlite();
  const events = d.prepare("delete from usage_events where at < ?").run(new Date(now.getTime() - KEEP_EVENT_DAYS * 864e5).toISOString()).changes;
  const days = d.prepare("delete from usage_days where day < ?").run(localDay(new Date(now.getTime() - KEEP_TOTAL_DAYS * 864e5))).changes;
  return { events, days };
}

/** Everything noted in this account removed (Privacy → What Zeff notes about its use → Delete). */
export function clearUsage(): void {
  const d = getSqlite();
  d.transaction(() => {
    d.prepare("delete from usage_events").run();
    d.prepare("delete from usage_days").run();
  })();
}

// ---------------------------------------------------------------------------
// Reading (the privacy page; a plugin reads the two tables itself, through a flow granted them)
// ---------------------------------------------------------------------------

/** How much is kept: the single uses, the day totals, and the first day there is anything of. */
export function usageKept(): { events: number; days: number; since: string | null } {
  const d = getSqlite();
  const e = d.prepare("select count(*) n from usage_events").get() as { n: number };
  const t = d.prepare("select count(*) n, min(day) since from usage_days").get() as { n: number; since: string | null };
  return { events: e.n, days: t.n, since: t.since };
}

/** Each thing's totals over the last `days` days (today included), the most used first — one kind's, or all. */
export function usageTotals(opts: { days?: number; kind?: UseKind; limit?: number } = {}, now = new Date()): UseTotal[] {
  const from = localDay(new Date(now.getTime() - (Math.max(1, opts.days ?? 30) - 1) * 864e5));
  return getSqlite()
    .prepare(
      `select kind, name, ref, sum(n) n, sum(fails) fails, sum(ms) ms, count(distinct day) days, max(day) last from usage_days
       where day >= ? and (? = '' or kind = ?) group by kind, name, ref order by n desc, name limit ?`,
    )
    .all(from, opts.kind ?? "", opts.kind ?? "", Math.max(1, Math.min(2000, opts.limit ?? 500))) as UseTotal[];
}

/** The last uses noted, the newest first. */
export function recentUses(limit = 50): UseEvent[] {
  return (getSqlite().prepare("select id, at, day, hour, kind, name, ref, via, ms, ok from usage_events order by id desc limit ?").all(Math.max(1, Math.min(1000, limit))) as (Omit<UseEvent, "ok"> & { ok: number })[]).map((r) => ({ ...r, ok: !!r.ok }));
}

/** The uses noted over the last `days` days, the oldest first (the RSI layer's trail: src/rsi/trail.ts) — at most `limit`, the newest kept. */
export function usesSince(days = 14, limit = 5000, now = new Date()): UseEvent[] {
  const from = new Date(now.getTime() - Math.max(1, days) * 864e5).toISOString();
  const rows = getSqlite().prepare("select id, at, day, hour, kind, name, ref, via, ms, ok from usage_events where at >= ? order by id desc limit ?").all(from, Math.max(1, Math.min(20000, limit))) as (Omit<UseEvent, "ok"> & { ok: number })[];
  return rows.reverse().map((r) => ({ ...r, ok: !!r.ok }));
}
