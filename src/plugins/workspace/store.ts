/**
 * The Workspace plugin's storage: pages in a tree, each with a document (see doc.ts); databases are
 * pages whose rows are pages too (so a row has a body of its own); links between pages and to people,
 * todos and tickets (backlinks); a history of earlier versions; a full-text index. Its own tables,
 * made when first needed. Server only.
 */
import { afterJobChange } from "./jobs";
import { syncLinkedFrom } from "./links";
import { cachedStatement, getSqlite } from "@/db";
import { dbMemo } from "@/kernel/storage/memo";
import { getPref, setPref } from "@/lib/prefs";
import { isInstalled } from "@/plugins/state";
import { isPluginId } from "@/plugins/catalog";
import { isSystemPage, systemPageIds } from "@/lib/prompts/system-pages";
import { inAgentScope, runAgentGuards } from "./agent-scope";
import { keepPartVersion } from "./part-versions";
import { emitChange } from "@/lib/events";
import { emitPageEvent, emitRowEvent, isViaSource } from "./events";
import { allSources } from "./source-point";
import { logChange } from "./activity";
import { withCause } from "@/lib/cause";
import { parseCustom } from "./field-types";
import { made, touch } from "./undo";
import { docRefs, docText, emptyDoc, sanitizeDoc, withEngineLists, withTaskIds, type Doc, type DocRef } from "./doc";
import { sourceTable } from "./source-table";
import { t } from "@/lib/i18n/server";
import { dayLogIds, followListRename, isDayList, startDayIfNew, writeDayLog } from "./day-log";
import { evalAuto, followRenames, withStamps } from "./auto-fill";
import { cellFormula, cellText, coerceCellValue, computeRows, defaultSchema, formulaKey, isComputed, isFormulaInput, shareOf, SYSTEM_PROPS, newProperty, normalizeSchema, pageKind, propById, takesCellFormula, TITLE, type DbSchema, type PageKind, type Labels, type Property, type Row } from "./model";
import { checkFormula } from "./formula";
import { afterLifecycleChange, lifecycleGate, transitionNote } from "./flows/lifecycle";
import { localDay, monthKey } from "@/lib/dates";
import { ensureWorkspaceTables } from "./ddl";

function db() {
  const d = getSqlite();
  ensureWorkspaceTables(d);
  return d;
}

const now = () => new Date().toISOString();
const changed = () => emitChange("workspace");
const clip = (s: unknown, n: number) => String(s ?? "").slice(0, n);

export type Page = {
  id: number;
  parentId: number | null;
  dbId: number | null;
  /** A form (kind "form") keeps what it asks in `props.form` (forms.ts); a row keeps its cells in `props`. */
  kind: PageKind;
  title: string;
  icon: string;
  cover: string;
  content: Doc;
  props: Record<string, unknown>;
  schema: DbSchema | null;
  position: number;
  favorite: boolean;
  fullWidth: boolean;
  smallText: boolean;
  locked: boolean;
  template: boolean;
  archivedAt: string | null;
  rev: number;
  createdAt: string;
  updatedAt: string;
};

type PRow = { id: number; parent_id: number | null; db_id: number | null; kind: string; title: string; icon: string; cover: string; content: string; props: string; schema: string | null; position: number; favorite: number; full_width: number; small_text: number; locked: number; template: number; archived_at: string | null; rev: number; created_at: string; updated_at: string };

const parse = <T>(s: string | null, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};

const toPage = (r: PRow): Page => ({
  id: r.id,
  parentId: r.parent_id,
  dbId: r.db_id,
  kind: pageKind(r.kind),
  title: r.title,
  icon: r.icon,
  cover: r.cover,
  content: r.content ? sanitizeDoc(parse(r.content, null)) : emptyDoc(),
  props: parse<Record<string, unknown>>(r.props, {}),
  schema: r.kind === "database" ? normalizeSchema(parse(r.schema, null)) : null,
  position: r.position,
  favorite: !!r.favorite,
  fullWidth: !!r.full_width,
  smallText: !!r.small_text,
  locked: !!r.locked,
  template: !!r.template,
  archivedAt: r.archived_at,
  rev: r.rev,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function getPage(id: number): Page | null {
  db();
  const r = cachedStatement("select * from ws_pages where id = ?").get(id) as PRow | undefined;
  return r ? toPage(r) : null;
}

/** A page without its content (its text not read). */
export type PageHead = Omit<Page, "content">;

/**
 * These pages without their content, in one read: what a list of rows needs of each (its database, its cells, its title) — getPage
 * for each read and parsed every row's whole page, 150 times for a board of 150 jobs.
 */
export function pageHeads(ids: number[]): Map<number, PageHead> {
  db();
  const out = new Map<number, PageHead>();
  const want = [...new Set(ids.filter((x) => Number.isInteger(x)))];
  for (let i = 0; i < want.length; i += 500) {
    const part = want.slice(i, i + 500);
    const rows = db()
      .prepare(`select ${PAGE_HEAD_COLUMNS} from ws_pages where id in (${part.map(() => "?").join(",")})`)
      .all(...part) as Omit<PRow, "content">[];
    for (const r of rows) {
      const head: Partial<Page> = toPage({ ...r, content: null } as PRow);
      delete head.content;
      out.set(r.id, head as PageHead);
    }
  }
  return out;
}
const PAGE_HEAD_COLUMNS = "id, parent_id, db_id, kind, title, icon, cover, props, schema, position, favorite, full_width, small_text, locked, template, archived_at, rev, created_at, updated_at";

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

export type TreeItem = { id: number; parentId: number | null; kind: PageKind; title: string; icon: string; favorite: boolean; position: number; /** A system page: stays (not to the trash, not moved away). */ system?: boolean; /** Marked a template (your own; what is below it belongs to it). */ template?: boolean; /** A day list (day-log.ts): ticked through every day. */ dayList?: boolean; /** A day list's log: shown in its list's "History" tab, not in the tree (its list's id). */ dayLogOf?: number; /** The People database (a view of the people app): its badges fold behind a dot. */ people?: boolean };

/** The pages that are the flows of an installed package (the actions behind an app's buttons) — not the flows you made yourself. */
function packageFlowPages(): Set<number> {
  const out = new Set<number>();
  try {
    const flows = new Set((db().prepare("select page_id from ws_flows").all() as { page_id: number }[]).map((r) => r.page_id));
    if (!flows.size) return out;
    const installed = getPref<Record<string, { map?: Record<string, number> }>>("workspace.packages.life", {});
    for (const p of Object.values(installed ?? {})) for (const id of Object.values(p?.map ?? {})) if (typeof id === "number" && flows.has(id)) out.add(id);
  } catch {
    // (no flows yet: nothing is hidden)
  }
  return out;
}

/** The pages of the tree (not the rows of databases, not the trash), split: the page tree, and your templates (a page marked one and what is below it — its top at the top). */
/**
 * The tree, kept until the database changes (kernel/storage/memo.ts): asked many times in every request (the sidebar, each database
 * opened, the collections, the flows …) — 5 ms each time it is worked out.
 */
const splitTree = (): { pages: TreeItem[]; templates: TreeItem[] } => dbMemo("workspace.tree", readTree);

function readTree(): { pages: TreeItem[]; templates: TreeItem[] } {
  const system = new Set(systemPageIds());
  // (A day list: switched on, or a checkbox recording the time and not switched off — model.ts's isDayList without reading each schema.)
  const rows = db().prepare("select id, parent_id, kind, title, icon, favorite, position, template, (kind = 'database' and (instr(schema, '\"dayList\":true') > 0 or (instr(schema, '\"dayList\":false') = 0 and instr(schema, '\"stampTime\":true') > 0))) day, (kind = 'database' and instr(schema, '\"app\":\"people\"') > 0) people from ws_pages where db_id is null and archived_at is null order by position, id").all() as { id: number; parent_id: number | null; kind: string; title: string; icon: string; favorite: number; position: number; template: number; day: number; people: number }[];
  const logs = dayLogIds();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const known = new Map<number, boolean>();
  const isTpl = (id: number, hops = 0): boolean => {
    if (known.has(id)) return known.get(id)!;
    const r = byId.get(id);
    const v = !!r && (!!r.template || (r.parent_id !== null && hops < 50 && isTpl(r.parent_id, hops + 1)));
    known.set(id, v);
    return v;
  };
  const out = { pages: [] as TreeItem[], templates: [] as TreeItem[] };
  const behind = packageFlowPages();
  for (const r of rows) {
    // (The flows behind an installed app's buttons are not pages to browse: Studio and their address still open them.)
    if (behind.has(r.id)) continue;
    const tpl = isTpl(r.id);
    const item: TreeItem = { id: r.id, parentId: r.parent_id, kind: pageKind(r.kind), title: r.title, icon: r.icon, favorite: !!r.favorite, position: r.position, ...(system.has(r.id) ? { system: true } : {}), ...(r.template ? { template: true } : {}), ...(r.day ? { dayList: true } : {}), ...(r.people ? { people: true } : {}), ...(logs.has(r.id) && byId.get(logs.get(r.id)!)?.day ? { dayLogOf: logs.get(r.id)! } : {}) };
    if (tpl && r.parent_id !== null && !isTpl(r.parent_id)) item.parentId = null;
    out[tpl ? "templates" : "pages"].push(item);
  }
  return out;
}

/** Every page of the tree (not the rows of databases, not the trash, not your templates), in sibling order. */
export const tree = (): TreeItem[] => [...splitTree().pages];
/** Your templates' pages: each marked a template, with what is below it, in sibling order. */
export const templateTree = (): TreeItem[] => [...splitTree().templates];

/** Whether a page is one of your templates or inside one (a row: its database is). */
export function inTemplates(id: number): boolean {
  for (let cur: number | null = id, hops = 0; cur && hops < 50; hops++) {
    const r = db().prepare("select parent_id, db_id, template from ws_pages where id = ?").get(cur) as { parent_id: number | null; db_id: number | null; template: number } | undefined;
    if (!r) return false;
    if (r.template && r.db_id === null) return true;
    cur = r.db_id ?? r.parent_id;
  }
  return false;
}

/** The pages above a page, the root first (a row: its database and the ones above that). */
export function breadcrumbs(id: number): { id: number; title: string; icon: string; kind: string }[] {
  const out: { id: number; title: string; icon: string; kind: string }[] = [];
  const seen = new Set<number>();
  let at = db().prepare("select id, parent_id, db_id, title, icon, kind from ws_pages where id = ?").get(id) as { id: number; parent_id: number | null; db_id: number | null; title: string; icon: string; kind: string } | undefined;
  at = at && (at.db_id ?? at.parent_id) ? (db().prepare("select id, parent_id, db_id, title, icon, kind from ws_pages where id = ?").get((at.db_id ?? at.parent_id)!) as typeof at | undefined) : undefined;
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    out.unshift({ id: at.id, title: at.title, icon: at.icon, kind: at.kind });
    at = at.parent_id ? (db().prepare("select id, parent_id, db_id, title, icon, kind from ws_pages where id = ?").get(at.parent_id) as typeof at | undefined) : undefined;
  }
  return out;
}

const maxPosition = (parentId: number | null): number => ((db().prepare("select max(position) m from ws_pages where db_id is null and template = 0 and parent_id is ?").get(parentId) as { m: number | null }).m ?? 0) + 1;

export type NewPage = { parentId?: number | null; title?: string; icon?: string; kind?: PageKind; dbId?: number | null; content?: unknown; props?: Record<string, unknown>; schema?: DbSchema; template?: boolean };

/** Whether a value is already another row's in a field that may not repeat (`TITLE`: the title). Empty values never clash. */
function clashes(dbId: number, propId: string, text: string, exceptRow?: number): boolean {
  const key = text.trim().toLowerCase();
  if (!key) return false;
  const d = getDatabase(dbId);
  const p = propId === TITLE ? undefined : d?.schema.properties.find((q) => q.id === propId);
  return rawRows(dbId).some((r) => r.id !== exceptRow && (propId === TITLE ? r.title : p ? cellText(p, r.cells[p.id]) : "").trim().toLowerCase() === key);
}

/**
 * What the database's protection (schema.protect) lets through - for you and for the AI; a source writing its own records is let through.
 * `fields`: the values a row would have (a new row, or the one cell being set) in the fields that may not repeat.
 */
function protectCheck(dbId: number, act: "add" | "set" | "remove", fields: Record<string, string> = {}, rowId?: number): void {
  const rule = getDatabase(dbId)?.schema.protect;
  if (!rule || isViaSource()) return;
  if (rule.lock) throw new Error("This database is locked — its rows can't be added, changed or removed.");
  if (inAgentScope() && rule.ai && (rule.ai === "read" || act !== "add")) throw new Error(rule.ai === "read" ? "The AI may not change this database (set by you)." : "The AI may only add rows to this database, not change or remove them (set by you).");
  for (const id of rule.unique ?? []) {
    if (id in fields && clashes(dbId, id, fields[id], rowId)) throw new Error(`"${id === TITLE ? "title" : (getDatabase(dbId)?.schema.properties.find((p) => p.id === id)?.name ?? id)}" must be unique — "${fields[id]}" is already taken.`);
  }
}

/** Every page, database, form and row out of the trash (templates too) — the phone's offline copy (src/lib/replica). */
export function livePages(): Page[] {
  return (db().prepare("select * from ws_pages where archived_at is null").all() as PRow[]).map(toPage);
}

/** A page made. A row (`dbId`) takes the database's place in the tree; a database gets a default schema. */
export function createPage(v: NewPage = {}): number {
  noAgentOnSystem(v.parentId ?? v.dbId);
  if (v.dbId && getDatabase(v.dbId)?.schema.protect) {
    const schema = getDatabase(v.dbId)!.schema;
    const props = v.props ?? {};
    protectCheck(v.dbId, "add", Object.fromEntries((schema.protect?.unique ?? []).map((id) => [id, id === TITLE ? (v.title ?? "") : cellText(schema.properties.find((p) => p.id === id)!, props[id])])));
  }
  const d = db();
  const kind = pageKind(v.kind);
  if (v.dbId) {
    const parent = getPage(v.dbId);
    if (!parent || parent.kind !== "database") throw new Error("No such database.");
  }
  if (v.parentId && !getPage(v.parentId)) throw new Error("No such page.");
  const doc = v.content === undefined ? emptyDoc() : withTaskIds(sanitizeDoc(v.content));
  const at = now();
  const r = d
    .prepare("insert into ws_pages (parent_id, db_id, kind, title, icon, content, body_text, props, schema, position, template, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(
      v.dbId ? null : (v.parentId ?? null),
      v.dbId ?? null,
      kind,
      clip(v.title, 300),
      clip(v.icon, 16),
      JSON.stringify(doc),
      docText(doc),
      JSON.stringify(v.props ?? {}),
      kind === "database" ? JSON.stringify(v.schema ? withStamps(normalizeSchema(v.schema), t("at")) : defaultSchema()) : null,
      v.dbId ? Date.now() / 1000 : maxPosition(v.parentId ?? null),
      v.template ? 1 : 0,
      at,
      at,
    );
  const id = Number(r.lastInsertRowid);
  made(id);
  index(id);
  relink(id, doc);
  logChange(id, "created");
  changed();
  // (Flows that keep a copy elsewhere — a row's own event comes from where its cells are set.)
  if (!v.template) emitPageEvent("page.added", id);
  return id;
}

/**
 * What a row's cells say, as words for the search: its texts, links, numbers, dates and the names of its choices (a publisher, a
 * sender, tags, a status) - not the ones that are ids (people, relations, todos) and not what Zeff keeps for itself.
 */
function cellWords(dbId: number | null, propsJson: string): string {
  if (!dbId) return "";
  const schema = getDatabase(dbId)?.schema;
  if (!schema) return "";
  const props = parse<Record<string, unknown>>(propsJson, {});
  const skip = new Set(["person", "relation", "todo", "checkbox", "rollup", "formula", "created_time", "updated_time", "ai"]);
  return schema.properties
    .filter((q) => !SYSTEM_PROPS.has(q.id) && !skip.has(q.type) && props[q.id] !== undefined)
    .map((q) => cellText(q, props[q.id]))
    .filter(Boolean)
    .join("\n");
}

function index(id: number) {
  const d = db();
  const p = d.prepare("select title, body_text, archived_at, db_id, props from ws_pages where id = ?").get(id) as { title: string; body_text: string; archived_at: string | null; db_id: number | null; props: string } | undefined;
  d.prepare("delete from ws_fts where rowid = ?").run(id);
  if (p && !p.archived_at) d.prepare("insert into ws_fts (rowid, title, body) values (?, ?, ?)").run(id, p.title, [p.body_text, cellWords(p.db_id, p.props)].filter(Boolean).join("\n"));
}

/**
 * Every page read into the search again, once: the cells of the rows (a publisher, a sender, tags) are in it now, not only titles
 * and texts. A row that is changed later keeps its entry up to date by itself.
 */
export function reindexOnce(): void {
  const flag = "workspace.ftsCells";
  if (getPref<boolean>(flag, false)) return;
  const ids = (db().prepare("select id from ws_pages where archived_at is null").all() as { id: number }[]).map((r) => r.id);
  db().transaction(() => ids.forEach(index))();
  setPref(flag, true);
}

function relink(id: number, doc: Doc) {
  const d = db();
  d.prepare("delete from ws_links where page_id = ?").run(id);
  const ins = d.prepare("insert or ignore into ws_links (page_id, kind, ref, label) values (?, ?, ?, ?)");
  for (const r of docRefs(doc)) ins.run(id, r.kind, r.ref, r.label.slice(0, 200));
}

export type PagePatch = { title?: string; icon?: string; cover?: string; content?: unknown; favorite?: boolean; fullWidth?: boolean; smallText?: boolean; locked?: boolean; template?: boolean };
export type SaveResult = { ok: true; rev: number; updatedAt: string } | { ok: false; conflict: true; rev: number };

/** How long a version stays the newest before another one is kept (minutes). */
const VERSION_EVERY_MS = 10 * 60000;
const VERSIONS_KEPT = 60;

/**
 * A page changed. `rev` is the revision the editor started from: when the page has moved on since (another
 * tab, an agent) and the content would be overwritten, nothing is saved and the conflict is reported.
 */
/** A database whose rows' checklists are Zeff todos: the Agenda's notes. */
function listsAreTodos(dbId: number): boolean {
  const r = getSqlite().prepare("select schema from ws_pages where id = ?").get(dbId) as { schema: string | null } | undefined;
  return !!r?.schema && parse<{ dataType?: string }>(r.schema, {}).dataType === "agenda";
}

export function updatePage(id: number, patch: PagePatch, rev?: number): SaveResult {
  noAgentOnSystem(id);
  const d = db();
  const cur = d.prepare("select * from ws_pages where id = ?").get(id) as PRow | undefined;
  if (!cur) throw new Error("No such page.");
  touch(id);
  if (patch.content !== undefined && rev !== undefined && rev !== cur.rev) return { ok: false, conflict: true, rev: cur.rev };
  const sets: string[] = [];
  const args: unknown[] = [];
  const set = (col: string, v: unknown) => (sets.push(`${col} = ?`), args.push(v));
  let doc: Doc | null = null;
  if (patch.title !== undefined) {
    if (cur.db_id && clip(patch.title, 300) !== cur.title) protectCheck(cur.db_id, "set", { [TITLE]: clip(patch.title, 300) }, id);
    set("title", clip(patch.title, 300));
    logChange(id, "title", cur.title, clip(patch.title, 300));
  }
  if (patch.icon !== undefined) set("icon", clip(patch.icon, 16));
  if (patch.cover !== undefined) set("cover", /^(gradient:[a-z0-9-]+|\/api\/workspace\/files\/[\w.-]+|https?:\/\/\S+)?$/i.test(patch.cover) ? patch.cover : "");
  if (patch.favorite !== undefined) set("favorite", patch.favorite ? 1 : 0);
  if (patch.fullWidth !== undefined) set("full_width", patch.fullWidth ? 1 : 0);
  if (patch.smallText !== undefined) set("small_text", patch.smallText ? 1 : 0);
  if (patch.locked !== undefined) set("locked", patch.locked ? 1 : 0);
  if (patch.template !== undefined) set("template", patch.template ? 1 : 0);
  let newRev = cur.rev;
  if (patch.content !== undefined) {
    doc = withTaskIds(sanitizeDoc(patch.content), parse<Doc | null>(cur.content, null));
    // A note of the Agenda: its checklists are Zeff todos (one switched off stays off).
    if (cur.db_id && listsAreTodos(cur.db_id)) doc = withEngineLists(doc);
    const json = JSON.stringify(doc);
    if (json !== cur.content) {
      // The state before this change is kept as a version — at most one every ten minutes.
      const last = d.prepare("select at from ws_versions where page_id = ? order by id desc limit 1").get(id) as { at: string } | undefined;
      if (cur.content && (!last || Date.now() - Date.parse(last.at) > VERSION_EVERY_MS)) {
        d.prepare("insert into ws_versions (page_id, title, content, at) values (?, ?, ?, ?)").run(id, cur.title, cur.content, now());
        d.prepare("delete from ws_versions where page_id = ? and id not in (select id from ws_versions where page_id = ? order by id desc limit ?)").run(id, id, VERSIONS_KEPT);
      }
      set("content", json);
      set("body_text", docText(doc));
      logChange(id, "text");
      newRev = cur.rev + 1;
      set("rev", newRev);
    } else doc = null;
  }
  if (!sets.length) return { ok: true, rev: cur.rev, updatedAt: cur.updated_at };
  const at = now();
  // Only a change of what the page says moves "edited" (a favorite star isn't an edit).
  const editing = patch.title !== undefined || patch.content !== undefined || patch.icon !== undefined || patch.cover !== undefined;
  if (editing) set("updated_at", at);
  d.prepare(`update ws_pages set ${sets.join(", ")} where id = ?`).run(...args, id);
  if (patch.title !== undefined || doc) index(id);
  if (doc) relink(id, doc);
  changed();
  if (cur.db_id && patch.title !== undefined) afterTodoRowChange(id);
  if (cur.kind === "database" && patch.title !== undefined) followListRename(id, cur.title, clip(patch.title, 300)); // (a daily list's log is named after it — day-log.ts)
  if (cur.db_id && (patch.title !== undefined || doc)) syncLinkedFrom(id); // (its copies in other databases follow — links.ts)
  // A page with to-do lists that feed the Todo engine (or did): the engine follows (task-lists.ts).
  if (doc && (cur.content.includes('"engine":true') || JSON.stringify(doc).includes('"engine":true'))) void import("./task-lists").then((m) => m.syncPageLists(id)).catch(() => undefined);
  if (editing && !cur.template) emitPageEvent("page.changed", id, patch.content !== undefined ? "content" : patch.title !== undefined ? "title" : patch.icon !== undefined ? "icon" : "cover");
  return { ok: true, rev: newRev, updatedAt: editing ? at : cur.updated_at };
}

/** What a page that is no row keeps beside its text (a form: what it asks, under `form`) — replaced whole. Not for rows: their cells are set one by one (setCell). */
export function setPageProps(id: number, props: Record<string, unknown>): void {
  noAgentOnSystem(id);
  const cur = getPage(id);
  if (!cur) throw new Error("No such page.");
  if (cur.dbId) throw new Error("A row's cells are set one by one.");
  touch(id);
  db().prepare("update ws_pages set props = ?, updated_at = ? where id = ?").run(JSON.stringify(props), now(), id);
  changed();
}

export const touchOpened = (id: number) => void db().prepare("update ws_pages set opened_at = ? where id = ?").run(now(), id);

// ---------------------------------------------------------------------------
// Moving, trash, copies
// ---------------------------------------------------------------------------

/** Everything below a page: its sub-pages and, for a database, its rows (and theirs). */
export function subtree(id: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>([id]);
  const q = [id];
  const stmt = db().prepare("select id from ws_pages where parent_id = ? or db_id = ?");
  while (q.length) {
    const at = q.shift()!;
    for (const r of stmt.all(at, at) as { id: number }[]) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        out.push(r.id);
        q.push(r.id);
      }
    }
  }
  return out;
}

/** A page moved under another (null: the top), before a sibling (or last). Not into itself or what is below it; rows stay in their database. */
export function movePage(id: number, parentId: number | null, beforeId?: number | null): void {
  keepSystem(id, parentId);
  const d = db();
  const p = getPage(id);
  if (!p || p.dbId) throw new Error("No such page.");
  if (parentId !== null) {
    const target = getPage(parentId);
    if (!target || target.archivedAt) throw new Error("No such page.");
    if (parentId === id || subtree(id).includes(parentId)) throw new Error("A page can't go inside itself.");
  }
  const siblings = (d.prepare("select id, position from ws_pages where db_id is null and template = 0 and archived_at is null and parent_id is ? and id != ? order by position, id").all(parentId, id) as { id: number; position: number }[]);
  let position: number;
  const at = beforeId ? siblings.findIndex((s) => s.id === beforeId) : -1;
  if (at >= 0) {
    const prev = at > 0 ? siblings[at - 1].position : siblings[at].position - 2;
    position = (prev + siblings[at].position) / 2;
  } else position = (siblings.length ? siblings[siblings.length - 1].position : 0) + 1;
  touch(id);
  d.prepare("update ws_pages set parent_id = ?, position = ?, updated_at = ? where id = ?").run(parentId, position, now(), id);
  changed();
  if (p.parentId !== parentId) emitPageEvent("page.changed", id, "parent");
}

/** To the trash: the page, what is below it, and its rows. */
/** A system page, or a page under one (My prompts' pages, the detail views). */
export function isProtectedPage(id: number | null | undefined): boolean {
  for (let cur = id ?? null, hops = 0; cur && hops < 30; hops++) {
    if (isSystemPage(cur)) return true;
    cur = (db().prepare("select parent_id from ws_pages where id = ?").get(cur) as { parent_id: number | null } | undefined)?.parent_id ?? null;
  }
  return false;
}

/** The AI's tools may read system pages, not change them (or make pages under them). */
function noAgentOnSystem(id: number | null | undefined): void {
  if (!inAgentScope()) return;
  if (isProtectedPage(id)) throw new Error("System pages (the prompts, the detail views, the instructions) can only be changed by you, not by the AI — propose a prompt's new text with workspace_propose_change: it waits for the person's OK.");
  runAgentGuards(id ?? null); // (an agent routine's permissions)
}

/** A system page (System, its prompts) stays: not archived, deleted or moved to another parent. */
function keepSystem(id: number, parentId?: number | null): void {
  noAgentOnSystem(id);
  if (!isSystemPage(id)) return;
  if (parentId !== undefined && getPage(id)?.parentId === parentId) return; // reordered among its siblings: fine
  throw new Error("A system page stays where it is (System → Prompts): change its text, or reset it.");
}

export function archivePage(id: number): void {
  keepSystem(id);
  keepOwned([id, ...subtree(id)]);
  const target = getPage(id);
  if (target?.dbId) protectCheck(target.dbId, "remove");
  logChange(id, "trash");
  const was = getPage(id);
  const ids = [id, ...subtree(id)];
  touch(...ids);
  const at = now();
  const d = db();
  d.transaction(() => {
    for (const x of ids) {
      d.prepare("update ws_pages set archived_at = ? where id = ? and archived_at is null").run(at, x);
      index(x);
    }
  })();
  changed();
  if (was?.dbId && !was.archivedAt) emitRowEvent("row.removed", { db: was.dbId, row: id });
  if (was && !was.archivedAt) emitPageEvent("page.removed", id);
  if (was?.dbId) afterTodoRowChange(id);
}

/**
 * Pages put back as an undone action had them (`rows`: their raw state before), and the pages it made sent to the trash.
 * A page that was removed since comes back; the search index follows. Used by undo.ts.
 */
export function restoreRaw(rows: Record<string, unknown>[], madeIds: number[]): { restored: number; trashed: number } {
  const d = db();
  // (an undo inside an action that can be undone — a fix switched off: its pages as they are now are what switching it on brings back)
  touch(...rows.map((r) => Number(r.id)), ...madeIds);
  let restored = 0;
  let trashed = 0;
  d.transaction(() => {
    for (const row of rows) {
      const id = Number(row.id);
      const cols = Object.keys(row).filter((k) => k !== "id");
      const found = d.prepare(`update ws_pages set ${cols.map((c) => `${c} = ?`).join(", ")} where id = ?`).run(...cols.map((c) => row[c] as never), id).changes;
      if (!found) d.prepare(`insert into ws_pages (id, ${cols.join(", ")}) values (?, ${cols.map(() => "?").join(", ")})`).run(id, ...cols.map((c) => row[c] as never));
      index(id);
      restored++;
    }
    for (const id of madeIds) {
      if (rows.some((r) => Number(r.id) === id)) continue;
      trashed += d.prepare("update ws_pages set archived_at = ? where id = ? and archived_at is null").run(now(), id).changes;
      index(id);
    }
  })();
  changed();
  return { restored, trashed };
}

export function restorePage(id: number): void {
  const d = db();
  const p = getPage(id);
  if (!p) return;
  logChange(id, "restored");
  const ids = [id, ...subtree(id)];
  touch(...ids);
  d.transaction(() => {
    // A page whose parent is in the trash too comes back to the top.
    if (p.parentId) {
      const parent = getPage(p.parentId);
      if (!parent || parent.archivedAt) d.prepare("update ws_pages set parent_id = null where id = ?").run(id);
    }
    for (const x of ids) {
      d.prepare("update ws_pages set archived_at = null where id = ?").run(x);
      index(x);
    }
  })();
  changed();
}

/** Gone for good, with what is below it. */
export function deletePage(id: number): void {
  keepSystem(id);
  const d = db();
  const ids = [id, ...subtree(id)];
  keepOwned(ids);
  d.transaction(() => {
    for (const x of ids) {
      d.prepare("delete from ws_fts where rowid = ?").run(x);
      d.prepare("delete from ws_links where page_id = ?").run(x);
      d.prepare("delete from ws_versions where page_id = ?").run(x);
      d.prepare("delete from ws_pages where id = ?").run(x);
    }
    // Rows that pointed at it lose the pointer.
    for (const x of ids) cleanRelations(x);
  })();
  changed();
}

/** Remove a deleted page's id from the relation cells that hold it. */
function cleanRelations(pageId: number) {
  const d = db();
  for (const dbRow of d.prepare("select id, schema from ws_pages where kind = 'database'").all() as { id: number; schema: string | null }[]) {
    const schema = normalizeSchema(parse(dbRow.schema, null));
    const rel = schema.properties.filter((p) => p.type === "relation" && !p.backOf);
    if (!rel.length) continue;
    for (const r of d.prepare("select id, props from ws_pages where db_id = ?").all(dbRow.id) as { id: number; props: string }[]) {
      const props = parse<Record<string, unknown>>(r.props, {});
      let dirty = false;
      for (const p of rel) {
        const v = props[p.id];
        if (Array.isArray(v) && v.includes(pageId)) {
          const rest = v.filter((x) => x !== pageId);
          if (rest.length) props[p.id] = rest;
          else delete props[p.id];
          dirty = true;
        }
      }
      if (dirty) (touch(r.id), d.prepare("update ws_pages set props = ? where id = ?").run(JSON.stringify(props), r.id));
    }
  }
}

/** The trash: what was archived and whose parent wasn't archived with it (the roots), newest first. */
export function trash(): { id: number; title: string; icon: string; kind: string; archivedAt: string; below: number }[] {
  const rows = db()
    .prepare(
      "select p.id, p.title, p.icon, p.kind, p.archived_at at from ws_pages p where p.archived_at is not null and p.db_id is null and (p.parent_id is null or not exists (select 1 from ws_pages q where q.id = p.parent_id and q.archived_at is not null)) order by p.archived_at desc",
    )
    .all() as { id: number; title: string; icon: string; kind: string; at: string }[];
  return rows.map((r) => ({ id: r.id, title: r.title, icon: r.icon, kind: r.kind, archivedAt: r.at, below: subtree(r.id).length }));
}

export function emptyTrash(): number {
  const roots = trash();
  for (const r of roots) deletePage(r.id);
  return roots.length;
}

/**
 * A copy of a page with what is below it (a database: with its rows); "(copy)" added to the title. Relations between databases copied
 * together point at the copies. `template`: the copy's own mark (else the original's); `onCopy`: each page copied (from, to). Returns the new id.
 */
export function duplicatePage(id: number, opts: { parentId?: number | null; dbId?: number | null; suffix?: boolean; template?: boolean; onCopy?: (from: number, to: number) => void } = {}): number {
  const p = getPage(id);
  if (!p) throw new Error("No such page.");
  const idMap = new Map<number, number>();
  const copy = (src: Page, parentId: number | null, dbId: number | null, top: boolean): number => {
    const nid = createPage({
      parentId,
      dbId,
      kind: src.kind,
      title: top && opts.suffix !== false ? `${src.title || "Untitled"} (copy)` : src.title,
      icon: src.icon,
      // (A widget in the copy is a widget of its own: its versions start anew — the block's wid is dropped.)
      content: JSON.stringify(src.content).includes('"zeffApp"') ? (JSON.parse(JSON.stringify(src.content), (k, v) => (k === "wid" ? "" : v)) as typeof src.content) : src.content,
      props: src.props,
      // (A copy is yours: not the plugin's database it was made from.)
      schema: src.schema ? (({ owner: _o, ...x }) => x)(src.schema) : undefined,
      template: top && opts.template !== undefined ? opts.template : src.template,
    });
    idMap.set(src.id, nid);
    const x = db();
    x.prepare("update ws_pages set cover = ?, full_width = ?, small_text = ? where id = ?").run(src.cover, src.fullWidth ? 1 : 0, src.smallText ? 1 : 0, nid);
    for (const c of x.prepare("select id from ws_pages where parent_id = ? and archived_at is null order by position, id").all(src.id) as { id: number }[]) copy(getPage(c.id)!, nid, null, false);
    if (src.kind === "database") for (const r of x.prepare("select id from ws_pages where db_id = ? and archived_at is null order by id").all(src.id) as { id: number }[]) copy(getPage(r.id)!, null, nid, false);
    return nid;
  };
  const top = copy(p, opts.dbId ? null : opts.parentId === undefined ? p.parentId : opts.parentId, opts.dbId ?? p.dbId, true);
  // Relations between pages that were copied together point at the copies.
  const d = db();
  for (const [from, to] of idMap) {
    const copied = getPage(to)!;
    if (copied.dbId && Object.keys(copied.props).length) {
      let dirty = false;
      const props = { ...copied.props };
      for (const [k, v] of Object.entries(props)) {
        if (Array.isArray(v) && v.some((x) => idMap.has(Number(x)) && typeof x === "number")) {
          props[k] = v.map((x) => (typeof x === "number" && idMap.has(x) ? idMap.get(x)! : x));
          dirty = true;
        }
      }
      if (dirty) d.prepare("update ws_pages set props = ? where id = ?").run(JSON.stringify(props), to);
    }
    // A database's relation to another database copied with it: to that copy.
    if (copied.schema?.properties.some((x) => x.relationDb && idMap.has(x.relationDb))) {
      const schema = { ...copied.schema, properties: copied.schema.properties.map((x) => (x.relationDb && idMap.has(x.relationDb) ? { ...x, relationDb: idMap.get(x.relationDb)! } : x)) };
      d.prepare("update ws_pages set schema = ? where id = ?").run(JSON.stringify(schema), to);
    }
    opts.onCopy?.(from, to);
  }
  return top;
}

// ---------------------------------------------------------------------------
// Lists and search
// ---------------------------------------------------------------------------

export type PageRef = { id: number; title: string; icon: string; kind: string; updatedAt: string; dbId: number | null };

const refOf = (r: { id: number; title: string; icon: string; kind: string; updated_at: string; db_id: number | null }): PageRef => ({ id: r.id, title: r.title, icon: r.icon, kind: r.kind, updatedAt: r.updated_at, dbId: r.db_id });

const FAVORITE_ORDER = "workspace.favoriteOrder";

/** The favorites in the order you put them in (those not placed yet follow, by title). */
export function favorites(): PageRef[] {
  const list = (db().prepare("select id, title, icon, kind, updated_at, db_id from ws_pages where favorite = 1 and archived_at is null order by title").all() as never[]).map(refOf);
  const order = getPref<number[]>(FAVORITE_ORDER, []);
  const rank = (id: number) => (order.includes(id) ? order.indexOf(id) : order.length);
  return [...list].sort((a, b) => rank(a.id) - rank(b.id));
}

/** The favorites' order, as put by dragging. */
export function setFavoriteOrder(ids: number[]): void {
  setPref(FAVORITE_ORDER, ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200));
  changed();
}

/** The last pages you opened or edited. */
export const recent = (limit = 12): PageRef[] => {
  // (A day list's log is written every day by itself — it is its list's History tab, not a page you were on.)
  const logs = dayLogIds();
  return (db().prepare("select id, title, icon, kind, updated_at, db_id from ws_pages where archived_at is null and template = 0 order by max(coalesce(opened_at, ''), updated_at) desc limit ?").all(limit + logs.size) as never[])
    .map(refOf)
    .filter((p) => !logs.has(p.id))
    .slice(0, limit);
};

export type Hit = PageRef & { snippet: string; path: string };

/** Pages by what they say and what they are called — words by their beginnings, titles first. `templates`: your templates' top pages too. */
export function search(q: string, limit = 20, { templates = false }: { templates?: boolean } = {}): Hit[] {
  const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return [];
  const match = words.map((w) => `"${w}"*`).join(" ");
  let rows: { id: number; title: string; icon: string; kind: string; updated_at: string; db_id: number | null; snip: string }[] = [];
  try {
    rows = db()
      .prepare(
        "select p.id, p.title, p.icon, p.kind, p.updated_at, p.db_id, snippet(ws_fts, 1, '', '', '…', 14) snip from ws_fts join ws_pages p on p.id = ws_fts.rowid where ws_fts match ? and p.archived_at is null and (p.template = 0 or ?) order by bm25(ws_fts, 8.0, 1.0) limit ?",
      )
      .all(match, templates ? 1 : 0, limit) as typeof rows;
  } catch {
    rows = [];
  }
  return rows.map((r) => ({ ...refOf(r), snippet: r.snip, path: breadcrumbs(r.id).map((b) => b.title || "Untitled").join(" / ") }));
}

/** Pages whose title starts with / contains the words — for the @ menu (quick, no index). */
export function suggestPages(q: string, limit = 8): PageRef[] {
  const like = `%${q.replace(/[%_]/g, "")}%`;
  return (db().prepare("select id, title, icon, kind, updated_at, db_id from ws_pages where archived_at is null and template = 0 and title like ? order by (title like ?) desc, updated_at desc limit ?").all(like, `${q.replace(/[%_]/g, "")}%`, limit) as never[]).map(refOf);
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/** The pages that link to a page (a mention or a link in their text). */
export const backlinks = (id: number): PageRef[] =>
  (
    db()
      .prepare("select p.id, p.title, p.icon, p.kind, p.updated_at, p.db_id from ws_links l join ws_pages p on p.id = l.page_id where l.kind = 'page' and l.ref = ? and p.archived_at is null and p.id != ? order by p.updated_at desc")
      .all(String(id), id) as never[]
  ).map(refOf);

/** The pages that name a person, a todo or a ticket. */
export const pagesMentioning = (kind: DocRef["kind"], ref: string | number, limit = 20): PageRef[] =>
  (db().prepare("select p.id, p.title, p.icon, p.kind, p.updated_at, p.db_id from ws_links l join ws_pages p on p.id = l.page_id where l.kind = ? and l.ref = ? and p.archived_at is null and p.template = 0 order by p.updated_at desc limit ?").all(kind, String(ref), limit) as never[]).map(refOf);

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export type Version = { id: number; at: string; title: string; size: number };
export const versions = (pageId: number): Version[] => (db().prepare("select id, at, title, length(content) size from ws_versions where page_id = ? order by id desc").all(pageId) as Version[]);
export const getVersion = (id: number): { id: number; pageId: number; at: string; title: string; content: Doc } | null => {
  const r = db().prepare("select * from ws_versions where id = ?").get(id) as { id: number; page_id: number; at: string; title: string; content: string } | undefined;
  return r ? { id: r.id, pageId: r.page_id, at: r.at, title: r.title, content: sanitizeDoc(parse(r.content, null)) } : null;
};

/** A page's content put back to a version (the state before is kept as a version first). */
/** A view's templates before (newest first): who changed it from that one (you, ai), when. */
export const viewVersions = (dbId: number, viewId: string): { id: number; at: string; by: string; size: number }[] =>
  db().prepare("select id, at, by, length(template) size from ws_view_versions where db_id = ? and view_id = ? order by id desc").all(dbId, viewId) as { id: number; at: string; by: string; size: number }[];

/** One of them in full. */
export const viewVersion = (versionId: number): { id: number; dbId: number; viewId: string; template: string; at: string; by: string } | null => {
  const r = db().prepare("select id, db_id, view_id, template, at, by from ws_view_versions where id = ?").get(versionId) as { id: number; db_id: number; view_id: string; template: string; at: string; by: string } | undefined;
  return r ? { id: r.id, dbId: r.db_id, viewId: r.view_id, template: r.template, at: r.at, by: r.by } : null;
};

/** A view's template back as it was in that version (the one it has now kept as a version in turn). */
export function restoreViewVersion(versionId: number): void {
  const v = viewVersion(versionId);
  const cur = v ? getDatabase(v.dbId) : null;
  if (!v || !cur) throw new Error("No such version.");
  if (!cur.schema.views.some((x) => x.id === v.viewId)) throw new Error("That view is gone.");
  updateSchema(v.dbId, { ...cur.schema, views: cur.schema.views.map((x) => (x.id === v.viewId ? { ...x, template: v.template } : x)) });
}

export function restoreVersion(versionId: number): void {
  const v = getVersion(versionId);
  if (!v) throw new Error("No such version.");
  const cur = getPage(v.pageId);
  if (!cur) throw new Error("No such page.");
  db().prepare("insert into ws_versions (page_id, title, content, at) values (?, ?, ?, ?)").run(cur.id, cur.title, JSON.stringify(cur.content), now());
  updatePage(cur.id, { title: v.title, content: v.content });
}

// ---------------------------------------------------------------------------
// Databases
// ---------------------------------------------------------------------------

export function getDatabase(id: number): { page: Page; schema: DbSchema } | null {
  const p = getPage(id);
  return p && p.kind === "database" && p.schema ? { page: p, schema: p.schema } : null;
}

/** A database's rows as stored (computed properties not filled in). Not the archived, not the templates. */
export function rawRows(dbId: number, opts: { templates?: boolean } = {}): Row[] {
  return (db().prepare("select id, title, icon, props, created_at, updated_at from ws_pages where db_id = ? and archived_at is null and template = ? order by position, id").all(dbId, opts.templates ? 1 : 0) as { id: number; title: string; icon: string; props: string; created_at: string; updated_at: string }[]).map((r) => ({
    id: r.id,
    title: r.title,
    icon: r.icon,
    cells: parse<Record<string, unknown>>(r.props, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

/** How many rows each database has (as rawRows counts them: not archived, no templates) — one query, not every row read. */
export function rowCounts(): Map<number, number> {
  return new Map((db().prepare("select db_id, count(*) n from ws_pages where db_id is not null and template = 0 and archived_at is null group by db_id").all() as { db_id: number; n: number }[]).map((r) => [r.db_id, r.n]));
}

/** How many rows one database has (as rawRows counts them). */
export const rawRowCount = (dbId: number): number => (db().prepare("select count(*) n from ws_pages where db_id = ? and template = 0 and archived_at is null").get(dbId) as { n: number }).n;

/** The rows of a database with the computed properties filled in. */
export function rowsOf(dbId: number): { schema: DbSchema; rows: Row[] } | null {
  const d = getDatabase(dbId);
  if (!d) return null;
  const lookup = (id: number | string) => {
    if (typeof id === "string") return sourceTable(id);
    const o = getDatabase(id);
    return o ? { schema: o.schema, rows: rawRows(id) } : null;
  };
  return { schema: d.schema, rows: computeRows(d.schema, rawRows(dbId), lookup, dbId, 0, new Date(), sharedTableId) };
}

/** The tables shared for formulas (their ⋯ menu): id, name, title. */
export function sharedTables(): { id: number; name: string; title: string }[] {
  return (db().prepare("select id, title, schema from ws_pages where kind = 'database' and archived_at is null and schema like '%\"share\":%'").all() as { id: number; title: string; schema: string }[]).flatMap((r) => {
    const s = shareOf(parse<{ share?: unknown }>(r.schema, {}).share);
    return s ? [{ id: r.id, name: s.name, title: r.title }] : [];
  });
}

/** A shared table by its name (case doesn't matter) — what Kosten!B2 reads. */
export const sharedTableId = (name: string): number | null => sharedTables().find((x) => x.name.toLowerCase() === name.trim().toLowerCase())?.id ?? null;

/** A table shared for formulas under a name (null: not any more). The name is the table's own — another table's is refused. */
export function setTableShare(dbId: number, name: string | null): DbSchema {
  const d = getDatabase(dbId);
  if (!d) throw new Error("No such database.");
  if (name === null || !name.trim()) {
    const { share: _, ...rest } = d.schema;
    void _;
    return updateSchema(dbId, rest);
  }
  const share = shareOf({ name });
  if (!share) throw new Error(t("A name of letters, digits, spaces, _ or -, please."));
  const other = sharedTables().find((x) => x.id !== dbId && x.name.toLowerCase() === share.name.toLowerCase());
  if (other) throw new Error(t("“{name}” is shared already — by {title}.", { name: share.name, title: other.title || t("Untitled") }));
  return updateSchema(dbId, { ...d.schema, share });
}

/** What the views show for the ids in cells: the people, pages and todos by name. */
export async function labelsFor(schema: DbSchema, rows: Row[]): Promise<{ people: Record<number, string>; personHref: Record<number, string>; pages: Record<number, { title: string; icon: string }>; todos: Record<number, string> }> {
  const people = new Set<number>();
  const pages = new Set<number>();
  const todos = new Set<number>();
  const ids = (v: unknown) => (Array.isArray(v) ? v : [v]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  for (const p of schema.properties) {
    const bag = p.type === "person" ? people : p.type === "relation" ? pages : p.type === "todo" ? todos : null;
    if (!bag || (p.type === "relation" && p.relationSource !== undefined)) continue; // (a source's rows are no pages)
    for (const r of rows) for (const n of ids(r.cells[p.id])) bag.add(n);
    if (p.type === "rollup" || p.type === "formula") continue;
  }
  const out = { people: {} as Record<number, string>, personHref: {} as Record<number, string>, pages: {} as Record<number, { title: string; icon: string }>, todos: {} as Record<number, string> };
  if (people.size) {
    const { getPerson } = await import("@/plugins/people/store");
    const { personHref } = await import("./people-database");
    for (const id of people) {
      out.people[id] = getPerson(id)?.name ?? `#${id}`;
      out.personHref[id] = personHref(id);
    }
  }
  for (const id of pages) {
    const p = db().prepare("select title, icon from ws_pages where id = ?").get(id) as { title: string; icon: string } | undefined;
    out.pages[id] = { title: p?.title || "Untitled", icon: p?.icon ?? "" };
  }
  if (todos.size) {
    const { getTodo } = await import("@/lib/todos/store");
    for (const id of todos) out.todos[id] = getTodo(id)?.ref ?? `T-${id}`;
  }
  return out;
}

export function labelFns(l: Awaited<ReturnType<typeof labelsFor>>): Labels {
  return { person: (id) => l.people[id] ?? `#${id}`, page: (id) => l.pages[id]?.title ?? `#${id}`, todo: (id) => l.todos[id] ?? `T-${id}` };
}

/** The schema changed (properties, views). A removed property's cells go away with it. */
export function updateSchema(id: number, next: unknown): DbSchema {
  noAgentOnSystem(id);
  const cur = getDatabase(id);
  if (!cur) throw new Error("No such database.");
  // (Renamed fields: the formulas follow; a checkbox recording the time: its field filled by itself — auto-fill.ts.)
  const incoming = withStamps(followRenames(cur.schema, normalizeSchema(next)), t("at"));
  // A plugin's database (schema.owner): its mark stays as it is (only setOwner sets it), and so do the properties it relies on.
  const { owner: _ignored, ...rest } = incoming;
  void _ignored;
  const schema: DbSchema = cur.schema.owner ? { ...rest, owner: cur.schema.owner } : rest;
  if (cur.schema.owner) ownerKeeps(cur.schema, schema);
  const ids = new Set(schema.properties.map((p) => p.id));
  for (const p of schema.properties) {
    if (p.type === "relation" && p.relationDb !== undefined && !getDatabase(p.relationDb)) throw new Error(`Relation "${p.name}" points to a database that isn't there.`);
    if (p.type === "relation" && p.backOf) {
      const other = getDatabase(p.relationDb ?? -1);
      if (!other?.schema.properties.some((q) => q.id === p.backOf)) throw new Error(`"${p.name}" has no relation on the other side.`);
    }
  }
  const dropped = cur.schema.properties.filter((p) => !ids.has(p.id)).map((p) => p.id);
  // Its fields changed (added, renamed, removed, their choices): the ones it had kept — a version to go back to (part-versions.ts).
  if (JSON.stringify(cur.schema.properties) !== JSON.stringify(schema.properties)) keepPartVersion("fields", id, { titleName: cur.schema.titleName, properties: cur.schema.properties });
  const d = db();
  touch(id);
  // A view's template changed (by you, the AI, an update): the one before kept — a version to go back to (view-versions.ts).
  const before = new Map(cur.schema.views.map((v) => [v.id, v.template ?? ""]));
  const replaced = schema.views.filter((v) => before.get(v.id) && before.get(v.id) !== (v.template ?? ""));
  d.transaction(() => {
    d.prepare("update ws_pages set schema = ?, updated_at = ? where id = ?").run(JSON.stringify(schema), now(), id);
    for (const v of replaced) {
      d.prepare("insert into ws_view_versions (db_id, view_id, template, by, at) values (?, ?, ?, ?, ?)").run(id, v.id, before.get(v.id), inAgentScope() ? "ai" : "you", now());
      d.prepare("delete from ws_view_versions where db_id = ? and view_id = ? and id not in (select id from ws_view_versions where db_id = ? and view_id = ? order by id desc limit ?)").run(id, v.id, id, v.id, VERSIONS_KEPT);
    }
    if (dropped.length) {
      for (const r of d.prepare("select id, props from ws_pages where db_id = ?").all(id) as { id: number; props: string }[]) {
        const props = parse<Record<string, unknown>>(r.props, {});
        let dirty = false;
        for (const k of dropped) {
          if (k in props) {
            delete props[k];
            dirty = true;
          }
        }
        if (dirty) (touch(r.id), d.prepare("update ws_pages set props = ? where id = ?").run(JSON.stringify(props), r.id));
      }
    }
  })();
  changed();
  return schema;
}

/** A plugin's database: none of the properties it relies on removed or turned into another kind (renamed is fine). */
function ownerKeeps(before: DbSchema, after: DbSchema): void {
  const owner = before.owner!;
  for (const id of owner.props) {
    const was = before.properties.find((p) => p.id === id);
    if (!was) continue;
    const now = after.properties.find((p) => p.id === id);
    if (!now) throw new Error(t("“{name}” belongs to the {plugin} plugin — it can't be removed (hide it in a view instead).", { name: was.name, plugin: pluginName(owner.plugin) }));
    if (now.type !== was.type) throw new Error(t("“{name}” belongs to the {plugin} plugin — its kind can't be changed.", { name: was.name, plugin: pluginName(owner.plugin) }));
  }
}

const pluginName = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);

/** A database marked as a plugin's (its data lives there): the properties it relies on (see DbSchema.owner). Set by the plugin's code only. */
export function setOwner(dbId: number, owner: { plugin: string; props: string[]; trashable?: true }): void {
  const d = getDatabase(dbId);
  if (!d) throw new Error("No such database.");
  const schema = normalizeSchema({ ...d.schema, owner });
  db().prepare("update ws_pages set schema = ? where id = ?").run(JSON.stringify(schema), dbId);
  changed();
}

/** A plugin's databases (installed) among these pages: they aren't trashed or deleted — the plugin keeps its data there. */
function keepOwned(ids: number[]): void {
  if (!ids.length) return;
  const rows = db().prepare(`select id, title, schema from ws_pages where kind = 'database' and schema like '%"owner":%' and id in (${ids.map(() => "?").join(",")})`).all(...ids) as { id: number; title: string; schema: string | null }[];
  for (const r of rows) {
    const owner = normalizeSchema(parse(r.schema, null)).owner;
    if (owner && !owner.trashable && isPluginId(owner.plugin) && isInstalled(owner.plugin)) throw new Error(t("“{title}” keeps the {plugin} plugin's data — it can't be deleted while the plugin is installed.", { title: r.title || t("Untitled"), plugin: pluginName(owner.plugin) }));
  }
}

/** A schema saved, with what hangs on it: a relation asked to show on the other side gets its back property there (computed from this one). */
export function saveSchema(id: number, next: unknown, fallbackName = "Relation"): DbSchema {
  const saved = updateSchema(id, next);
  const here = getPage(id);
  for (const p of saved.properties) {
    if (p.type !== "relation" || p.backOf || !p.twoWay || p.relationDb === undefined || p.relationDb === id) continue;
    const other = getDatabase(p.relationDb);
    if (!other || other.schema.properties.some((q) => q.backOf === p.id)) continue;
    updateSchema(other.page.id, { ...other.schema, properties: [...other.schema.properties, { ...newProperty(here?.title || fallbackName, "relation"), relationDb: id, backOf: p.id }] });
  }
  return saved;
}

/** A cell value made to fit its property: what can't be is dropped (null) — the table's (model.ts), with the custom field types. */
export const coerceCell = (p: Property, v: unknown): unknown => coerceCellValue(p, v, parseCustom);

/** One cell of a row set (null clears it). Computed properties can't be set. */
/** `quiet`: no day-log entry for it (day-log.ts: the night's unticking, a tick's own time). `unlogged`: not in the row's activity (only a time in it moved on — nothing to read there). */
export function setCell(rowId: number, propId: string, value: unknown, opts: { quiet?: boolean; depth?: number; unlogged?: boolean } = {}): void {
  // A list ticked through every day (day-log.ts): after 4:00 it starts the day unticked — before this change goes in.
  if (!opts.quiet) {
    const dbId = getPage(rowId)?.dbId;
    const s = dbId ? getDatabase(dbId)?.schema : undefined;
    if (dbId && s && isDayList(s)) startDayIfNew(dbId);
  }
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error("No such row.");
  // A closed entry (locked — close-row.ts, or "Lock the page") stays as it is, in a table or a card too; a source's own records go on.
  if (row.locked && !isViaSource()) throw new Error("This entry is closed — open it again to change it.");
  if (propId === TITLE) {
    updatePage(rowId, { title: String(value ?? "") });
    return;
  }
  const schema = getDatabase(row.dbId)?.schema;
  const p = schema && propById(schema.properties, propId);
  if (!p) throw new Error("No such property.");
  if (isComputed(p)) throw new Error(`"${p.name}" is computed — it can't be set.`);
  noAgentOnSystem(rowId);
  // A field the source keeps, on a row it brought: the source's (what it says is what its record says).
  if (row.props.srcref && !isViaSource() && sourceLocked(row.dbId).includes(propId)) throw new Error(`"${p.name}" comes from the source (${String(row.props.srcref).split(":")[0]}) — it isn't changed here.`);
  const props = { ...row.props };
  // "=…" in a number or text cell: the cell's own formula (kept beside it, its value worked out when the table is read).
  const formula = takesCellFormula(p) && isFormulaInput(value) ? value.trim() : null;
  if (formula) {
    const bad = checkFormula(formula.slice(1));
    if (bad) throw new Error(t("The formula: {error}", { error: bad }));
  }
  const v = formula ? null : coerceCell(p, value);
  const textOf = (x: unknown) => formula ?? cellText(p, x);
  protectCheck(row.dbId, "set", { [p.id]: textOf(v) }, rowId);
  // A lifecycle's field: only along its transitions (a strict one refuses any other change — flows/lifecycle.ts).
  const transition = schema.lifecycle ? lifecycleGate(schema, { id: rowId, title: row.title, cells: props }, propId, v) : null;
  const stateWas = schema.lifecycle?.field === propId ? ((props[propId] as string | undefined) ?? null) : undefined;
  const was = cellFormula({ cells: props }, propId) ?? cellText(p, props[propId]);
  if (v === null) delete props[propId];
  else props[propId] = v;
  if (formula) props[formulaKey(propId)] = formula;
  else delete props[formulaKey(propId)];
  if (!opts.unlogged) logChange(rowId, p.name, was, textOf(v));
  touch(rowId);
  db().prepare("update ws_pages set props = ?, updated_at = ? where id = ?").run(JSON.stringify(props), now(), rowId);
  index(rowId); // (what a cell says is searchable)
  changed();
  syncLinkedFrom(rowId); // (its copies in other databases follow — links.ts)
  afterJobChange(rowId, propId); // (a card moved into Ready: the agents take it — jobs.ts)
  emitRowEvent("row.changed", { db: row.dbId, row: rowId, field: p.name, value: cellText(p, v) });
  if (stateWas !== undefined && schema.lifecycle && stateWas !== v) afterLifecycleChange({ dbId: row.dbId, rowId, lifecycle: schema.lifecycle, transition, from: stateWas, to: typeof v === "string" ? v : null, ...transitionNote() });
  afterTodoRowChange(rowId);
  // The fields filled by themselves that watch this one (auto-fill.ts) — a timed tick's time among them.
  if (was !== cellText(p, v)) fillAuto(row.dbId, rowId, propId, opts.depth ?? 0);
  // A list ticked through every day: the day's entry of its log follows at once (the dose, the time it was taken).
  if (!opts.quiet && schema && isDayList(schema)) writeDayLog(row.dbId);
}

/** The fields of a row filled by themselves that watch `changed`: each one's formula worked out, its result put in (a chain: 5 deep at most). */
function fillAuto(dbId: number, rowId: number, changed: string, depth: number): void {
  if (depth >= 5) return;
  let schema = getDatabase(dbId)?.schema;
  // A timed tick from before its field was made by the schema: made now.
  if (schema && schema.properties.some((p) => p.id === changed && p.type === "checkbox" && p.stampTime) && withStamps(schema, t("at")) !== schema) schema = updateSchema(dbId, schema);
  const targets = (schema?.properties ?? []).filter((q) => q.auto?.on.includes(changed) && q.id !== changed && !isComputed(q));
  if (!schema || !targets.length) return;
  const row = rowsOf(dbId)?.rows.find((r) => r.id === rowId);
  if (!row) return;
  const props = schema.properties;
  const value = (name: string) => {
    const n = name.toLowerCase();
    const q = props.find((x) => x.name.toLowerCase() === n);
    if (q) return row.cells[q.id];
    if (n === schema!.titleName.toLowerCase() || n === "title") return row.title;
    throw new Error(`No property "${name}"`);
  };
  for (const q of targets) {
    const v = evalAuto(q, value);
    if (v !== undefined) withCause(`${t("Auto")}: ${q.name}`, () => setCell(rowId, q.id, v, { quiet: true, depth: depth + 1 }));
  }
}

/**
 * A row placed between two others of its database (a card dragged on the board): `after` / `before`
 * its new neighbours as shown (null: the start / the end). When the gap is too small to split, the
 * database's rows are numbered afresh first.
 */
export function placeRow(rowId: number, at: { after: number | null; before: number | null }): void {
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error("No such row.");
  const d = db();
  const pos = (id: number | null): number | null => {
    if (id === null) return null;
    const r = d.prepare("select db_id, position from ws_pages where id = ?").get(id) as { db_id: number | null; position: number } | undefined;
    if (!r || r.db_id !== row.dbId) throw new Error(`#${id} is not a row of the same database.`);
    return r.position;
  };
  const between = () => {
    const lo = pos(at.after);
    const hi = pos(at.before);
    return lo === null && hi === null ? null : lo === null ? hi! - 1 : hi === null ? lo + 1 : (lo + hi) / 2;
  };
  d.transaction(() => {
    let p = between();
    const lo = pos(at.after);
    const hi = pos(at.before);
    if (p !== null && lo !== null && hi !== null && !(p > Math.min(lo, hi) && p < Math.max(lo, hi))) {
      const set = d.prepare("update ws_pages set position = ? where id = ?");
      (d.prepare("select id from ws_pages where db_id = ? order by position, id").all(row.dbId) as { id: number }[]).forEach((r, i) => set.run(i + 1, r.id));
      p = between();
    }
    if (p !== null) (touch(rowId), d.prepare("update ws_pages set position = ? where id = ?").run(p, rowId));
  })();
  changed();
}

export type NewRow = { title?: string; cells?: Record<string, unknown>; templateId?: number; /** Values for the {{placeholders}} of a template. */ params?: Record<string, string> };

const PLACEHOLDER = /\{\{\s*([\p{L}\p{N} _.-]{1,40}?)\s*\}\}/gu;

/** The {{placeholders}} a row template holds - in its title, its texts and its page - in the order they first appear. */
export function templateParams(templateId: number): string[] {
  const tpl = getPage(templateId);
  if (!tpl) return [];
  const found: string[] = [];
  const scan = (s: unknown) => {
    for (const m of String(s ?? "").matchAll(PLACEHOLDER)) if (!found.includes(m[1]) && !(m[1] in builtinParams())) found.push(m[1]);
  };
  scan(tpl.title);
  for (const v of Object.values(tpl.props)) if (typeof v === "string") scan(v);
  scan(JSON.stringify(tpl.content));
  return found;
}

/** The placeholders every template knows without being asked: the day, the week (ISO number), the month, the weekday. */
export function builtinParams(now = new Date()): Record<string, string> {
  const thursday = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + 3 - ((now.getDay() + 6) % 7)));
  const week = Math.ceil(((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  return { date: localDay(now), week: String(week), month: monthKey(now), weekday: now.toLocaleDateString(undefined, { weekday: "long" }) };
}

const fill = (s: string, params: Record<string, string>) => s.replace(PLACEHOLDER, (all, name: string) => (name in params ? params[name] : all));
/** A document with the placeholders of its texts filled in (a text node is changed, nothing else). */
function fillDoc(node: unknown, params: Record<string, string>): unknown {
  if (Array.isArray(node)) return node.map((x) => fillDoc(x, params));
  if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === "text" && typeof v === "string" ? fill(v, params) : fillDoc(v, params)]));
  }
  return node;
}

/** A row added: its title and cells (fitted to the properties); from a template: its content and cells come along. */
/** Whether rows may be made in a database by anyone but its source: not in one that only shows a source's records (the automations, their runs). */
export function rowsAddable(dbId: number): boolean {
  if (isViaSource()) return true;
  const step = getDatabase(dbId)?.schema.pipeline?.steps.find((s) => s.kind === "source" && s.from === "ext");
  if (!step?.ext) return true;
  return !allSources().some((s) => s.id === step.ext && s.noNewRows);
}

/** The fields a database's source keeps on the rows it brought (none: no source, or it locks nothing). */
export function sourceLocked(dbId: number): string[] {
  const step = getDatabase(dbId)?.schema.pipeline?.steps.find((s) => s.kind === "source" && s.from === "ext");
  if (!step?.ext) return [];
  return allSources().filter((s) => s.id === step.ext).flatMap((s) => s.lockedFields ?? []);
}

/** A row of a todo list that feeds the Todo engine was changed: its todo follows (todo-engine.ts). */
function afterTodoRowChange(rowId: number): void {
  const row = getPage(rowId);
  if (row?.dbId && getDatabase(row.dbId)?.schema.todoList?.engine) void import("./todo-engine").then((m) => m.syncRow(rowId)).catch(() => undefined);
}

export function addRow(dbId: number, v: NewRow = {}): number {
  const d = getDatabase(dbId);
  if (!d) throw new Error("No such database.");
  if (!rowsAddable(dbId)) throw new Error("This database only shows records from its source — rows cannot be added here.");
  const tpl = v.templateId ? getPage(v.templateId) : null;
  const props: Record<string, unknown> = {};
  for (const [k, val] of Object.entries({ ...(tpl?.dbId === dbId ? tpl.props : {}), ...(v.cells ?? {}) })) {
    const p = propById(d.schema.properties, k);
    if (!p || isComputed(p)) continue;
    const c = coerceCell(p, val);
    if (c !== null) props[k] = c;
  }
  // (A date that starts with today — a journal's day.)
  for (const p of d.schema.properties) if (p.type === "date" && p.defaultToday && props[p.id] === undefined) props[p.id] = new Date().toLocaleDateString("sv-SE");
  const params = tpl?.dbId === dbId ? { ...builtinParams(), ...(v.params ?? {}) } : (v.params ?? {});
  if (tpl?.dbId === dbId && Object.keys(params).length) for (const [k, val] of Object.entries(props)) if (typeof val === "string") props[k] = fill(val, params);
  const title = v.title ?? (tpl && tpl.dbId === dbId ? tpl.title : "");
  const id = createPage({ dbId, title: Object.keys(params).length ? fill(title, params) : title, icon: tpl?.icon, content: tpl?.dbId === dbId ? (Object.keys(params).length ? (fillDoc(tpl.content, params) as typeof tpl.content) : tpl.content) : undefined, props });
  emitRowEvent("row.added", { db: dbId, row: id });
  afterTodoRowChange(id);
  return id;
}

/** The row templates of a database. */
export const rowTemplates = (dbId: number): Row[] => rawRows(dbId, { templates: true });

/** For the search of everything Zeff keeps (rag.ts): pages as hits, by words. */
export function pageHits(words: string[]): { ref: string; title: string; text: string; when: string; score: number }[] {
  return search(words.join(" "), 10).map((h, i) => ({
    ref: `page:${h.id}`,
    title: `${h.icon ? `${h.icon} ` : ""}${h.title || "Untitled"}${h.path ? ` (${h.path})` : ""}`,
    text: (h.snippet || docText(getPage(h.id)?.content)).slice(0, 400),
    when: h.updatedAt.slice(0, 10),
    score: words.length + (10 - i) / 20,
  }));
}

/** Every mail, chat and inbox database's unread rows (its "Unread" field) — the sidebar's counters, as a mail client's folders have them. */
export function unreadCounts(): Record<number, number> {
  const d = db();
  const out: Record<number, number> = {};
  // (The document inbox too: its unread documents.)
  const field: Record<string, string> = { mail: "$.mailunread", message: "$.msgunread", inbox: "$.communread", documents: "$.docunread" };
  const dbs = d.prepare(`select id, json_extract(schema, '$.dataType') as dt from ws_pages where kind = 'database' and archived_at is null and json_extract(schema, '$.dataType') in ('mail', 'message', 'inbox', 'documents')`).all() as { id: number; dt: string }[];
  // A snoozed row (an inbox's, until a time in the future) is not counted.
  const count = d.prepare("select count(*) as n from ws_pages where db_id = ? and archived_at is null and template = 0 and json_extract(props, ?) = 1 and coalesce(json_extract(props, '$.commsnooze'), '') <= ?");
  const now = new Date().toISOString();
  for (const x of dbs) out[x.id] = (count.get(x.id, field[x.dt], now) as { n: number }).n;
  return out;
}

// ---------------------------------------------------------------------------
// Several rows at once
// ---------------------------------------------------------------------------

/**
 * Rows moved to another database: each becomes a row there - with its title, icon, its page, and the cells whose property has the same
 * name and kind there (a choice by the name of its option, one the target lacks is dropped) - and the old row goes to the trash. What
 * could not come along is named. The new rows' ids.
 */
export function moveRowsToDatabase(ids: number[], targetId: number): { moved: number[]; dropped: string[] } {
  const target = getDatabase(targetId);
  if (!target) throw new Error("No such database.");
  const moved: number[] = [];
  const dropped = new Set<string>();
  const sameKind = (a: Property, b: Property) => a.type === b.type;
  for (const id of ids) {
    const row = getPage(id);
    const from = row?.dbId ? getDatabase(row.dbId) : null;
    if (!row || !from || row.dbId === targetId) continue;
    const cells: Record<string, unknown> = {};
    for (const q of from.schema.properties) {
      const v = row.props[q.id];
      if (v === undefined || SYSTEM_PROPS.has(q.id) || isComputed(q)) continue;
      const t = target.schema.properties.find((x) => x.name.toLowerCase() === q.name.toLowerCase() && sameKind(x, q) && !isComputed(x));
      if (!t) {
        dropped.add(q.name);
        continue;
      }
      if (q.type === "select" || q.type === "status" || q.type === "multi_select") {
        const names = (Array.isArray(v) ? v : [v]).map((o) => q.options?.find((x) => x.id === o)?.name).filter((n): n is string => !!n);
        const ids2 = names.map((n) => t.options?.find((x) => x.name.toLowerCase() === n.toLowerCase())?.id).filter((x): x is string => !!x);
        if (ids2.length < names.length) dropped.add(q.name);
        if (ids2.length) cells[t.id] = q.type === "multi_select" ? ids2 : ids2[0];
      } else cells[t.id] = v;
    }
    const nid = addRow(targetId, { title: row.title, cells });
    updatePage(nid, { icon: row.icon, content: row.content });
    archivePage(id);
    moved.push(nid);
  }
  return { moved, dropped: [...dropped] };
}
