import { AsyncLocalStorage } from "node:async_hooks";
import { getSqlite } from "@/db";
import { withCause } from "@/lib/cause";

/**
 * Undo for whole actions: what the AI did in an answer, what an automation did in a run, a bulk edit, a move of rows. While such an action
 * runs, the store tells this module which pages it is about to change (their state before is kept, once each) and which it makes; when the
 * action is through, that is one entry - "Undo" puts every page back as it was and sends the made ones to the trash. Kept: the last 40
 * entries of the last 30 days; an action that touches more than 500 pages is not kept (too big to hold - it says so). A change on trial
 * (`hold`) is kept beyond those until it is undone or let go, and what steers it later joins its entry (`into`): one Undo takes it all
 * back. Server only.
 */

type Raw = Record<string, unknown> & { id: number };
/**
 * What an action changed outside the pages - a flow's or a database's fields' version, a plugin function's code, a block, a mod - kept as
 * how to put it back (undoExtra below). The first one per key counts: the state before the whole action.
 */
export type UndoExtra =
  | { kind: "part"; version: number }
  | { kind: "function"; plugin: string; name: string; code: string }
  | { kind: "block"; name: string; def: unknown | null }
  | { kind: "mod"; id: string; version: string | null; enabled?: boolean }
  /**
   * What a flow held and asked for before its permissions were granted (src/os/flow-permissions.ts): put back exactly — a version's
   * restore keeps the permissions a flow has now, so a grant is taken back here. Taking rights away is the safe way round.
   */
  | { kind: "flow-grants"; pageId: number; permissions: unknown; requested: unknown }
  /** A lambda as it was stored before (null: it wasn't — a new one, or a built-in as Zeff ships it). */
  | { kind: "lambda"; name: string; before: { manifest: string; files: string; builtin: number; held: number } | null }
  /** A plugin folder as it was kept before (plugin-versions.ts; null: it wasn't there — Undo takes it away). */
  | { kind: "plugin"; id: string; version: number | null };
type Scope = { before: Map<number, Raw>; made: Set<number>; extra: Map<string, UndoExtra> };

const scope = new AsyncLocalStorage<Scope>();
const MAX_PAGES = 500;
const MAX_ENTRIES = 40;
const KEEP_DAYS = 30;
/** How long a held entry is kept at most after its last change, kept or not. */
const HOLD_DAYS = 180;

export type UndoEntry = { id: number; at: string; label: string; actor: "you" | "ai" | "source"; pages: number; undoable: boolean; undone: boolean; /** Kept until undone or let go (a change on trial). */ held: boolean };

/** Where an action's entry goes. */
export type UndoOpts = {
  /** An earlier entry this action's changes join: one Undo takes both back (a change on trial, steered). Undone, gone or too big: an entry of its own. */
  into?: number;
  /** Kept beyond the history's last 40 entries and 30 days, until it is undone or let go (releaseUndo): a change on trial. */
  hold?: boolean;
};

type Data = { rows: Raw[]; made: number[]; extra?: UndoExtra[] };

/** (each account's database once: the column of held entries, added to a history kept before there was one) */
const withHeld = new WeakSet<object>();

function table() {
  const sqlite = getSqlite();
  sqlite.exec("create table if not exists ws_undo (id integer primary key autoincrement, at text not null, label text not null, actor text not null, pages integer not null, data text, undone integer not null default 0, held integer not null default 0)");
  if (!withHeld.has(sqlite)) {
    if (!(sqlite.prepare("pragma table_info(ws_undo)").all() as { name: string }[]).some((c) => c.name === "held")) sqlite.exec("alter table ws_undo add column held integer not null default 0");
    withHeld.add(sqlite);
  }
  return sqlite;
}

/** The store says: these pages are about to be changed (or removed) - their state now is what Undo restores. */
export function touch(...ids: number[]): void {
  const s = scope.getStore();
  if (!s) return;
  for (const id of ids) {
    if (s.before.has(id) || s.made.has(id) || s.before.size > MAX_PAGES) continue;
    const row = getSqlite().prepare("select * from ws_pages where id = ?").get(id) as Raw | undefined;
    if (row) s.before.set(id, row);
  }
}

/** The store says: this page was just made. */
export function made(id: number): void {
  scope.getStore()?.made.add(id);
}

/** Whether an action that can be undone is running (its changes are journaled). */
export const inJournal = (): boolean => !!scope.getStore();

/** Another store says: this (not a page) is about to change - how to put it back. Only the first per `key` in an action counts. */
export function rememberUndo(key: string, extra: UndoExtra): void {
  const s = scope.getStore();
  if (!s || s.extra.has(key) || s.extra.size > MAX_PAGES) return;
  s.extra.set(key, extra);
}

type Actor = UndoEntry["actor"];

/**
 * `fn` runs as one action that can be undone - what it returns (a promise too) comes back as it is. A failed action may have changed things
 * before it failed: those are kept as well. Inside another such action it belongs to that one.
 */
export function journaled<T>(label: string, fn: () => T, actor: Actor = "you", onSaved?: (undoId: number | null) => void, opts: UndoOpts = {}): T {
  if (scope.getStore()) return withCause(label, fn);
  const s: Scope = { before: new Map(), made: new Set(), extra: new Map() };
  const done = () => {
    save(s, label, actor, opts);
    onSaved?.(lastSaved.get(s) ?? null);
  };
  let out: T;
  try {
    out = scope.run(s, () => withCause(label, fn));
  } catch (e) {
    done();
    throw e;
  }
  if (out && typeof (out as { then?: unknown }).then === "function") return (out as unknown as Promise<unknown>).finally(done) as T;
  done();
  return out;
}

/**
 * The same, for an action you wait for: the entry's id comes back with the result (null: it changed nothing, was too big, or ran inside
 * another). With `into` an earlier entry it is that entry's id when it joined it.
 */
export async function undoable<T>(label: string, fn: () => Promise<T> | T, actor: Actor = "you", opts: UndoOpts = {}): Promise<{ value: T; undoId: number | null }> {
  let undoId: number | null = null;
  const value = await journaled(label, fn, actor, (id) => (undoId = id), opts);
  return { value, undoId };
}

const lastSaved = new WeakMap<Scope, number>();

function save(s: Scope, label: string, actor: Actor, opts: UndoOpts = {}): void {
  const pages = s.before.size + s.made.size + s.extra.size;
  if (!pages) return;
  try {
    const sqlite = table();
    const big = s.before.size > MAX_PAGES || pages > MAX_PAGES;
    const data: Data = { rows: [...s.before.values()], made: [...s.made], extra: [...s.extra.values()] };
    const now = new Date().toISOString();
    const hold = opts.hold && !big ? 1 : 0;
    const into = opts.into && !big ? joined(opts.into, data) : null;
    if (into) {
      // (its time is now: what was changed in it since counts as newer only after this)
      sqlite.prepare("update ws_undo set at = ?, pages = ?, data = ?, held = case when ? = 1 then 1 else held end where id = ?").run(now, into.pages, JSON.stringify(into.data), hold, opts.into);
      lastSaved.set(s, opts.into!);
    } else {
      const r = sqlite.prepare("insert into ws_undo (at, label, actor, pages, data, held) values (?, ?, ?, ?, ?, ?)").run(now, label.slice(0, 160), actor, pages, big ? null : JSON.stringify(data), hold);
      lastSaved.set(s, Number(r.lastInsertRowid));
    }
    // The last 40 of 30 days — a held one isn't counted among them and stays, until it is undone, let go, or HOLD_DAYS old.
    sqlite
      .prepare("delete from ws_undo where (held = 0 and (at < ? or id not in (select id from ws_undo where held = 0 order by id desc limit ?))) or at < ?")
      .run(new Date(Date.now() - KEEP_DAYS * 86400000).toISOString(), MAX_ENTRIES, new Date(Date.now() - HOLD_DAYS * 86400000).toISOString());
  } catch {
    // The journal never stops an action.
  }
}

/**
 * An earlier entry with an action's changes added: its states before stay (they are the older ones), the pages first touched now are
 * added, what either made is trashed, what changed beside the pages is put back newest first. Null: it can't take them (undone, gone,
 * too big already, or then).
 */
function joined(id: number, next: Data): { pages: number; data: Data } | null {
  const row = table().prepare("select data, undone from ws_undo where id = ?").get(id) as { data: string | null; undone: number } | undefined;
  if (!row?.data || row.undone) return null;
  const old = JSON.parse(row.data) as Data;
  const known = new Set([...old.rows.map((r) => r.id), ...old.made]);
  const data: Data = { rows: [...old.rows, ...next.rows.filter((r) => !known.has(r.id))], made: [...new Set([...old.made, ...next.made])], extra: [...(old.extra ?? []), ...(next.extra ?? [])] };
  const pages = data.rows.length + data.made.length + (data.extra?.length ?? 0);
  return pages > MAX_PAGES ? null : { pages, data };
}

/** An entry held (a fix kept as a patch, src/rsi/patches.ts): kept beyond the history's 40 entries and 30 days, as one on trial. False: it isn't there or was undone. */
export function holdUndo(id: number): boolean {
  return Number(table().prepare("update ws_undo set held = 1 where id = ? and undone = 0 and data is not null").run(id).changes) > 0;
}

/** Whether an entry can still be undone: there, kept whole, not undone yet. */
export function undoOpen(id: number): boolean {
  const r = table().prepare("select undone, data is not null as kept from ws_undo where id = ?").get(id) as { undone: number; kept: number } | undefined;
  return !!r && !r.undone && !!r.kept;
}

/** A held entry let go (the change on trial is kept): from now on it goes as every entry does. False: it wasn't held. */
export function releaseUndo(id: number): boolean {
  return Number(table().prepare("update ws_undo set held = 0 where id = ? and held = 1").run(id).changes) > 0;
}

export function undoEntries(limit = 40): UndoEntry[] {
  return (table().prepare("select id, at, label, actor, pages, data is not null as undoable, undone, held from ws_undo order by id desc limit ?").all(limit) as { id: number; at: string; label: string; actor: "you" | "ai" | "source"; pages: number; undoable: number; undone: number; held: number }[]).map((r) => ({ ...r, undoable: !!r.undoable, undone: !!r.undone, held: !!r.held }));
}

/** How many of an entry's pages were changed again since (their edit time is after the action). */
export function undoPreview(id: number): { pages: number; newerEdits: number } {
  const row = table().prepare("select at, pages, data from ws_undo where id = ?").get(id) as { at: string; pages: number; data: string | null } | undefined;
  if (!row?.data) return { pages: row?.pages ?? 0, newerEdits: 0 };
  const data = JSON.parse(row.data) as { rows: Raw[]; made: number[] };
  const ids = [...data.rows.map((r) => r.id), ...data.made];
  const after = (ids.length ? table().prepare(`select count(*) n from ws_pages where id in (${ids.map(() => "?").join(",")}) and updated_at > ?`).get(...ids, row.at) : { n: 0 }) as { n: number };
  return { pages: ids.length, newerEdits: after.n };
}

/** An action undone: its pages as they were, the ones it made in the trash. Throws when the entry can't be undone (too big, undone before). */
export async function undo(id: number): Promise<{ restored: number; trashed: number }> {
  const row = table().prepare("select data, undone from ws_undo where id = ?").get(id) as { data: string | null; undone: number } | undefined;
  if (!row) throw new Error("That change is no longer in the history.");
  if (!row.data) throw new Error("That action touched too many pages to be kept — it can't be undone.");
  if (row.undone) throw new Error("That change was undone already.");
  const data = JSON.parse(row.data) as { rows: Raw[]; made: number[]; extra?: UndoExtra[] };
  const { restoreRaw } = await import("./store");
  const out = restoreRaw(data.rows, data.made);
  // What changed beside the pages, put back newest first; one that can't be put back doesn't stop the others.
  const failed: string[] = [];
  for (const x of [...(data.extra ?? [])].reverse()) {
    try {
      await undoExtra(x);
    } catch (e) {
      failed.push(e instanceof Error ? e.message : String(e));
    }
  }
  table().prepare("update ws_undo set undone = 1, held = 0 where id = ?").run(id);
  if (failed.length) throw new Error(`Undone, except: ${failed.join("; ")}`);
  return { ...out, restored: out.restored + (data.extra?.length ?? 0) };
}

/** One change beside the pages put back. */
async function undoExtra(x: UndoExtra): Promise<void> {
  switch (x.kind) {
    case "flow-grants": {
      const { getFlow, saveFlow } = await import("./flows/store");
      const cur = getFlow(x.pageId);
      if (!cur) throw new Error("That flow is gone.");
      saveFlow(x.pageId, { ...cur, permissions: x.permissions ?? {}, requested: x.requested ?? undefined });
      return;
    }
    case "part":
      await (await import("./part-restore")).restorePart(x.version);
      return;
    case "function":
      (await import("@/plugins/notebook/function-source")).saveFunctionSource(x.plugin, x.name, x.code);
      return;
    case "block": {
      const b = await import("./block-store");
      if (x.def) b.saveBlock(x.def, { source: "restore", note: "undone" });
      else await b.deleteBlock(x.name);
      return;
    }
    case "mod": {
      const store = await import("@/lib/mods/store");
      if (x.version === null) store.removeMod(x.id);
      else {
        store.restoreModVersion(x.id, x.version);
        const b = await (await import("@/lib/mods/build")).buildMod(x.id);
        // (On again only when it was on before the change, and it still builds.)
        if (x.enabled && b.ok) store.setModState(x.id, { enabled: true, disabledReason: undefined });
      }
      (await import("@/lib/mods/server")).loadMods(true);
      return;
    }
    case "lambda":
      (await import("./lambdas/store")).putStoredLambda(x.name, x.before);
      return;
    case "plugin":
      (await import("./plugin-versions")).putPluginVersion(x.id, x.version, "undo");
      return;
  }
}
