import fs from "node:fs";
import path from "node:path";
import { API_VERSION } from "@/lib/ext/manifest";
import { checkPluginFolder } from "@/lib/ext/check";
import { isEnabled, pluginsRoot, scanPlugins } from "@/lib/ext/registry";
import { slugify } from "@/lib/slug";
import { getLambda } from "./lambdas/store";
import { lambdaReach } from "./mcp-lambdas";
import { packagePermissions } from "./package-life";
import { exportPackage } from "./packages";
import { getPage } from "./store";

/**
 * An app of the Workspace — a page and what is below it — wrapped as a plugin: a folder in Zeff's plugins folder holding its package
 * (app.json: pages, databases, views, flows with what they ask for) and the functions of yours it calls (lambdas/), with a manifest and
 * a README that says what it is and what it asks for. Checked as a plugin folder is; saved again it is the same plugin, one version
 * up, and the version before is kept beside it (.versions/). A new one comes switched off: nothing of it runs or is offered until you
 * switch it on under Menu → Plugins. Server only.
 */
export type AppPlugin = {
  id: string;
  dir: string;
  version: string;
  isNew: boolean;
  /** Whether it is switched on in this account (a new one never is). */
  enabled: boolean;
  /** The functions of yours that went into it. */
  lambdas: string[];
  /** What it asks to be allowed once it is switched on: its flows' permissions, what its functions reach. */
  asks: string[];
  warnings: string[];
};

const KEEP_VERSIONS = 10;

/** The lambdas a package's flows and views call by a written-out name. */
export function lambdasNamedIn(pkg: unknown): string[] {
  const names = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      // (a view's <data lambda="…">, a lookup field's source)
      for (const m of v.matchAll(/\blambda=(?:"([a-z][a-z0-9_.-]*)"|'([a-z][a-z0-9_.-]*)'|([a-z][a-z0-9_.-]*))/g)) names.add(m[1] ?? m[2] ?? m[3]);
      return;
    }
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return void v.forEach(walk);
    const o = v as Record<string, unknown>;
    if ((o.action === "lambda.invoke" || o.action === "driver.call") && o.input && typeof o.input === "object") {
      const n = (o.input as { name?: unknown }).name;
      if (typeof n === "string" && /^[a-z][a-z0-9_.-]*$/.test(n)) names.add(n);
    }
    for (const x of Object.values(o)) walk(x);
  };
  walk(pkg);
  return [...names].sort();
}

function copyDir(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

export function appAsPlugin(pageId: number, opts: { includeRows?: boolean; description?: string } = {}): AppPlugin {
  const p = getPage(Number(pageId));
  if (!p) throw new Error("No such page.");
  const name = (p.title || "Untitled").slice(0, 60);
  const id = `app-${slugify(name) || p.id}`;
  const dir = path.join(pluginsRoot(), id);
  let had: Record<string, unknown> | null = null;
  try {
    had = JSON.parse(fs.readFileSync(path.join(dir, "zeff-plugin.json"), "utf8")) as Record<string, unknown>;
  } catch {
    had = null;
  }
  const [a, b, c] = String(had?.version ?? "1.0.0").split(".").map((x) => Number(x) || 0);
  const version = had ? `${a}.${b}.${c + 1}` : "1.0.0";
  // The package knows itself by the plugin's id and version: installed from the plugin it is remembered, and a later version updates it in place.
  const pkg = { ...exportPackage(p.id, { name, icon: p.icon || undefined, includeRows: !!opts.includeRows, ...(opts.description ? { description: opts.description } : {}) }), id, version };

  // The functions it calls: yours go into the plugin (a plugin's own stay with their plugin — named in the README as what it needs).
  const own: { name: string; manifest: object; files: Record<string, string>; reach: string[] }[] = [];
  const foreign: string[] = [];
  const missing: string[] = [];
  for (const n of lambdasNamedIn(pkg)) {
    const l = getLambda(n);
    if (!l) missing.push(n);
    else if (l.builtin && !l.changed) foreign.push(`${n} (${l.plugin ?? "a plugin"})`);
    else own.push({ name: n, manifest: l.manifest, files: l.files, reach: lambdaReach(l.manifest) });
  }
  const perms = packagePermissions(pkg);
  const asks = [...perms.flows.map((x) => `flow ${x}`), ...perms.routines.map((x) => `routine ${x}`), ...perms.widgets, ...own.filter((l) => l.reach.length).map((l) => `function ${l.name}: ${l.reach.join("; ")}`)];
  const description = String(opts.description || had?.description || `The app “${name}” from the Workspace: its pages, databases, views and flows${own.length ? `, and ${own.length === 1 ? "its function" : `its ${own.length} functions`}` : ""}.`).slice(0, 300);
  const manifest = {
    ...(had ?? {}),
    id,
    name,
    version,
    description,
    ...(p.icon ? { icon: p.icon } : {}),
    apiVersion: API_VERSION,
    permissions: Array.isArray(had?.permissions) ? had.permissions : [],
    contributes: { ...((had?.contributes as Record<string, unknown> | undefined) ?? {}), workspacePackages: ["app.json"], ...(own.length ? { lambdas: "lambdas" } : {}) },
  };
  if (!own.length) delete (manifest.contributes as Record<string, unknown>).lambdas;
  const readme = [
    `# ${name}`,
    "",
    description,
    "",
    `Version ${version} — made from the Workspace app “${name}” on ${new Date().toISOString().slice(0, 10)}.`,
    "",
    "## What is in it",
    "",
    ...pkg.items.map((i) => `- ${i.kind === "database" ? "Database" : i.flow ? "Flow" : i.routine ? "Routine" : "Page"}: ${i.title || "Untitled"}`),
    ...(own.length ? ["", "## Functions", "", ...own.map((l) => `- \`${l.name}\` — ${(l.manifest as { what?: string }).what || ""}${l.reach.length ? ` (may reach: ${l.reach.join("; ")})` : ""}`)] : []),
    "",
    "## What it asks for",
    "",
    ...(asks.length ? asks.map((x) => `- ${x}`) : ["Nothing: it reads and writes only its own pages."]),
    ...(foreign.length ? ["", "## What it needs", "", ...foreign.map((x) => `- the function ${x}`)] : []),
    "",
    "Switched on under Menu → Plugins, its app is offered under New → templates. It is switched off until then.",
    "",
  ].join("\n");

  // What was there is moved aside while the new one is written and checked in its place: one that doesn't pass is not kept — the
  // plugin stays as it was (as meta.ts savePlugin does it).
  const bak = `${dir}.bak`;
  fs.rmSync(bak, { recursive: true, force: true });
  if (had) fs.renameSync(dir, bak);
  const restore = () => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (had) fs.renameSync(bak, dir);
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "zeff-plugin.json"), JSON.stringify(manifest, null, 2));
    fs.writeFileSync(path.join(dir, "app.json"), JSON.stringify(pkg, null, 2));
    fs.writeFileSync(path.join(dir, "README.md"), readme);
    for (const l of own) {
      const folder = path.join(dir, "lambdas", l.name);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "lambda.json"), JSON.stringify(l.manifest, null, 2));
      for (const [f, code] of Object.entries(l.files)) fs.writeFileSync(path.join(folder, f), code);
    }
    // (what the plugin had beside these — a locale file, an icon someone added — stays)
    if (had) {
      for (const e of fs.readdirSync(bak, { withFileTypes: true })) {
        if (e.name.startsWith(".") || e.name === "lambdas" || fs.existsSync(path.join(dir, e.name))) continue;
        if (e.isDirectory()) copyDir(path.join(bak, e.name), path.join(dir, e.name));
        else fs.copyFileSync(path.join(bak, e.name), path.join(dir, e.name));
      }
    }
    const check = checkPluginFolder(dir);
    if (!check.ok) throw new Error(`The plugin does not pass the check: ${check.errors.join("; ")}`);
    if (had) {
      // The version before, kept beside it — the newest ones. (copyDir leaves the dot folders out: no versions inside a version.)
      const versions = path.join(dir, ".versions");
      if (fs.existsSync(path.join(bak, ".versions"))) copyVersions(path.join(bak, ".versions"), versions);
      const keep = path.join(versions, String(had.version ?? "0.0.0").replace(/[^\w.-]/g, "_"));
      fs.rmSync(keep, { recursive: true, force: true });
      copyDir(bak, keep);
      const kept = fs.readdirSync(versions).map((v) => ({ v, at: fs.statSync(path.join(versions, v)).mtimeMs })).sort((x, y) => y.at - x.at);
      for (const old of kept.slice(KEEP_VERSIONS)) fs.rmSync(path.join(versions, old.v), { recursive: true, force: true });
    }
    fs.rmSync(bak, { recursive: true, force: true });
    scanPlugins(true);
    return { id, dir, version, isNew: !had, enabled: isEnabled(id), lambdas: own.map((l) => l.name), asks, warnings: [...check.warnings, ...missing.map((n) => `It calls a function “${n}” that isn't there.`)] };
  } catch (e) {
    restore();
    throw e;
  }
}

/** The kept versions carried over to the new folder, each as it is. */
function copyVersions(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) if (e.isDirectory()) copyDir(path.join(from, e.name), path.join(to, e.name));
}

/** The versions of a plugin made from an app that are kept beside it, newest first. */
export function appPluginVersions(id: string): string[] {
  const versions = path.join(pluginsRoot(), id, ".versions");
  try {
    return fs.readdirSync(versions).map((v) => ({ v, at: fs.statSync(path.join(versions, v)).mtimeMs })).sort((x, y) => y.at - x.at).map((x) => x.v);
  } catch {
    return [];
  }
}
