import { getSqlite } from "@/db";
import { ValidationError } from "@/lib/errors";
import { t } from "@/lib/i18n/server";

/**
 * Speaking addresses for Workspace pages: /workspace/agents-board instead of /workspace/4856. A page (an app's database, a board, any
 * page) claims a slug — an app's package names it for its pages (PackageItem.slug), you set one in the page's menu — and its address is
 * that slug from then on; its number still opens it (and goes on to the slug). One slug per page, one page per slug. Per account
 * (each account's database). Server only.
 */

const ready = new WeakSet<object>();
function db() {
  const d = getSqlite();
  if (!ready.has(d)) {
    d.exec("create table if not exists ws_slugs (slug text primary key, page_id integer not null unique, at text not null)");
    ready.add(d);
  }
  return d;
}

/** Words as an address part: "Aufträge für Agenten" → "auftraege-fuer-agenten" (at most 60, never only digits — a number is a page's id). */
export function slugOf(words: string): string {
  const s = words
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return /^\d+$/.test(s) ? `p-${s}` : s;
}

/** The page a slug names (null: none). */
export function pageOfSlug(slug: string): number | null {
  const r = db().prepare("select page_id from ws_slugs where slug = ?").get(slug.toLowerCase()) as { page_id: number } | undefined;
  return r ? r.page_id : null;
}

/** A page's slug (null: it has none — its address is its number). */
export function slugOfPage(pageId: number): string | null {
  const r = db().prepare("select slug from ws_slugs where page_id = ?").get(pageId) as { slug: string } | undefined;
  return r ? r.slug : null;
}

/** The slugs of these pages (for links: a page with one is linked by it). */
export function slugsOf(pageIds: number[]): Record<number, string> {
  if (!pageIds.length) return {};
  const rows = db().prepare("select slug, page_id from ws_slugs where page_id in (select value from json_each(?))").all(JSON.stringify(pageIds)) as { slug: string; page_id: number }[];
  return Object.fromEntries(rows.map((r) => [r.page_id, r.slug]));
}

/** A page's address: /workspace/<slug>, else /workspace/<id>. */
export const pageHref = (pageId: number): string => `/workspace/${slugOfPage(pageId) ?? pageId}`;

/**
 * A page claims a slug (made from the words given). Taken by another page: `exact` — an error; else the next free one (-2, -3 …), what an
 * app's package claims when you already have a page of that name. An empty slug: the page has none again. Returns the slug it has now.
 */
export function claimSlug(pageId: number, words: string, opts: { exact?: boolean } = {}): string | null {
  const d = db();
  if (!words.trim()) {
    d.prepare("delete from ws_slugs where page_id = ?").run(pageId);
    return null;
  }
  const base = slugOf(words);
  if (!base) throw new ValidationError(t("“{words}” has nothing an address can be made of.", { words }));
  let slug = base;
  for (let n = 2; ; n++) {
    const owner = pageOfSlug(slug);
    if (owner === null || owner === pageId) break;
    if (opts.exact) throw new ValidationError(t("The address “{slug}” belongs to another page already.", { slug }));
    slug = `${base}-${n}`;
  }
  d.transaction(() => {
    d.prepare("delete from ws_slugs where page_id = ?").run(pageId);
    d.prepare("insert or replace into ws_slugs (slug, page_id, at) values (?, ?, ?)").run(slug, pageId, new Date().toISOString());
  })();
  return slug;
}

/** What an address names: a number (a page's id) or a slug — the page's id, null: nothing. */
export function resolvePageRef(ref: string): number | null {
  const s = decodeURIComponent(ref).trim();
  if (/^\d+$/.test(s)) return Number(s);
  return pageOfSlug(s);
}
