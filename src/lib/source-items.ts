import type Database from "better-sqlite3";
import { getSqlite } from "@/db";
import type { SourceItemView } from "./source-items-shared";

/**
 * The source items store (server only): what a connector said a thing is — its title, link, author, time, a few lines and its state
 * there — by the ref a todo made for it carries, so the todo shows where it came from like a mail or a note does (todos/sources.ts).
 * Any connector writes it through its flow (todos.add-by-ref with the item's fields); a later sync says it anew. Only what the
 * connector gave is kept, cut to size; a link that is not http(s) is dropped.
 */

export type { SourceItemView } from "./source-items-shared";

const ready = new WeakSet<Database.Database>();

function db(): Database.Database {
  const d = getSqlite();
  if (ready.has(d)) return d;
  d.exec(
    "create table if not exists source_items (ref text primary key, site text not null default '', title text not null default '', url text, author text, at text, excerpt text not null default '', state text, updated_at text not null)",
  );
  ready.add(d);
  return d;
}

const str = (v: unknown, max: number): string => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim().slice(0, max);
const lines = (v: unknown, max: number): string => (v == null ? "" : String(v)).replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
const link = (v: unknown): string | null => {
  const s = str(v, 2000);
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
};
const when = (v: unknown): string | null => {
  const ms = Date.parse(str(v, 40));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

export type SourceItemInput = { ref: string; site?: unknown; title?: unknown; url?: unknown; author?: unknown; at?: unknown; excerpt?: unknown; state?: unknown };

/** Whether the input says anything of the thing beyond its ref (a todo without it needs no item). */
export const hasItemFields = (i: Record<string, unknown>): boolean => ["url", "author", "at", "excerpt", "state", "title"].some((k) => str(i[k], 1) !== "");

/** Keeps what a connector said of a thing (by its ref): each field it gives replaces what it said before, one it leaves out stays. */
export function saveSourceItem(i: SourceItemInput): SourceItemView | null {
  const ref = str(i.ref, 200);
  if (!ref) return null;
  const old = sourceItemsByRefs([ref]).get(ref);
  const given = (v: unknown) => v !== undefined;
  const row = {
    ref,
    site: given(i.site) ? str(i.site, 60) : (old?.site ?? ""),
    title: given(i.title) ? str(i.title, 300) : (old?.title ?? ""),
    url: given(i.url) ? link(i.url) : (old?.url ?? null),
    author: given(i.author) ? str(i.author, 200) || null : (old?.author ?? null),
    at: given(i.at) ? when(i.at) : (old?.at ?? null),
    excerpt: given(i.excerpt) ? lines(i.excerpt, 1200) : (old?.excerpt ?? ""),
    state: given(i.state) ? str(i.state, 40) || null : (old?.state ?? null),
    updated_at: new Date().toISOString(),
  };
  db()
    .prepare(
      "insert into source_items (ref, site, title, url, author, at, excerpt, state, updated_at) values (@ref, @site, @title, @url, @author, @at, @excerpt, @state, @updated_at) on conflict(ref) do update set site = excluded.site, title = excluded.title, url = excluded.url, author = excluded.author, at = excluded.at, excerpt = excluded.excerpt, state = excluded.state, updated_at = excluded.updated_at",
    )
    .run(row);
  return toView(row);
}

type Raw = { ref: string; site: string; title: string; url: string | null; author: string | null; at: string | null; excerpt: string; state: string | null; updated_at: string };
const toView = (r: Raw): SourceItemView => ({ ref: r.ref, site: r.site, title: r.title, url: r.url, author: r.author, at: r.at, excerpt: r.excerpt, state: r.state, updatedAt: r.updated_at });

/** The items kept for these refs (by ref) — the refs nothing was said of are left out. */
export function sourceItemsByRefs(refs: string[]): Map<string, SourceItemView> {
  const out = new Map<string, SourceItemView>();
  const list = [...new Set(refs.filter(Boolean))];
  for (let i = 0; i < list.length; i += 200) {
    const part = list.slice(i, i + 200);
    const rows = db()
      .prepare(`select * from source_items where ref in (${part.map(() => "?").join(",")})`)
      .all(...part) as Raw[];
    for (const r of rows) out.set(r.ref, toView(r));
  }
  return out;
}
