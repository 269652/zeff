import fs from "node:fs";
import path from "node:path";
import { getSqlite } from "@/db";
import { pluginsRoot, scanPlugins } from "@/lib/ext/registry";
import { rememberUndo } from "./undo";

/**
 * The earlier states of a plugin folder (in the plugins folder: one written by plugin.save, the assistant's workspace_save_plugin, or by
 * hand): kept in the database before it is written anew or deleted, so a change can be undone (an Undo entry names the state) and an
 * earlier one brought back — beyond what the AI controls: it has no tool that deletes them. The last KEEP states of each plugin are kept;
 * a folder bigger than MAX_BYTES is not kept (and not changed by the AI then). Server only.
 */

const KEEP = 30;
const MAX_BYTES = 20 * 1024 * 1024;
/** What isn't part of the plugin's own files (installed packages, caches). */
const SKIP = new Set(["node_modules", ".git", ".cache"]);

function table() {
  const db = getSqlite();
  db.exec("create table if not exists ws_plugin_versions (id integer primary key autoincrement, plugin text not null, at text not null, by text not null, files text not null, bytes integer not null)");
  return db;
}

const folderOf = (id: string): string => path.join(pluginsRoot(), id);

/** Every file of a folder, by its path inside it (forward slashes), as base64 — throws when the folder is too big to keep. */
function filesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  let bytes = 0;
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(/*turbopackIgnore: true*/ path.join(dir, rel), { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        const buf = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, r));
        bytes += buf.length;
        if (bytes > MAX_BYTES) throw new Error(`The plugin's folder is over ${MAX_BYTES / 1024 / 1024} MB — too big to keep an earlier state of it, so it isn't changed here.`);
        out[r] = buf.toString("base64");
      }
    }
  };
  walk("");
  return out;
}

/** The folder's state now kept as a version; its id — null when there is no such folder. */
export function keepPluginVersion(id: string, by: string): number | null {
  const dir = folderOf(id);
  if (!fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, "zeff-plugin.json"))) return null;
  const files = filesOf(dir);
  const json = JSON.stringify(files);
  const db = table();
  const r = db.prepare("insert into ws_plugin_versions (plugin, at, by, files, bytes) values (?, ?, ?, ?, ?)").run(id, new Date().toISOString(), by, json, json.length);
  // (the newest KEEP of this plugin stay)
  db.prepare("delete from ws_plugin_versions where plugin = ? and id not in (select id from ws_plugin_versions where plugin = ? order by id desc limit ?)").run(id, id, KEEP);
  return Number(r.lastInsertRowid);
}

export type PluginVersion = { id: number; plugin: string; at: string; by: string; files: number };

/** A plugin's kept states, newest first. */
export function pluginVersions(id: string): PluginVersion[] {
  return (table().prepare("select id, plugin, at, by, files from ws_plugin_versions where plugin = ? order by id desc").all(id) as { id: number; plugin: string; at: string; by: string; files: string }[]).map((r) => ({
    id: r.id,
    plugin: r.plugin,
    at: r.at,
    by: r.by,
    files: Object.keys(JSON.parse(r.files) as object).length,
  }));
}

/** A kept state's files as text (the ones that are text — a picture is named, not shown). */
export function pluginVersionFiles(version: number): { plugin: string; files: Record<string, string | null> } | null {
  const r = table().prepare("select plugin, files from ws_plugin_versions where id = ?").get(version) as { plugin: string; files: string } | undefined;
  if (!r) return null;
  const files: Record<string, string | null> = {};
  for (const [rel, b64] of Object.entries(JSON.parse(r.files) as Record<string, string>)) {
    const buf = Buffer.from(b64, "base64");
    files[rel] = buf.includes(0) ? null : buf.toString("utf8");
  }
  return { plugin: r.plugin, files };
}

/** A plugin folder's files now as text (as pluginVersionFiles gives a kept state's) — null when there is no such plugin, or it is too big. */
export function pluginFilesNow(id: string): Record<string, string | null> | null {
  const dir = folderOf(id);
  if (!fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, "zeff-plugin.json"))) return null;
  try {
    const files: Record<string, string | null> = {};
    for (const [rel, b64] of Object.entries(filesOf(dir))) {
      const buf = Buffer.from(b64, "base64");
      files[rel] = buf.includes(0) ? null : buf.toString("utf8");
    }
    return files;
  } catch {
    return null;
  }
}

/**
 * The plugin folder put back as it was in a kept state — or, version null, taken away (it wasn't there before). What it is now is kept
 * as a version first, so this can be undone in turn.
 */
export function putPluginVersion(id: string, version: number | null, by = "restore"): number | null {
  const dir = folderOf(id);
  const r = version === null ? null : (table().prepare("select plugin, files from ws_plugin_versions where id = ?").get(version) as { plugin: string; files: string } | undefined);
  if (version !== null && (!r || r.plugin !== id)) throw new Error(`The plugin “${id}” has no kept state ${version}.`);
  const kept = fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, "zeff-plugin.json")) ? keepPluginVersion(id, by) : null;
  // (inside an action that can be undone — a fix switched off or on: the folder as it is now is what its Undo puts back)
  rememberUndo(`plugin:${id}`, { kind: "plugin", id, version: kept });
  if (!r) {
    fs.rmSync(/*turbopackIgnore: true*/ dir, { recursive: true, force: true });
    scanPlugins(true);
    return kept;
  }
  // (beside it under a name the plugin scan passes over)
  const tmp = path.join(pluginsRoot(), `_restoring-${id}`);
  fs.rmSync(/*turbopackIgnore: true*/ tmp, { recursive: true, force: true });
  for (const [rel, b64] of Object.entries(JSON.parse(r.files) as Record<string, string>)) {
    const to = path.join(tmp, rel);
    if (!path.resolve(to).startsWith(path.resolve(tmp) + path.sep)) continue;
    fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(to), { recursive: true });
    fs.writeFileSync(/*turbopackIgnore: true*/ to, Buffer.from(b64, "base64"));
  }
  fs.rmSync(/*turbopackIgnore: true*/ dir, { recursive: true, force: true });
  fs.renameSync(/*turbopackIgnore: true*/ tmp, dir);
  scanPlugins(true);
  return kept;
}
