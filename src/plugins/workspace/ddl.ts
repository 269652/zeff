import type Database from "better-sqlite3";
import { registerTables } from "@/kernel/storage/db";

/**
 * The Workspace's own tables (pages, versions, links, the search index): made when a database is opened (src/db/index.ts), so
 * every reader finds them — also in a fresh account (the demo) before anything of the Workspace ran. Cheap to repeat.
 */
const DDL = `
    create table if not exists ws_pages (
      id integer primary key autoincrement, parent_id integer, db_id integer, kind text not null default 'page',
      title text not null default '', icon text not null default '', cover text not null default '',
      content text not null default '', body_text text not null default '', props text not null default '{}', schema text,
      position real not null default 0, favorite integer not null default 0, full_width integer not null default 0, small_text integer not null default 0,
      locked integer not null default 0, template integer not null default 0, archived_at text, rev integer not null default 1,
      created_at text not null, updated_at text not null, opened_at text
    );
    create index if not exists ws_pages_parent on ws_pages (parent_id);
    create index if not exists ws_pages_db on ws_pages (db_id);
    -- Only the databases: finding them scanned every page, through the long texts that stand before archived_at in a row.
    create index if not exists ws_pages_databases on ws_pages (archived_at) where kind = 'database';
    -- A database's rows (rawRows, rowCounts): found and counted in the index alone — counting every database's rows read 77 000
    -- rows' texts (45 ms on every database opened), now 2 ms.
    create index if not exists ws_pages_db_rows on ws_pages (db_id, template, archived_at);
    -- The favorites and the pages opened last (the sidebar, the Workspace's start — on every page): each scanned and sorted every
    -- page, 40 ms; with these, 0.05 ms. (recent() orders by exactly this expression: the index is only used for the same one.)
    create index if not exists ws_pages_favorites on ws_pages (favorite) where favorite = 1;
    create index if not exists ws_pages_recent on ws_pages (max(coalesce(opened_at, ''), updated_at)) where archived_at is null and template = 0;
    -- The entries closed (the sidebar's, on every page — app-nav.ts): found in the index, not every page read through its texts for "locked".
    create index if not exists ws_pages_closed on ws_pages (updated_at) where locked = 1 and archived_at is null and template = 0 and db_id is not null;
    create table if not exists ws_versions (id integer primary key autoincrement, page_id integer not null, title text not null default '', content text not null, at text not null);
    create index if not exists ws_versions_page on ws_versions (page_id, id);
    create table if not exists ws_view_versions (id integer primary key autoincrement, db_id integer not null, view_id text not null, template text not null, by text not null default '', at text not null);
    create index if not exists ws_view_versions_view on ws_view_versions (db_id, view_id, id);
    create table if not exists ws_links (page_id integer not null, kind text not null, ref text not null, label text not null default '', primary key (page_id, kind, ref));
    create index if not exists ws_links_ref on ws_links (kind, ref);
    create virtual table if not exists ws_fts using fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');
  `;

/** The connections that have them (a new connection — another account, a restored database — is asked once more). */
const ensured = new WeakSet<Database.Database>();

export function ensureWorkspaceTables(d: Database.Database): void {
  // Once per connection, not per call: the store asks before every read, and SQLite parses and checks the whole script each
  // time — a tenth of the server's time when measured, with every request waiting behind it.
  if (ensured.has(d)) return;
  d.exec(DDL);
  ensured.add(d);
}

// The kernel's database makes them sure in every account that opens (the old path @/db imports this module, so all its callers have them).
registerTables("workspace", ensureWorkspaceTables);
