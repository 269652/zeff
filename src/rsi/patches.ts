import { getSqlite } from "@/db";
import { getProblem, listProblems, type Problem } from "@/lib/problems";

/**
 * Fixes as patches (the Problems page's Fixes tab, docs/rsi.md "Fixes as patches"): every repair that changed something — 🩹 on one
 * problem, Fix all, Zeff's own on trial — kept as a patch of its own, beside the problems it repairs and the plugin they belong to.
 * A patch is switched off and on again, or removed, whenever you like:
 *
 *   on → off   its undo entry undone INSIDE an action that can be undone itself (os/apps undoable): that new entry holds the state
 *              the fix had made — and is what switching it on undoes. Every toggle is such an entry; the patch keeps the newest one.
 *   remove     switched off for good (when on) and forgotten.
 *
 * The entries a patch stands on are held (holdUndo): kept beyond the history's 40 entries and 30 days. An entry undone elsewhere (the
 * history's Undo) can't be switched back on: the patch says so ("taken back elsewhere") and can only be removed. Server only.
 */

export type PatchState = "on" | "off" | "trial" | "elsewhere";
export type PatchOrigin = "fix" | "fix-all" | "auto";
export type Patch = {
  id: number;
  at: string;
  title: string;
  /** The problems it repairs. */
  problems: number[];
  /** The plugin they belong to (their owner's) — null: not one plugin's (the Workspace's own parts, or several). */
  plugin: string | null;
  origin: PatchOrigin;
  /** on: in effect; off: switched off; trial: in effect, on trial (kept after a quiet week); elsewhere: undone in the history. */
  state: PatchState;
  /** The undo entry that switches it now: the fix's own while it is on, the "switched off" one while it is off. */
  undo: number;
  /** What the AI said it did. */
  reply: string;
  updatedAt: string;
};

type Row = { id: number; at: string; title: string; problems: string; plugin: string | null; origin: string; active: number; undo: number; first_undo: number; reply: string; updated_at: string };

function table() {
  const sqlite = getSqlite();
  sqlite.exec(
    "create table if not exists rsi_patches (id integer primary key autoincrement, at text not null, title text not null, problems text not null, plugin text, origin text not null, active integer not null default 1, undo integer not null, first_undo integer not null unique, reply text not null default '', updated_at text not null)",
  );
  return sqlite;
}

async function apps() {
  return import("@/os/apps");
}

const trialOf = (r: Row): boolean =>
  JSON.parse(r.problems).some((id: number) => {
    const f = getProblem(id)?.fix;
    return !!f?.trial && !f.kept && !f.rolledBack && f.undo === r.first_undo;
  });

async function toPatch(r: Row): Promise<Patch> {
  const { undoOpen } = await apps();
  const open = undoOpen(r.undo);
  const state: PatchState = !open ? "elsewhere" : !r.active ? "off" : trialOf(r) ? "trial" : "on";
  return { id: r.id, at: r.at, title: r.title, problems: JSON.parse(r.problems), plugin: r.plugin, origin: r.origin as PatchOrigin, state, undo: r.undo, reply: r.reply, updatedAt: r.updated_at };
}

/** The plugin a set of problems belongs to: their owner's, when it is one and the same. */
const pluginOf = (ps: Problem[]): string | null => {
  const ids = [...new Set(ps.map((p) => p.owner?.plugin ?? null))];
  return ids.length === 1 ? ids[0] : null;
};

/**
 * A fix that changed something kept as a patch (its undo entry held from now on). Once per undo entry: noted again, the same patch.
 * Answers the patch's number (null: nothing to keep — no change, or its entry can't be undone).
 */
export async function notePatch(p: { undo: number | null; problems: number[]; title: string; origin: PatchOrigin; reply?: string | null; at?: string }): Promise<number | null> {
  if (!p.undo) return null;
  const sqlite = table();
  const had = sqlite.prepare("select id from rsi_patches where first_undo = ?").get(p.undo) as { id: number } | undefined;
  if (had) return had.id;
  const { holdUndo, undoOpen } = await apps();
  if (!undoOpen(p.undo)) return null;
  holdUndo(p.undo);
  const ps = p.problems.map((id) => getProblem(id)).filter((x): x is Problem => !!x);
  const at = p.at ?? new Date().toISOString();
  const r = sqlite
    .prepare("insert into rsi_patches (at, title, problems, plugin, origin, active, undo, first_undo, reply, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)")
    .run(at, p.title.slice(0, 200), JSON.stringify(p.problems), pluginOf(ps), p.origin, p.undo, p.undo, String(p.reply ?? "").slice(0, 4000), new Date().toISOString());
  return Number(r.lastInsertRowid);
}

/** The patches, the newest first (the repairs from before there were patches taken in first: backfillPatches). */
export async function listPatches(): Promise<Patch[]> {
  await backfillPatches();
  const rows = table().prepare("select * from rsi_patches order by id desc").all() as Row[];
  return Promise.all(rows.map(toPatch));
}

export async function getPatch(id: number): Promise<Patch | null> {
  const r = table().prepare("select * from rsi_patches where id = ?").get(id) as Row | undefined;
  return r ? toPatch(r) : null;
}

/** The patch a fix's undo entry started (null: none). */
export function patchOfUndo(undo: number): number | null {
  const r = table().prepare("select id from rsi_patches where first_undo = ?").get(undo) as { id: number } | undefined;
  return r?.id ?? null;
}

/**
 * A patch switched on or off: its entry undone inside an action of its own, which holds the other state — the patch keeps that one.
 * Throws when its entry was undone elsewhere (it can't be switched on again) or the switch couldn't be journaled.
 */
export async function setPatchOn(id: number, on: boolean): Promise<Patch> {
  const sqlite = table();
  const r = sqlite.prepare("select * from rsi_patches where id = ?").get(id) as Row | undefined;
  if (!r) throw new Error("That fix isn't there any more.");
  if (!!r.active === on) return toPatch(r);
  const { undo, undoable, undoOpen, holdUndo } = await apps();
  if (!undoOpen(r.undo)) throw new Error("This fix was taken back in the history — it can't be switched on or off any more, only removed.");
  const { undoId } = await undoable(`${on ? "Fix switched on" : "Fix switched off"}: ${r.title}`.slice(0, 120), () => undo(r.undo), "you", { hold: true });
  if (!undoId) throw new Error("Switching it couldn't be kept — nothing was changed.");
  holdUndo(undoId);
  sqlite.prepare("update rsi_patches set active = ?, undo = ?, updated_at = ? where id = ?").run(on ? 1 : 0, undoId, new Date().toISOString(), id);
  return toPatch(sqlite.prepare("select * from rsi_patches where id = ?").get(id) as Row);
}

/** A patch removed: switched off when it is on (what it changed taken back), its entries let go, and forgotten. */
export async function removePatch(id: number): Promise<void> {
  const sqlite = table();
  const r = sqlite.prepare("select * from rsi_patches where id = ?").get(id) as Row | undefined;
  if (!r) return;
  const { undo, undoOpen, releaseUndo } = await apps();
  if (r.active && undoOpen(r.undo)) await undo(r.undo);
  else releaseUndo(r.undo);
  releaseUndo(r.first_undo);
  sqlite.prepare("delete from rsi_patches where id = ?").run(id);
}

/** A fix on trial rolled back (auto-fix.ts): its patch is gone with it — the change was taken back, the problem waits again. */
export function forgetPatchOfUndo(undo: number): void {
  table().prepare("delete from rsi_patches where first_undo = ? and undo = first_undo").run(undo);
}

/**
 * The repairs from before there were patches, taken in once: every problem whose fix changed something whose entry can still be undone
 * (Fix all's problems share one entry: one patch for them).
 */
export async function backfillPatches(): Promise<number> {
  const byUndo = new Map<number, Problem[]>();
  for (const p of listProblems({ all: true, limit: 500 })) {
    const u = p.fix?.undo;
    if (!u || p.fix?.rolledBack || patchOfUndo(u)) continue;
    byUndo.set(u, [...(byUndo.get(u) ?? []), p]);
  }
  let n = 0;
  for (const [undo, ps] of byUndo) {
    const f = ps[0].fix!;
    const id = await notePatch({ undo, problems: ps.map((p) => p.id), title: ps.length > 1 ? `Repair of ${ps.length} problems` : ps[0].title, origin: ps.length > 1 ? "fix-all" : f.auto ? "auto" : "fix", reply: f.reply, at: f.at });
    if (id) n++;
  }
  return n;
}
