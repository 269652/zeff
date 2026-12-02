/**
 * Hints: a short note a flow leaves for you on a page of Zeff — shown there, where it matters, until you close it or it runs out
 * (docs/hints.md). A hint says something and may offer one link; it never does anything by itself. The page is named as
 * what Zeff notes about its use names it (lib/usage/shared.ts: "/todos", "/workspace/[id]" with the page's number as ref).
 *
 * A hint has a key (its flow's own: "habits.slow-view.12"): put again, it is the same hint with a new text — and one you
 * closed stays closed, so a flow that runs every week doesn't bring back what you waved away. At most three show on a page.
 * Kept per account in its database (page_hints). Server only.
 */
import { getSqlite } from "@/db";
import { cleanRoute } from "@/lib/usage/shared";

export type Hint = { id: number; key: string; page: string; ref: string; text: string; href: string | null; label: string | null; source: string; createdAt: string; expiresAt: string | null };

export const HINT_TEXT_MAX = 300;
export const HINTS_PER_PAGE = 3;
const DEFAULT_DAYS = 14;
const KEY = /^[a-z0-9][a-z0-9._:-]{0,119}$/i;

function db() {
  const d = getSqlite();
  d.exec(`create table if not exists page_hints (id integer primary key autoincrement, key text not null unique, page text not null, ref text not null default '', text text not null, href text, label text,
    source text not null default '', created_at text not null, expires_at text, dismissed_at text);
    create index if not exists page_hints_page on page_hints (page, ref)`);
  return d;
}

type Row = { id: number; key: string; page: string; ref: string; text: string; href: string | null; label: string | null; source: string; created_at: string; expires_at: string | null };
const toHint = (r: Row): Hint => ({ id: r.id, key: r.key, page: r.page, ref: r.ref, text: r.text, href: r.href, label: r.label, source: r.source, createdAt: r.created_at, expiresAt: r.expires_at });

/** A link a hint may offer: a page of Zeff ("/workspace/12", "/privacy/usage?x=1") — never another site. */
const ownHref = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return /^\/(?!\/)[^\s\\]{0,300}$/.test(s) ? s : null;
};

/**
 * A hint put on a page (or its text renewed). `shown`: false when you closed it before — it stays closed. `days`: how long it
 * shows (14 by default, 90 at most).
 */
export function putHint(h: { key: string; page: string; ref?: string | number; text: string; href?: string; label?: string; days?: number; source?: string }, now = new Date()): { id: number; shown: boolean } {
  const key = String(h.key ?? "").trim();
  if (!KEY.test(key)) throw new Error("A hint needs a key: letters, digits, . _ : - (at most 120).");
  const text = String(h.text ?? "").replace(/\s+/g, " ").trim().slice(0, HINT_TEXT_MAX);
  if (!text) throw new Error("A hint needs a text.");
  const page = cleanRoute(String(h.page ?? ""));
  if (page === "/" && String(h.page ?? "").trim() !== "/") throw new Error("A hint needs the page it is for (“/todos”, “/workspace/[id]” with ref).");
  const ref = /^\d{1,12}$/.test(String(h.ref ?? "")) ? String(h.ref) : "";
  const days = Math.max(1, Math.min(90, Math.floor(Number(h.days) || DEFAULT_DAYS)));
  const expires = new Date(now.getTime() + days * 864e5).toISOString();
  const href = ownHref(h.href);
  const label = href ? String(h.label ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || null : null;
  const d = db();
  pruneHints(now);
  d.prepare(
    `insert into page_hints (key, page, ref, text, href, label, source, created_at, expires_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (key) do update set page = excluded.page, ref = excluded.ref, text = excluded.text, href = excluded.href, label = excluded.label, source = excluded.source, expires_at = excluded.expires_at`,
  ).run(key, page, ref, text, href, label, String(h.source ?? "").slice(0, 120), now.toISOString(), expires);
  const r = d.prepare("select id, dismissed_at from page_hints where key = ?").get(key) as { id: number; dismissed_at: string | null };
  return { id: r.id, shown: !r.dismissed_at };
}

/** A hint taken back by its flow (what it pointed at is over). Whether there was one. */
export function clearHint(key: string): boolean {
  return db().prepare("delete from page_hints where key = ?").run(String(key ?? "").trim()).changes > 0;
}

/** The hints to show on a page: not closed, not run out, the newest first — three at most. Those of the page as a whole and of this one of it (ref). */
export function hintsFor(page: string, ref = "", now = new Date()): Hint[] {
  const rows = db()
    .prepare("select * from page_hints where page = ? and (ref = '' or ref = ?) and dismissed_at is null and (expires_at is null or expires_at > ?) order by id desc limit ?")
    .all(cleanRoute(page), /^\d{1,12}$/.test(ref) ? ref : "", now.toISOString(), HINTS_PER_PAGE) as Row[];
  return rows.map(toHint);
}

/** A hint closed by you: it doesn't show again, also when its flow puts it once more. */
export function dismissHint(id: number, now = new Date()): void {
  db().prepare("update page_hints set dismissed_at = ? where id = ? and dismissed_at is null").run(now.toISOString(), id);
}

/**
 * The hints long over removed — run out more than 90 days ago; how many. (Each put removes them.) A closed hint its flow keeps
 * putting never runs out, so it is kept, closed: only once nothing puts it any more is it forgotten.
 */
export function pruneHints(now = new Date()): number {
  const before = new Date(now.getTime() - 90 * 864e5).toISOString();
  return db().prepare("delete from page_hints where expires_at is not null and expires_at < ?").run(before).changes;
}
