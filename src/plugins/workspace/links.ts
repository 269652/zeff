import { getSqlite } from "@/db";
import { cellText, isComputed, type Property } from "./model";
import { KEY_PROP } from "./collections";
import type { Doc } from "./doc";
import { addRow, coerceCell, getDatabase, getPage, setCell, updatePage, updateSchema } from "./store";

/**
 * Rows sent between databases, linked. A database opens to receive rows (schema.receive: the column they land in); a row sent
 * from any other database — a board, a derived one, a locked synced one — arrives there as a copy that stays linked: what the
 * source changes (its title, the fields of the same name, its text while the copy's text is as it was sent) the copy follows,
 * the copy's own column and fields never. Unlinked, the copy is a plain row. One source, one copy per database.
 */

const ready = new WeakSet<object>();
function table() {
  const d = getSqlite();
  if (!ready.has(d)) {
    d.exec(
      "create table if not exists ws_row_links (target_row integer primary key, source_row integer not null, target_db integer not null, content_hash text, created_at text not null);" +
        "create index if not exists ws_row_links_source on ws_row_links (source_row);" +
        // (a database's copies — what an agents board received — asked for at every read of it)
        "create index if not exists ws_row_links_target_db on ws_row_links (target_db)",
    );
    ready.add(d);
  }
  return d;
}

/** Databases that receive rows (not archived), for the "send to …" choices. */
export function receivingDatabases(): { id: number; title: string; icon: string; column: string }[] {
  const rows = getSqlite().prepare("select id from ws_pages where kind = 'database' and archived_at is null").all() as { id: number }[];
  return rows.flatMap(({ id }) => {
    const d = getDatabase(id);
    const r = d?.schema.receive;
    if (!d || !r) return [];
    const column = d.schema.properties.find((p) => p.id === r.prop)?.options?.find((o) => o.id === r.value)?.name ?? "";
    return [{ id, title: d.page.title || "Untitled", icon: d.page.icon, column }];
  });
}

/** What a copy is linked to: its source row, its title, its database's name — none for a plain row. */
export function linkOf(targetRow: number): { source: number; sourceTitle: string; sourceDb: string } | null {
  const l = table().prepare("select source_row from ws_row_links where target_row = ?").get(targetRow) as { source_row: number } | undefined;
  const src = l ? getPage(l.source_row) : null;
  if (!l || !src || src.archivedAt) return null;
  return { source: src.id, sourceTitle: src.title, sourceDb: src.dbId ? (getPage(src.dbId)?.title ?? "") : "" };
}

/** Which of these rows are linked copies (one query): by row. */
export function linksIn(rowIds: number[]): Record<number, { source: number; sourceTitle: string; sourceDb: string }> {
  if (!rowIds.length) return {};
  const out: Record<number, { source: number; sourceTitle: string; sourceDb: string }> = {};
  const rows = table().prepare(`select target_row, source_row from ws_row_links where target_row in (${rowIds.map(() => "?").join(",")})`).all(...rowIds) as { target_row: number; source_row: number }[];
  for (const l of rows) {
    const src = getPage(l.source_row);
    if (src && !src.archivedAt) out[l.target_row] = { source: src.id, sourceTitle: src.title, sourceDb: src.dbId ? (getPage(src.dbId)?.title ?? "") : "" };
  }
  return out;
}

/** The copies of a row, as rows (sent once per database). */
export function copiesOf(sourceRow: number): { row: number; db: number }[] {
  return (table().prepare("select target_row, target_db from ws_row_links where source_row = ?").all(sourceRow) as { target_row: number; target_db: number }[])
    .filter((x) => !getPage(x.target_row)?.archivedAt)
    .map((x) => ({ row: x.target_row, db: x.target_db }));
}

const hashOf = (content: unknown): string => JSON.stringify(content);

/** A source's value as the target's property takes it: by name for a choice, as text for text-like, else the same kind as it is. */
function valueFor(sp: Property, tp: Property, v: unknown): unknown {
  if (v === undefined || v === null || v === "") return null;
  if (tp.type === "select" || tp.type === "status") {
    const name = cellText(sp, v).toLowerCase();
    return tp.options?.find((o) => o.name.toLowerCase() === name)?.id ?? null;
  }
  if (tp.type === "multi_select") {
    const names = cellText(sp, v).split(/,\s*/).map((x) => x.toLowerCase());
    const ids = names.map((n) => tp.options?.find((o) => o.name.toLowerCase() === n)?.id).filter(Boolean);
    return ids.length ? ids : null;
  }
  if (["text", "markdown", "url", "email", "phone", "ai"].includes(tp.type)) return cellText(sp, v);
  if (tp.type === "number") return typeof v === "number" ? v : Number(cellText(sp, v).replace(",", ".")) || null;
  if (tp.type === "checkbox") return v === true;
  if (tp.type === "date") return sp.type === "date" ? v : null;
  return null;
}

/** The fields a copy takes from its source: the properties of the same name — not its own column, nothing computed. */
function copyFields(sourceRow: number, targetRow: number): void {
  const s = getPage(sourceRow);
  const t = getPage(targetRow);
  const sd = s?.dbId ? getDatabase(s.dbId) : null;
  const td = t?.dbId ? getDatabase(t.dbId) : null;
  if (!s || !t || !sd || !td) return;
  // The ticket key travels with it (the Lage, todos and context of that ticket then show on the copy): the copy gets a Key property when it has none.
  const key = typeof s.props[KEY_PROP] === "string" ? String(s.props[KEY_PROP]).trim() : "";
  if (key) {
    if (!td.schema.properties.some((p) => p.id === KEY_PROP)) updateSchema(t.dbId!, { ...td.schema, properties: [...td.schema.properties, { id: KEY_PROP, name: "Key", type: "text" }] });
    if (t.props[KEY_PROP] !== key) setCell(targetRow, KEY_PROP, key);
  }
  // A job on an agent board: the ticket's own status travels too, as text beside the job's (its board column is the job's state).
  const srcStatus = sd.schema.properties.find((p) => p.type === "status");
  if (td.schema.jobs && srcStatus) {
    const text = cellText(srcStatus, s.props[srcStatus.id]);
    const cur = getDatabase(t.dbId!)!;
    if (!cur.schema.properties.some((p) => p.id === "ticket_status")) updateSchema(t.dbId!, { ...cur.schema, properties: [...cur.schema.properties, { id: "ticket_status", name: "Ticket-Status", type: "text" }] });
    if ((t.props.ticket_status ?? "") !== text) setCell(targetRow, "ticket_status", text || null);
  }
  for (const tp of getDatabase(t.dbId!)!.schema.properties) {
    if (tp.id === KEY_PROP) continue;
    if (isComputed(tp) || tp.id === td.schema.receive?.prop || tp.type === "status") continue;
    const sp = sd.schema.properties.find((x) => x.name.toLowerCase() === tp.name.toLowerCase());
    if (!sp) continue;
    const v = valueFor(sp, tp, s.props[sp.id]);
    const cur = t.props[tp.id];
    if (JSON.stringify(coerceCell(tp, v) ?? null) !== JSON.stringify(cur ?? null)) setCell(targetRow, tp.id, v);
  }
}

/**
 * Send a row to a receiving database: a linked copy in its landing column (its title, the fields of the same name, its text).
 * Sent once: sending again gives the same copy back.
 */
export function sendRow(sourceRow: number, targetDb: number): { row: number; existing: boolean } {
  const src = getPage(sourceRow);
  if (!src?.dbId) throw new Error("Only a row of a database can be sent.");
  const td = getDatabase(targetDb);
  const r = td?.schema.receive;
  if (!td || !r) throw new Error("This database doesn't receive rows — switch “Receive tickets” on in its menu.");
  if (targetDb === src.dbId) throw new Error("A row can't be sent to its own database.");
  const known = copiesOf(sourceRow).find((c) => c.db === targetDb);
  if (known) return { row: known.row, existing: true };
  const row = addRow(targetDb, { title: src.title, cells: { [r.prop]: r.value } });
  copyFields(sourceRow, row);
  if (src.content.content?.length) updatePage(row, { content: src.content });
  table().prepare("insert into ws_row_links (target_row, source_row, target_db, content_hash, created_at) values (?, ?, ?, ?, ?)").run(row, sourceRow, targetDb, hashOf(getPage(row)!.content), new Date().toISOString());
  return { row, existing: false };
}

/**
 * A row taken as the copy of another that exists already (a review job and its Jira ticket's row): linked as a sent copy is — its Key, its
 * ticket status and same-named fields follow the original, its detail view is the ticket's. False: it is linked already, or there is no row.
 */
export function linkRow(targetRow: number, sourceRow: number): boolean {
  const t = getPage(targetRow);
  if (!t?.dbId || !getPage(sourceRow) || targetRow === sourceRow || linkOf(targetRow)) return false;
  table().prepare("insert into ws_row_links (target_row, source_row, target_db, content_hash, created_at) values (?, ?, ?, ?, ?)").run(targetRow, sourceRow, t.dbId, hashOf(t.content), new Date().toISOString());
  copyFields(sourceRow, targetRow);
  return true;
}

/**
 * A ticket on no board of the Workspace (a sprint board's backlog, a project with no board here) received as a row of its own: its
 * key (the Key property, made when the database has none), its title and text — no link, as there is no row to follow. Once: a row
 * of that database with that key already is the one.
 */
export function receiveTicket(targetDb: number, key: string, ticket: { title: string; doc?: Doc }): { row: number; existing: boolean } {
  const td = getDatabase(targetDb);
  const r = td?.schema.receive;
  if (!td || !r) throw new Error("This database doesn't receive rows — switch “Receive tickets” on in its menu.");
  const k = key.trim().toUpperCase();
  const had = getSqlite()
    .prepare("select id from ws_pages where db_id = ? and archived_at is null and upper(json_extract(props, '$.ticketkey')) = ? order by id limit 1")
    .get(targetDb, k) as { id: number } | undefined;
  if (had) return { row: had.id, existing: true };
  if (!td.schema.properties.some((p) => p.id === KEY_PROP)) updateSchema(targetDb, { ...td.schema, properties: [...td.schema.properties, { id: KEY_PROP, name: "Key", type: "text" }] });
  const row = addRow(targetDb, { title: ticket.title || k, cells: { [r.prop]: r.value, [KEY_PROP]: k } });
  if (ticket.doc?.content?.length) updatePage(row, { content: ticket.doc });
  return { row, existing: false };
}

/** The link taken off: the copy is a plain row from now on. False: it wasn't linked. */
export function unlink(targetRow: number): boolean {
  return table().prepare("delete from ws_row_links where target_row = ?").run(targetRow).changes > 0;
}

const syncing = new Set<number>();

/**
 * A row changed: its copies follow — title, same-named fields, and the text while the copy's own text is as it was last synced.
 * Called by the store after a row's change; cheap when the row has no copies.
 */
export function syncLinkedFrom(sourceRow: number): void {
  if (syncing.has(sourceRow)) return;
  const d = table();
  const links = d.prepare("select target_row, content_hash from ws_row_links where source_row = ?").all(sourceRow) as { target_row: number; content_hash: string | null }[];
  if (!links.length) return;
  const src = getPage(sourceRow);
  if (!src) return;
  syncing.add(sourceRow);
  try {
    for (const l of links) {
      const t = getPage(l.target_row);
      if (!t || t.archivedAt) continue;
      // (a review job keeps its own title — "Review !12: …" — beside the ticket it is linked to)
      if (t.title !== src.title && !t.props.job_review) updatePage(t.id, { title: src.title });
      copyFields(sourceRow, t.id);
      // The text: only while the copy hasn't been written in since the last sync (then it isn't the copy's own).
      if (hashOf(t.content) === l.content_hash && hashOf(src.content) !== l.content_hash) {
        updatePage(t.id, { content: src.content });
        d.prepare("update ws_row_links set content_hash = ? where target_row = ?").run(hashOf(getPage(t.id)!.content), t.id);
      }
    }
  } finally {
    syncing.delete(sourceRow);
  }
}

/** What a copy's original says, for its detail view: its board, its key, its fields (also those the copy has no property for). */
export function linkedSource(targetRow: number): { sourceId: number; sourceTitle: string; sourceDb: string; sourceDbId: number; key: string; url: string; fields: { name: string; text: string }[] } | null {
  const l = linkOf(targetRow);
  const src = l ? getPage(l.source) : null;
  const sd = src?.dbId ? getDatabase(src.dbId) : null;
  if (!l || !src || !sd) return null;
  const fields = sd.schema.properties
    .filter((p) => !["srcref", "srcedited", "srcurl", KEY_PROP, "noteref"].includes(p.id))
    .map((p) => ({ name: p.name, text: cellText(p, src.props[p.id]) }))
    .filter((f) => f.text);
  const url = typeof src.props.srcurl === "string" ? src.props.srcurl : "";
  return { sourceId: src.id, sourceTitle: src.title, sourceDb: l.sourceDb, sourceDbId: src.dbId!, key: typeof src.props[KEY_PROP] === "string" ? String(src.props[KEY_PROP]).toUpperCase() : "", url, fields };
}

/** The copies in a database brought up to date with their originals (a copy made before the key or a field travelled). */
export function resyncInto(dbId: number): void {
  // All of them once per server and database (what travels may have grown with a new version), and again when the database changed
  // (a field added may now be filled); else only those whose original changed since — a change follows at once anyway (syncLinkedFrom),
  // this is the net under it. Every copy on every open made an agents board of 150 jobs wait a third of a second.
  const d = table();
  const stamp = (d.prepare("select updated_at from ws_pages where id = ?").get(dbId) as { updated_at: string } | undefined)?.updated_at ?? "";
  const per = swept.get(d) ?? new Map<number, { stamp: string; at: string }>();
  swept.set(d, per);
  const last = per.get(dbId);
  const at = new Date().toISOString();
  const rows = (
    last && last.stamp === stamp
      ? d.prepare("select l.source_row from ws_row_links l join ws_pages p on p.id = l.source_row where l.target_db = ? and p.updated_at >= ?").all(dbId, last.at)
      : d.prepare("select source_row from ws_row_links where target_db = ?").all(dbId)
  ) as { source_row: number }[];
  for (const r of rows) syncLinkedFrom(r.source_row);
  // (the database's own stamp after the sweep: a copy's new field made by it isn't a change of yours)
  per.set(dbId, { stamp: (d.prepare("select updated_at from ws_pages where id = ?").get(dbId) as { updated_at: string } | undefined)?.updated_at ?? "", at });
}
const swept = new WeakMap<object, Map<number, { stamp: string; at: string }>>();
