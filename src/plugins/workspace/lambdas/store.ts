import fs from "node:fs";
import path from "node:path";
import { getSqlite } from "@/db";
import { emitChange } from "@/lib/events";
import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import { rememberUndo } from "../undo";
import { normalizeFiles, normalizeManifest, type Lambda, type LambdaManifest } from "./types";

/**
 * Where lambdas are kept. Zeff's own (a plugin's: the lookups' sources) are folders in the code — `<dir>/<name>/lambda.json` and its
 * files — that a plugin names through the `workspace.lambdas` point; yours are in the database, and so is a built-in you changed (it
 * wins over Zeff's until you reset it). Server only.
 */

/** Plugins bring built-in lambdas: folders (relative to the checkout) holding one lambda each. */
export const builtinLambdasPoint = extensionPoint<{ dir: string }>("workspace.lambdas");

const ready = new WeakSet<object>();

function db() {
  const d = getSqlite();
  if (ready.has(d)) return d;
  d.exec("create table if not exists ws_lambdas (name text primary key, manifest text not null, files text not null, builtin integer not null default 0, updated_at text not null)");
  // (held: written by the AI and not switched on yet — a column that came later)
  if (!(d.prepare("pragma table_info(ws_lambdas)").all() as { name: string }[]).some((c) => c.name === "held")) d.exec("alter table ws_lambdas add column held integer not null default 0");
  d.exec("create table if not exists ws_lambda_versions (id integer primary key autoincrement, name text not null, at text not null, by text not null default '', manifest text not null, files text not null)");
  d.exec("create index if not exists ws_lambda_versions_name on ws_lambda_versions (name, id)");
  ready.add(d);
  return d;
}

/** How many earlier states of a lambda are kept. */
const KEEP_VERSIONS = 30;

let cache: { at: number; from: string; list: Map<string, Lambda> } | null = null;

function readFolder(folder: string): Lambda | null {
  try {
    const manifest = normalizeManifest(JSON.parse(fs.readFileSync(path.join(folder, "lambda.json"), "utf8")));
    const files: Record<string, string> = {};
    for (const f of fs.readdirSync(folder)) if (f !== "lambda.json" && /\.(mjs|js|json|txt|md)$/.test(f)) files[f] = fs.readFileSync(path.join(folder, f), "utf8");
    // (What a plugin's lambdas share, beside them as _lib.mjs: each gets it as its lib.mjs.)
    const shared = path.join(folder, "..", "_lib.mjs");
    if (!files["lib.mjs"] && fs.existsSync(shared)) files["lib.mjs"] = fs.readFileSync(shared, "utf8");
    return { manifest, files: normalizeFiles(files), builtin: true, changed: false, updatedAt: null };
  } catch (e) {
    console.error(`[lambdas] ${folder}: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * A folder's files as they are now (names, sizes, times) — what says whether it must be read again. Looked at, not read: reading every
 * plugin's every file each few seconds held the server for seconds.
 */
function folderSign(folder: string): string {
  const parts: string[] = [];
  for (const f of fs.readdirSync(folder)) {
    if (f !== "lambda.json" && !/\.(mjs|js|json|txt|md)$/.test(f)) continue;
    const s = fs.statSync(path.join(folder, f));
    parts.push(`${f}:${s.size}:${s.mtimeMs}`);
  }
  const shared = path.join(folder, "..", "_lib.mjs");
  if (fs.existsSync(shared)) {
    const s = fs.statSync(shared);
    parts.push(`_lib:${s.size}:${s.mtimeMs}`);
  }
  return parts.join("|");
}
const folders = new Map<string, { sign: string; lambda: Lambda | null }>();

/** Zeff's own lambdas (the installed plugins'), as they come — a folder read again only when its files changed. */
export function builtinLambdas(): Map<string, Lambda> {
  // (kept 5 s — or until a plugin that brings lambdas comes or goes: its lambdas there at once)
  const points = builtinLambdasPoint.list();
  const from = points.map((c) => `${c.plugin}=${c.impl.dir}`).join("|");
  if (cache && cache.from === from && Date.now() - cache.at < 5000) return cache.list;
  const list = new Map<string, Lambda>();
  for (const c of points) {
    // (a built-in plugin's folder is relative to the checkout; an external plugin's is where its plugin is — absolute)
    const dir = path.resolve(process.cwd(), c.impl.dir);
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, "lambda.json")));
    } catch {
      continue;
    }
    for (const n of names) {
      const folder = path.join(dir, n);
      let sign = "";
      try {
        sign = folderSign(folder);
      } catch {
        // (gone meanwhile: read as before — it says what's wrong)
      }
      let kept = folders.get(folder);
      if (!kept || !sign || kept.sign !== sign) {
        kept = { sign, lambda: readFolder(folder) };
        folders.set(folder, kept);
      }
      if (kept.lambda) list.set(kept.lambda.manifest.name, { ...kept.lambda, plugin: c.plugin });
    }
  }
  cache = { at: Date.now(), from, list };
  return list;
}

type Row = { name: string; manifest: string; files: string; builtin: number; updated_at: string; held?: number };
/** A lambda as it is stored — what Undo and a version put back. */
export type StoredLambda = { manifest: string; files: string; builtin: number; held: number };

const fromRow = (r: Row): Lambda | null => {
  try {
    return { manifest: normalizeManifest({ ...JSON.parse(r.manifest), name: r.name }), files: normalizeFiles(JSON.parse(r.files)), builtin: !!r.builtin, changed: !!r.builtin, updatedAt: r.updated_at, ...(r.held ? { held: true } : {}) };
  } catch {
    return null;
  }
};

const stored = (name: string): StoredLambda | null => {
  const r = db().prepare("select manifest, files, builtin, held from ws_lambdas where name = ?").get(name) as StoredLambda | undefined;
  return r ?? null;
};

/** Before a stored lambda changes: its state now kept as a version (the newest 30), and named to Undo (the first per action counts). */
function keep(name: string, by: string): void {
  const before = stored(name);
  rememberUndo(`lambda:${name}`, { kind: "lambda", name, before });
  if (!before) return;
  const d = db();
  d.prepare("insert into ws_lambda_versions (name, at, by, manifest, files) values (?, ?, ?, ?, ?)").run(name, new Date().toISOString(), by, before.manifest, before.files);
  d.prepare("delete from ws_lambda_versions where name = ? and id not in (select id from ws_lambda_versions where name = ? order by id desc limit ?)").run(name, name, KEEP_VERSIONS);
}

/** Every lambda: Zeff's (or your change of one) and yours. */
export function listLambdas(): Lambda[] {
  const out = new Map(builtinLambdas());
  for (const r of db().prepare("select * from ws_lambdas order by name").all() as Row[]) {
    const l = fromRow(r);
    // (A change of a built-in whose plugin is gone stays stored, but isn't there.)
    // (a built-in you changed stays its plugin's: its secrets still come from there)
    if (l && (!l.builtin || out.has(l.manifest.name))) out.set(l.manifest.name, l.builtin ? { ...l, plugin: out.get(l.manifest.name)?.plugin } : l);
  }
  return [...out.values()].sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.manifest.name.localeCompare(b.manifest.name));
}

/** One lambda by its name — as listLambdas has it, without reading all of them (each run asks this). */
export function getLambda(name: string): Lambda | null {
  const builtin = builtinLambdas().get(name) ?? null;
  const r = db().prepare("select * from ws_lambdas where name = ?").get(name) as Row | undefined;
  const l = r ? fromRow(r) : null;
  if (l && l.manifest.name === name && (!l.builtin || builtin)) return l.builtin ? { ...l, plugin: builtin?.plugin } : l;
  return builtin;
}

/**
 * A lambda saved: a new one of yours, a change of yours, or a change of a built-in (kept beside Zeff's). What it was before is kept as
 * a version and can be undone. Saved by the AI (`by: "ai"`) it is held: kept and shown, but nothing runs it until you switch it on
 * (setLambdaHeld) — what code makes is inert until you say so.
 */
export function saveLambda(raw: { manifest: unknown; files: unknown; previous?: string }, opts: { by?: "you" | "ai" } = {}): Lambda {
  const manifest: LambdaManifest = normalizeManifest(raw.manifest);
  const files = normalizeFiles(raw.files);
  const builtin = builtinLambdas().has(manifest.name);
  const by = opts.by ?? "you";
  const prev = raw.previous?.trim();
  if (prev && prev !== manifest.name) {
    if (builtinLambdas().has(prev)) throw new Error("A built-in lambda keeps its name — duplicate it to have one of another name.");
    if (getLambda(manifest.name)) throw new Error(`There is a lambda “${manifest.name}” already.`);
    keep(prev, by);
    db().prepare("delete from ws_lambdas where name = ?").run(prev);
  }
  keep(manifest.name, by);
  db()
    .prepare("insert into ws_lambdas (name, manifest, files, builtin, updated_at, held) values (?, ?, ?, ?, ?, ?) on conflict(name) do update set manifest = excluded.manifest, files = excluded.files, builtin = excluded.builtin, updated_at = excluded.updated_at, held = excluded.held")
    .run(manifest.name, JSON.stringify(manifest), JSON.stringify(files), builtin ? 1 : 0, new Date().toISOString(), by === "ai" ? 1 : 0);
  emitChange("workspace");
  return getLambda(manifest.name)!;
}

/** A new lambda of yours (the name must be free). */
export function createLambda(raw: { manifest: unknown; files: unknown }, opts: { by?: "you" | "ai" } = {}): Lambda {
  const m = normalizeManifest(raw.manifest);
  if (getLambda(m.name)) throw new Error(`There is a lambda “${m.name}” already.`);
  return saveLambda(raw, opts);
}

/** Yours deleted; a changed built-in back to Zeff's. (What it was is kept as a version, and can be undone.) */
export function deleteLambda(name: string, opts: { by?: "you" | "ai" } = {}): void {
  keep(name, opts.by ?? "you");
  db().prepare("delete from ws_lambdas where name = ?").run(name);
  emitChange("workspace");
}

/** A lambda the AI wrote switched on (it runs from now on) — or off again. Only a stored one can be held. */
export function setLambdaHeld(name: string, held: boolean): boolean {
  const n = db().prepare("update ws_lambdas set held = ? where name = ?").run(held ? 1 : 0, name).changes;
  if (n) emitChange("workspace");
  return n > 0;
}

/** Undo, a version brought back: the stored state as it was — none: it wasn't stored (a built-in as Zeff ships it, or not there at all). */
export function putStoredLambda(name: string, state: StoredLambda | null): void {
  // (inside an action that can be undone — a fix switched off or on: the state now is what its Undo puts back)
  rememberUndo(`lambda:${name}`, { kind: "lambda", name, before: stored(name) });
  if (!state) db().prepare("delete from ws_lambdas where name = ?").run(name);
  else
    db()
      .prepare("insert into ws_lambdas (name, manifest, files, builtin, updated_at, held) values (?, ?, ?, ?, ?, ?) on conflict(name) do update set manifest = excluded.manifest, files = excluded.files, builtin = excluded.builtin, updated_at = excluded.updated_at, held = excluded.held")
      .run(name, state.manifest, state.files, state.builtin ? 1 : 0, new Date().toISOString(), state.held ? 1 : 0);
  emitChange("workspace");
}

export type LambdaVersion = { id: number; name: string; at: string; by: string; size: number };

/** A lambda's earlier states, newest first. */
export function lambdaVersions(name: string): LambdaVersion[] {
  return db().prepare("select id, name, at, by, length(files) as size from ws_lambda_versions where name = ? order by id desc").all(name) as LambdaVersion[];
}

/** One earlier state whole: its manifest and files. */
export function lambdaVersion(id: number): { name: string; at: string; manifest: LambdaManifest; files: Record<string, string> } | null {
  const r = db().prepare("select name, at, manifest, files from ws_lambda_versions where id = ?").get(id) as { name: string; at: string; manifest: string; files: string } | undefined;
  if (!r) return null;
  try {
    return { name: r.name, at: r.at, manifest: normalizeManifest({ ...JSON.parse(r.manifest), name: r.name }), files: normalizeFiles(JSON.parse(r.files)) };
  } catch {
    return null;
  }
}

/** An earlier state put back (what it is now is kept as a version in turn). By the AI it is held, like any change of the AI's. */
export function restoreLambdaVersion(id: number, opts: { by?: "you" | "ai" } = {}): Lambda {
  const v = lambdaVersion(id);
  if (!v) throw new Error("That version is no longer kept.");
  return saveLambda({ manifest: v.manifest, files: v.files }, opts);
}
