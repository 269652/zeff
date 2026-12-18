import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BASE_DIR } from "@/db/accounts";
import { getPref, setPref } from "@/lib/prefs";
import * as git from "./git";
import { parseManifest } from "./manifest";
import { allPending, applyPlan, dropPending, openConflicts, pending, planFile, savePending, type FilePlan, type PendingMerge } from "./merge3";
import { readPackagesFile } from "./packages-file";
import { isEnabled, pluginsRoot, scanPlugins, setEnabled } from "./registry";
import { checkRelease } from "@/lib/kernel/release";
import { entryFromManifest, parseCatalog, type CatalogEntry } from "./catalog";
import { contentHash } from "./catalog-hash";
import { followScreens, screensIn } from "./screens-follow";

/**
 * Where plugins and apps come from, and newer versions of them: repositories — on GitHub (read through its web API), or any git
 * repository (a folder on this computer such as ../zeff-plugins, file://, ssh, another host — read with git). One repository may hold
 * many — every folder in it with a zeff-plugin.json is one, with its own version. The sources are the ones added here, the ones
 * packages.json names (packages-file.ts) and the repositories installed plugins name in their manifest.
 *
 * An update is merged the way git merges (merge3.ts): what the repository changed since the version installed and what was changed here
 * are put together file by file; where both changed the same lines, the update waits for the person to settle the conflicts (keep mine,
 * take theirs, the AI's merge, their own text) and nothing is written until then. A plugin installed from a source starts switched off,
 * and permissions an update adds are held back until it is switched on again (registry.ts). A private repository needs a token, which the
 * user enters. Server only.
 */

const SOURCES = "ext.sources";
/** The repository's index of its plugins (catalog.ts; generated in the repository by scripts/catalog.mjs). */
export const CATALOG_FILE = "catalog.json";
/** Manifests read one by one when there is no catalog (each is a request). */
const MAX_READ = 120;
const ORIGIN_PREF = (id: string) => `ext.origin:${id}`;
const MAX_FILES = 400;
const MAX_BYTES = 15_000_000;
const MAX_FILE = 5_000_000;
const CACHE_MS = 10 * 60_000;
/** A repository on this computer (a folder, file://): asking it costs no request — kept only briefly, so a commit there shows soon (the bell asks every few minutes). */
const LOCAL_CACHE_MS = 30_000;
const onThisComputer = (url: string): boolean => {
  const u = url.trim();
  return /^file:\/\//i.test(u) || /^\.\.?[\\/]/.test(u) || /^[A-Za-z]:[\\/]/.test(u) || u.startsWith("/");
};

export type Source = { id: string; url: string; branch?: string; token?: string; addedAt: string };
/** What the user sees of a source (never its token). */
export type SourceView = { id: string; url: string; branch?: string; hasToken: boolean; fromManifest?: boolean; fromPackages?: string; git?: boolean; /** Zeff's own repository: always there, not removed. */ builtIn?: boolean };
export type Origin = { url: string; path: string; branch: string; sha: string; version: string; at: string; files: string[]; /** Installed from a signed release: the key (lib/kernel/release.ts) — its updates must be signed too. */ signed?: string };
export type Remote = {
  id: string;
  name: string;
  version: string;
  description: string;
  path: string;
  /** What the marketplace shows of it: its entry in the repository's catalog.json, or (no catalog, or a folder it doesn't name) made from its manifest. */
  listing: CatalogEntry;
};
export type RemoteState = Remote & { installed: string | null; fromHere: boolean; updateAvailable: boolean; enabled: boolean; conflicts: number };
/** A patch to Zeff itself in a source (a folder with zeff-mod.json): installed only signed (lib/mods/feed.ts). */
export type RemoteMod = { id: string; name: string; version: string; description: string; path: string };
export type RemoteModState = RemoteMod & { installed: string | null; fromHere: boolean; updateAvailable: boolean };
/** How the plugins of a source were listed: from its catalog.json (one file), or by reading every manifest; `unlisted`: folders the catalog doesn't name (read one by one — the catalog is out of date). */
export type ListedBy = { catalog: boolean; unlisted: string[] };
export type SourceState = { source: SourceView; branch: string; sha: string; plugins: RemoteState[]; mods?: RemoteModState[]; problems: string[]; error?: string; checkedAt: string; listedBy?: ListedBy };

// ---------------------------------------------------------------------------
// Fetching (one place: tests put a stand-in for GitHub here)
// ---------------------------------------------------------------------------

type Fetcher = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; arrayBuffer: () => Promise<ArrayBuffer> }>;
const g = globalThis as { __zeffSourceFetch?: Fetcher; __zeffSourceCache2?: Map<string, { at: number; state: SourceState }> };
const fetcher = (): Fetcher => g.__zeffSourceFetch ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }) as never);
/** (Tests: a stand-in for the network.) */
export const setSourceFetcher = (f: Fetcher | undefined) => ((g.__zeffSourceFetch = f), cache().clear());
// (2: the states carry their catalog listing — the ones kept by an older version of this file in a running server are not read)
const cache = () => (g.__zeffSourceCache2 ??= new Map());

export function parseGithub(url: string): { owner: string; repo: string } | null {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? { owner: m[1], repo: m[2] } : null;
}

const headers = (token?: string): Record<string, string> => ({ Accept: "application/vnd.github+json", "User-Agent": "Zeff", ...(token ? { Authorization: `Bearer ${token}` } : {}) });

async function getJson(url: string, token?: string): Promise<unknown> {
  const r = await fetcher()(url, { headers: headers(token) });
  if (r.status === 404) throw new Error("Not found — is the address right? A private repository needs a token.");
  if (r.status === 401 || r.status === 403) throw new Error(`GitHub refused (${r.status}) — the token is wrong, or the rate limit is reached (a token raises it).`);
  if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
  return r.json();
}

type Tree = { sha: string; branch: string; files: { path: string; size: number }[] };
type Note = { sha: string; subject: string; at: string; author: string };
/** How a repository is read: its newest commit's files, one file of any commit, what changed between two commits. */
type Backend = {
  tree(): Promise<Tree>;
  /** The files of a commit already known (its last check's) — nothing fetched first. */
  treeAt(sha: string, branch: string): Promise<Tree>;
  file(sha: string, file: string): Promise<Buffer | null>;
  /** Many files at once (in the order asked). */
  files(specs: { sha: string; file: string }[]): Promise<(Buffer | null)[]>;
  notes(from: string | null, to: string, under: string): Promise<Note[]>;
  /** The last commits up to `sha` that touched the folder (its changelog), newest first. */
  history(sha: string, under: string, max: number): Promise<Note[]>;
};

function githubBackend(s: Source): Backend {
  const o = parseGithub(s.url);
  if (!o) throw new Error("Not a repository address (https://github.com/owner/repo, a git address, or a folder).");
  return {
    async tree() {
      const branch = s.branch || String(((await getJson(`https://api.github.com/repos/${o.owner}/${o.repo}`, s.token)) as { default_branch?: string }).default_branch || "main");
      const commit = (await getJson(`https://api.github.com/repos/${o.owner}/${o.repo}/commits/${encodeURIComponent(branch)}`, s.token)) as { sha?: string };
      if (!commit.sha) throw new Error(`No branch “${branch}”.`);
      return this.treeAt(commit.sha, branch);
    },
    async treeAt(sha, branch) {
      const tree = (await getJson(`https://api.github.com/repos/${o.owner}/${o.repo}/git/trees/${sha}?recursive=1`, s.token)) as { tree?: { path: string; type: string; size?: number }[] };
      if (!tree.tree) throw new Error(`No commit ${sha.slice(0, 7)}.`);
      return { sha, branch, files: tree.tree.filter((e) => e.type === "blob").map((e) => ({ path: e.path, size: e.size ?? 0 })) };
    },
    files(specs) {
      // (downloads side by side)
      return pooled(specs, 16, (x) => this.file(x.sha, x.file));
    },
    async file(sha, file) {
      // (raw.githubusercontent.com serves a file of a commit; with a token, a private repository's too)
      const r = await fetcher()(`https://raw.githubusercontent.com/${o.owner}/${o.repo}/${sha}/${file.split("/").map(encodeURIComponent).join("/")}`, { headers: s.token ? { Authorization: `Bearer ${s.token}`, "User-Agent": "Zeff" } : { "User-Agent": "Zeff" } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`Could not read ${file} (${r.status}).`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_FILE) throw new Error(`${file} is too large.`);
      return buf;
    },
    async notes(from, to) {
      if (!from) return [];
      try {
        const c = (await getJson(`https://api.github.com/repos/${o.owner}/${o.repo}/compare/${from}...${to}`, s.token)) as { commits?: { sha: string; commit: { message: string; author?: { date?: string; name?: string } } }[] };
        return (c.commits ?? []).reverse().slice(0, 30).map((x) => ({ sha: x.sha, subject: x.commit.message.split("\n")[0], at: x.commit.author?.date ?? "", author: x.commit.author?.name ?? "" }));
      } catch {
        return [];
      }
    },
    async history(sha, under, max) {
      const c = (await getJson(`https://api.github.com/repos/${o.owner}/${o.repo}/commits?sha=${encodeURIComponent(sha)}&per_page=${max}${under ? `&path=${encodeURIComponent(under)}` : ""}`, s.token)) as { sha: string; commit: { message: string; author?: { date?: string; name?: string } } }[];
      return (Array.isArray(c) ? c : []).slice(0, max).map((x) => ({ sha: x.sha, subject: x.commit.message.split("\n")[0], at: x.commit.author?.date ?? "", author: x.commit.author?.name ?? "" }));
    },
  };
}

function gitBackend(s: Source): Backend {
  let repo: Promise<{ dir: string; branch: string; sha: string }> | null = null;
  const fetched = () => (repo ??= git.fetchRepo(pluginsRoot(), s.url, s.branch, s.token));
  return {
    async tree() {
      const r = await fetched();
      return { sha: r.sha, branch: r.branch, files: await git.listFiles(r.dir, r.sha) };
    },
    async treeAt(sha, branch) {
      return { sha, branch, files: await git.listFiles(git.mirrorDir(pluginsRoot(), s.url), sha) };
    },
    async file(sha, file) {
      const buf = await git.readFile(git.mirrorDir(pluginsRoot(), s.url), sha, file);
      if (buf && buf.length > MAX_FILE) throw new Error(`${file} is too large.`);
      return buf;
    },
    async files(specs) {
      // (one git process for all of them)
      const got = await git.readFiles(git.mirrorDir(pluginsRoot(), s.url), specs);
      const big = got.findIndex((b) => b && b.length > MAX_FILE);
      if (big >= 0) throw new Error(`${specs[big].file} is too large.`);
      return got;
    },
    notes: (from, to, under) => git.commitsBetween(git.mirrorDir(pluginsRoot(), s.url), from, to, under),
    history: async (sha, under, max) => (await fetched(), git.commitsBetween(git.mirrorDir(pluginsRoot(), s.url), null, sha, under, max)),
  };
}

const backendFor = (s: Source): Backend => (git.isGitUrl(s.url) ? gitBackend(s) : githubBackend(s));

// ---------------------------------------------------------------------------
// The sources
// ---------------------------------------------------------------------------

const stored = (): Source[] => getPref<Source[]>(SOURCES, []);
const norm = (url: string) => url.trim().toLowerCase().replace(/[\\/]+$/, "");
/**
 * Whether two addresses are one repository: the same address, or your clone and the repository it came from (git.ts repoIdentity) — a
 * plugin installed from either has its updates from both (the newer one offered).
 */
export const sameRepository = (a: string, b: string): boolean => {
  if (norm(a) === norm(b)) return true;
  const x = git.repoIdentity(a);
  return !!x && x === git.repoIdentity(b);
};

/**
 * Of a plugin offered by two addresses of its repository, which one to take: the higher version — the same one from the address it was
 * installed from (it doesn't move for nothing). True: `a` (version, source address) is to be taken over `b`.
 */
export function betterOffer(pluginId: string, a: { version: string; url: string }, b: { version: string; url: string }): boolean {
  const c = compareVersions(a.version, b.version);
  if (c !== 0) return c > 0;
  const from = origin(pluginId)?.url;
  return !!from && norm(a.url) === norm(from) && norm(b.url) !== norm(from);
}

/** Where an installed plugin came from — kept beside the plugins (shared by every account); an older Zeff kept it in the account. */
export function origin(pluginId: string): Origin | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(pluginsRoot(), ".origin", `${pluginId}.json`), "utf8")) as Origin;
  } catch {
    return getPref<Origin | null>(ORIGIN_PREF(pluginId), null);
  }
}
function setOrigin(pluginId: string, o: Origin): void {
  fs.mkdirSync(path.join(pluginsRoot(), ".origin"), { recursive: true });
  fs.writeFileSync(path.join(pluginsRoot(), ".origin", `${pluginId}.json`), JSON.stringify(o, null, 1));
}

/** The sources: those you added, those packages.json names, and the repositories installed plugins name in their manifest. */
export function listSources(): Source[] {
  const own = stored();
  const seen = new Set(own.map((s) => norm(s.url)));
  const out = [...own];
  const pf = readPackagesFile();
  if (pf && "file" in pf)
    for (const [name, s] of Object.entries(pf.file.sources)) {
      if (seen.has(norm(s.url))) continue;
      seen.add(norm(s.url));
      // (a token for it: the one entered for the same address)
      const token = getPref<Record<string, string>>(`${SOURCES}.tokens`, {})[norm(s.url)];
      out.push({ id: `p:${name}`, url: s.url, ...(s.branch ? { branch: s.branch } : {}), ...(token ? { token } : {}), addedAt: "" });
    }
  for (const p of scanPlugins().plugins) {
    const r = p.manifest.repository;
    if (!r?.url || seen.has(norm(r.url))) continue;
    seen.add(norm(r.url));
    out.push({ id: `m:${p.id}`, url: r.url, ...(r.branch ? { branch: r.branch } : {}), addedAt: "" });
  }
  // Zeff's own plugins repository is always a source (ZEFF_DEFAULT_PLUGIN_SOURCE: another address, or "off"); not while tests stand in for GitHub.
  const def = defaultSource();
  if (def && !g.__zeffSourceFetch && !seen.has(norm(def))) {
    const token = getPref<Record<string, string>>(`${SOURCES}.tokens`, {})[norm(def)];
    out.push({ id: "d:zeff-plugins", url: def, branch: "main", ...(token ? { token } : {}), addedAt: "" });
  }
  return out;
}

/** Zeff's own plugins repository on GitHub — the source every Zeff has. */
export const DEFAULT_PLUGIN_SOURCE = "https://github.com/269652/zeff-plugins";
const defaultSource = (): string | null => {
  const v = process.env.ZEFF_DEFAULT_PLUGIN_SOURCE?.trim();
  if (v === "off" || v === "none") return null;
  // (not in the test runner: tests have their own sources and never reach GitHub)
  if (!v && process.env.NODE_TEST_CONTEXT) return null;
  return v || DEFAULT_PLUGIN_SOURCE;
};

export const viewOf = (s: Source): SourceView => ({
  id: s.id,
  url: s.url,
  ...(s.branch ? { branch: s.branch } : {}),
  hasToken: !!s.token,
  ...(s.id.startsWith("m:") ? { fromManifest: true } : {}),
  ...(s.id.startsWith("p:") ? { fromPackages: s.id.slice(2) } : {}),
  ...(s.id.startsWith("d:") ? { builtIn: true } : {}),
  ...(git.isGitUrl(s.url) ? { git: true } : {}),
});

/** A repository added as a source: on GitHub, any git address, or a folder on this computer. */
export function addSource(url: string, branch?: string, token?: string): Source {
  const raw = String(url ?? "").trim();
  const o = parseGithub(raw);
  if (!o && !git.isGitUrl(raw)) throw new Error("Not a repository address (https://github.com/owner/repo, a git address, or a folder).");
  if (branch && !/^[\w./-]{1,100}$/.test(branch)) throw new Error("That is no branch name.");
  const clean = o ? `https://github.com/${o.owner}/${o.repo}` : raw.replace(/[\\/]+$/, "");
  const all = stored();
  if (listSources().some((s) => norm(s.url) === norm(clean))) throw new Error("That repository is a source already.");
  const s: Source = { id: `s${Date.now().toString(36)}`, url: clean, ...(branch ? { branch } : {}), ...(token?.trim() ? { token: token.trim() } : {}), addedAt: new Date().toISOString() };
  setPref(SOURCES, [...all, s].slice(0, 30));
  return s;
}

/** A token for a source packages.json names (kept in Zeff, never in the file). */
export function setSourceToken(url: string, token: string): void {
  const all = getPref<Record<string, string>>(`${SOURCES}.tokens`, {});
  if (token.trim()) all[norm(url)] = token.trim();
  else delete all[norm(url)];
  setPref(`${SOURCES}.tokens`, all);
  // (a source added here keeps its token with it)
  const own = stored();
  if (own.some((s) => norm(s.url) === norm(url))) setPref(SOURCES, own.map((s) => (norm(s.url) === norm(url) ? { ...s, token: token.trim() || undefined } : s)));
  cache().clear();
}

export function removeSource(id: string): void {
  setPref(SOURCES, stored().filter((s) => s.id !== id));
  cache().delete(id);
}

export const sourceById = (id: string): Source => {
  const s = listSources().find((x) => x.id === id);
  if (!s) throw new Error("There is no such source.");
  return s;
};
/** The source with this address (added, or from packages.json). */
export const sourceByUrl = (url: string): Source | undefined => listSources().find((s) => norm(s.url) === norm(url));

// ---------------------------------------------------------------------------
// What a source has, and how it stands against what is installed
// ---------------------------------------------------------------------------

export const compareVersions = (a: string, b: string): number => {
  const pa = a.split(/[.+-]/).map((x) => Number(x) || 0);
  const pb = b.split(/[.+-]/).map((x) => Number(x) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
};

/** The plugins in a source (each folder with a zeff-plugin.json, up to 4 levels deep), against what is installed. Cached 10 minutes. */
export async function checkSource(id: string, opts: { fresh?: boolean } = {}): Promise<SourceState> {
  const s = sourceById(id);
  const hit = cache().get(id);
  if (!opts.fresh && hit && Date.now() - hit.at < (onThisComputer(s.url) ? LOCAL_CACHE_MS : CACHE_MS)) return withInstalled(hit.state);
  let state: SourceState;
  try {
    const b = backendFor(s);
    const tree = await b.tree();
    const manifests = tree.files.filter((f) => /(^|\/)zeff-plugin\.json$/.test(f.path) && f.path.split("/").length <= 5);
    const plugins: Remote[] = [];
    const problems: string[] = [];
    // The repository's catalog.json first: one file lists them all (catalog.ts). A folder it doesn't name — and every folder of a
    // repository without one — is read from its manifest (up to MAX_READ of them: each is a request).
    const listedBy: ListedBy = { catalog: false, unlisted: [] };
    const listed = new Map<string, CatalogEntry>();
    if (tree.files.some((f) => f.path === CATALOG_FILE)) {
      try {
        const c = parseCatalog(((await b.file(tree.sha, CATALOG_FILE)) ?? Buffer.from("")).toString("utf8"));
        if (!c.ok) problems.push(c.error);
        else {
          listedBy.catalog = true;
          problems.push(...c.problems);
          for (const e of c.plugins) listed.set(e.path, e);
        }
      } catch (e) {
        problems.push(`${CATALOG_FILE}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    let read = 0;
    for (const m of manifests) {
      const dir = m.path.replace(/\/?zeff-plugin\.json$/, "");
      const listing = listed.get(dir);
      if (listing) {
        plugins.push({ id: listing.id, name: listing.name, version: listing.version, description: listing.description, path: dir, listing });
        continue;
      }
      if (listedBy.catalog) listedBy.unlisted.push(dir);
      if (read++ >= MAX_READ) {
        problems.push(`${dir || "(top)"}: not read — more than ${MAX_READ} plugins without a catalog.json (the repository should have one: scripts/catalog.mjs).`);
        continue;
      }
      try {
        const buf = await b.file(tree.sha, m.path);
        const r = parseManifest((buf ?? Buffer.from("")).toString("utf8"));
        if (!r.ok) problems.push(`${dir || "(top)"}: ${r.error}`);
        else plugins.push({ id: r.manifest.id, name: r.manifest.name, version: r.manifest.version, description: r.manifest.description, path: dir, listing: entryFromManifest(r.manifest, dir) });
      } catch (e) {
        problems.push(`${dir || "(top)"}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // Patches to Zeff itself: folders with a zeff-mod.json.
    const mods: RemoteMod[] = [];
    const { normalizeManifest } = await import("@/lib/mods/store");
    for (const m of tree.files.filter((f) => /(^|\/)zeff-mod\.json$/.test(f.path) && f.path.split("/").length <= 5).slice(0, 40)) {
      const dir = m.path.replace(/\/?zeff-mod\.json$/, "");
      try {
        const man = normalizeManifest(JSON.parse(((await b.file(tree.sha, m.path)) ?? Buffer.from("{}")).toString("utf8")));
        mods.push({ id: man.id, name: man.name, version: man.version, description: man.description, path: dir });
      } catch (e) {
        problems.push(`${dir || "(top)"}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    state = { source: viewOf(s), branch: tree.branch, sha: tree.sha, plugins: plugins.map((p) => ({ ...p, installed: null, fromHere: false, updateAvailable: false, enabled: false, conflicts: 0 })), mods: mods.map((m) => ({ ...m, installed: null, fromHere: false, updateAvailable: false })), problems, checkedAt: new Date().toISOString(), listedBy };
  } catch (e) {
    state = { source: viewOf(s), branch: s.branch ?? "", sha: "", plugins: [], problems: [], error: e instanceof Error ? e.message : String(e), checkedAt: new Date().toISOString() };
  }
  cache().set(id, { at: Date.now(), state });
  if (!state.error) keepOnDisk(s, state);
  return withInstalled(state);
}

// The last listing of every source, kept beside the plugins: the marketplace and the header's search show it at once (also after a
// restart) without asking the network; Browse's "Check now" and the half-hourly check renew it.
const diskDir = () => path.join(pluginsRoot(), ".catalog");
const diskFile = (url: string) => path.join(diskDir(), `${crypto.createHash("sha1").update(norm(url)).digest("hex").slice(0, 16)}.json`);
function keepOnDisk(s: Source, state: SourceState): void {
  try {
    fs.mkdirSync(diskDir(), { recursive: true });
    fs.writeFileSync(diskFile(s.url), JSON.stringify(state));
  } catch {
    /* (only a cache) */
  }
}

/** What every source had when it was last checked — no network (a source never checked is left out). */
export function lastKnown(): SourceState[] {
  const out: SourceState[] = [];
  for (const s of listSources()) {
    const hit = cache().get(s.id);
    if (hit && !hit.state.error) {
      out.push(withInstalled(hit.state));
      continue;
    }
    try {
      const st = JSON.parse(fs.readFileSync(diskFile(s.url), "utf8")) as SourceState;
      if (Array.isArray(st.plugins) && st.plugins.every((p) => p.listing)) out.push(withInstalled({ ...st, source: viewOf(s) }));
    } catch {
      /* (never checked) */
    }
  }
  return out;
}

function withInstalled(state: SourceState): SourceState {
  const here = new Map(scanPlugins().plugins.map((p) => [p.id, p]));
  const modsHere = modsInstalled();
  return {
    ...state,
    mods: (state.mods ?? []).map((m) => {
      const inst = modsHere.get(m.id);
      const fromHere = !!inst?.from && sameRepository(inst.from.url, state.source.url) && inst.from.path === m.path;
      return { ...m, installed: inst?.version ?? null, fromHere, updateAvailable: !!inst && fromHere && compareVersions(m.version, inst.version) > 0 };
    }),
    plugins: state.plugins.map((p) => {
      const inst = here.get(p.id);
      const from = origin(p.id);
      // (installed from this repository — under this address, or another of it: your clone and its GitHub)
      // (none recorded — put there by a port or an older Zeff: it counts as Zeff's own plugins repository's, so its updates are offered in the 🔔
      // and by "Update all" too, not only on its card)
      const fromHere = from ? sameRepository(from.url, state.source.url) : !!inst && sameRepository(DEFAULT_PLUGIN_SOURCE, state.source.url);
      const waiting = pending(pluginsRoot(), p.id);
      // (only a higher version number is an update: the same version is none, whatever its files or commits say)
      const candidate = !!inst && compareVersions(p.version, inst.manifest.version) > 0;
      // (the installed folder is byte for byte what the repository has: no update, whatever the version numbers or commits say)
      const sameContent = () => !!inst && !!p.listing.hash && !(waiting && openConflicts(waiting).length) && contentHash(localFiles(path.join(pluginsRoot(), p.id))) === p.listing.hash;
      return {
        ...p,
        installed: inst?.manifest.version ?? null,
        fromHere,
        // (a newer version)
        updateAvailable: candidate && !sameContent(),
        enabled: !!inst && isEnabled(p.id),
        conflicts: waiting ? openConflicts(waiting).length : 0,
      };
    }),
  };
}

/** The mods here, by id: their version and where a patch came from (lib/mods/store.ts — read without loading the mods). */
function modsInstalled(): Map<string, { version: string; from?: { url: string; path: string } }> {
  const out = new Map<string, { version: string; from?: { url: string; path: string } }>();
  try {
    const root = process.env.ZEFF_MODS_DIR ? path.resolve(process.env.ZEFF_MODS_DIR) : path.join(BASE_DIR, "mods"); // (as lib/mods/store.ts modsRoot)
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      try {
        const man = JSON.parse(fs.readFileSync(path.join(root, e.name, "zeff-mod.json"), "utf8")) as { id?: string; version?: string };
        let from: { url: string; path: string } | undefined;
        try {
          from = (JSON.parse(fs.readFileSync(path.join(root, e.name, ".state.json"), "utf8")) as { from?: { url: string; path: string } }).from;
        } catch {
          /* (no state yet) */
        }
        if (man.id === e.name) out.set(e.name, { version: String(man.version ?? "0.1.0"), ...(from ? { from } : {}) });
      } catch {
        /* (not a mod) */
      }
    }
  } catch {
    /* (no mods folder) */
  }
  return out;
}

/**
 * A patch of a source installed or updated (lib/mods/feed.ts): only a signed release — a mod runs with Zeff's own rights, so an unsigned
 * one is never taken from a repository (one written here, by you or the AI, stays as it always was).
 */
export async function installModFromSource(sourceId: string, modId: string): Promise<{ id: string; from: string | null; to: string; problems: string[] }> {
  const s = sourceById(sourceId);
  const b = backendFor(s);
  const state = await checkSource(sourceId, { fresh: true });
  if (state.error) throw new Error(state.error);
  const remote = state.mods?.find((m) => m.id === modId);
  if (!remote) throw new Error(`The source has no patch “${modId}”.`);
  const tree = await b.tree();
  const prefix = remote.path ? `${remote.path}/` : "";
  const list = tree.files.filter((f) => f.path.startsWith(prefix) && safeRel(f.path.slice(prefix.length)));
  if (list.length > MAX_FILES) throw new Error(`The folder has too many files (${list.length}).`);
  if (list.reduce((a, f) => a + f.size, 0) > MAX_BYTES) throw new Error("The folder is too large.");
  const files = new Map<string, Buffer>();
  for (const f of list) files.set(f.path.slice(prefix.length), (await b.file(tree.sha, f.path)) ?? Buffer.from(""));
  const release = checkRelease(files, { id: remote.id, version: remote.version });
  if (release.status !== "signed") throw new Error(`“${modId}” changes Zeff itself, so only a signed release is installed — ${release.status === "bad" ? release.reason : "this one is not signed"}.`);
  const { installFeedMod } = await import("@/lib/mods/feed");
  const r = await installFeedMod(modId, files, { url: s.url, path: remote.path, sha: tree.sha, version: remote.version, key: release.key });
  cache().delete(sourceId);
  return { id: modId, from: r.from, to: remote.version, problems: r.problems };
}

/** Every source checked (each cached): what can be updated, in all. */
export async function checkAll(opts: { fresh?: boolean } = {}): Promise<SourceState[]> {
  return Promise.all(listSources().map((s) => checkSource(s.id, opts)));
}

/** What an update brings: the commits since the version installed that touched the plugin's folder (newest first). */
export async function updateNotes(sourceId: string, pluginId: string): Promise<Note[]> {
  const s = sourceById(sourceId);
  const st = await checkSource(sourceId);
  const p = st.plugins.find((x) => x.id === pluginId);
  if (!p || !st.sha) return [];
  const from = origin(pluginId);
  return backendFor(s).notes(from && norm(from.url) === norm(s.url) ? from.sha : null, st.sha, p.path);
}

// ---------------------------------------------------------------------------
// Install / update one folder — merged with what was changed here
// ---------------------------------------------------------------------------

const safeRel = (rel: string): boolean => !!rel && !rel.split("/").some((x) => x === ".." || x === "" || x.startsWith(".")) && !path.isAbsolute(rel);

export type InstallReport = {
  id: string;
  from: string | null;
  to: string;
  files: number;
  /** Changed here and kept (the update didn't touch them, or both sides were merged). */
  kept: string[];
  /** Merged: changed on both sides without a conflict. */
  merged: string[];
  /** Conflicts waiting for the person — then nothing was written yet. */
  conflicts: string[];
  /** Installed for the first time: switched on with it (what it asks for granted — installing it was the yes). */
  enabled?: boolean;
  /** Its app brought up to date — or set up now (`made`: its name; it was on without it here: plugin-app.ts). */
  app?: { from: string; to: string; changes: number; kept: number; made?: string } | null;
  /** What was checked of the download: its content hash, whether the repository's catalog says the same (null: it names none), the signature's key. */
  verified?: { hash: string; catalog: boolean | null; signed: string | null; files: number; bytes: number };
};

/** The files of the plugin's folder here, by their path in it (none of the dot folders: .versions, .git …). */
function localFiles(dest: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (dir: string, rel: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile()) out.set(r, fs.readFileSync(path.join(dir, e.name)));
    }
  };
  walk(dest, "");
  return out;
}

/**
 * A plugin of a source installed or brought to the source's version, merged with what was changed here: its folder's files at the newest
 * commit (theirs), at the commit installed before (base — when it came from this source) and in the plugins folder (mine), file by file
 * (merge3.ts). Without a conflict the result is written at once — files the old version brought and the new one doesn't go, files made
 * here stay; with conflicts the update waits (pendingMerge) and nothing changes until they are settled (finishMerge). Then its app (a
 * package it brings), when installed and the plugin is on, is updated in place (what you changed there stays).
 */
/**
 * Updates side by side: one plugin's update at a time (a second click on it waits for the first), and what they write — a plugin's folder,
 * its origin, the list of plugins, its app — one after another, while their downloads run at once.
 */
type Turns = { byId: Map<string, Promise<unknown>>; write: Promise<unknown> };
const turns = (): Turns => ((globalThis as { __zeffPluginTurns?: Turns }).__zeffPluginTurns ??= { byId: new Map(), write: Promise.resolve() });
function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const tr = turns();
  const before = key === "write" ? tr.write : (tr.byId.get(key) ?? Promise.resolve());
  // (after the one before, whatever became of it)
  const mine = before.catch(() => {}).then(fn);
  const settled = mine.catch(() => {});
  if (key === "write") tr.write = settled;
  else tr.byId.set(key, settled);
  return mine;
}
/** fn over every item, at most `n` at a time; the answers in the items' order. */
async function pooled<A, B>(items: A[], n: number, fn: (a: A) => Promise<B>): Promise<B[]> {
  const out = new Array<B>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}
/** A source's listing as its last check left it — in memory, else on disk (kept beside the plugins) — without asking the network. */
function keptState(s: Source): SourceState | null {
  const hit = cache().get(s.id);
  if (hit && !hit.state.error && hit.state.sha) return hit.state;
  try {
    const st = JSON.parse(fs.readFileSync(diskFile(s.url), "utf8")) as SourceState;
    return Array.isArray(st.plugins) && st.sha && st.plugins.every((p) => p.listing) ? st : null;
  } catch {
    return null;
  }
}

export function installFromSource(sourceId: string, pluginId: string): Promise<InstallReport> {
  return inTurn(`plugin:${pluginId}`, () => installNow(sourceId, pluginId));
}

async function installNow(sourceId: string, pluginId: string): Promise<InstallReport> {
  const s = sourceById(sourceId);
  const b = backendFor(s);
  const had = scanPlugins(true).plugins.find((p) => p.id === pluginId);
  // One look at the source: its newest commit (one fetch — shared by the updates started together, git.ts fetchRepo). The same commit as
  // its last listing: that listing as it is, no check again (a check and a second fetch took seconds); another: the source checked now.
  const head = await b.tree();
  const kept = keptState(s);
  const state: SourceState = kept && kept.sha === head.sha && kept.plugins.some((p) => p.id === pluginId) ? kept : await checkSource(sourceId, { fresh: true });
  if (state.error) throw new Error(state.error);
  const tree = state.sha === head.sha ? head : await b.treeAt(state.sha, state.branch);
  const remote = state.plugins.find((p) => p.id === pluginId);
  if (!remote) throw new Error(`The source has no plugin “${pluginId}”.`);
  const prefix = remote.path ? `${remote.path}/` : "";
  const files = tree.files.filter((f) => f.path.startsWith(prefix) && safeRel(f.path.slice(prefix.length)));
  if (files.length > MAX_FILES) throw new Error(`The folder has too many files (${files.length}).`);
  if (files.reduce((a, f) => a + f.size, 0) > MAX_BYTES) throw new Error("The folder is too large.");
  const dest = path.join(pluginsRoot(), pluginId);
  const before = origin(pluginId);

  // Theirs: fetched first, all of them — a folder half written is worse than none. (several at once: one by one, an update took minutes)
  const got = await b.files(files.map((f) => ({ sha: tree.sha, file: f.path })));
  const theirs = new Map<string, Buffer>(files.map((f, i) => [f.path.slice(prefix.length), got[i] ?? Buffer.from("")]));
  const man = theirs.get("zeff-plugin.json");
  const parsed = man ? parseManifest(man.toString("utf8")) : null;
  if (!parsed?.ok) throw new Error(`Its zeff-plugin.json doesn't hold: ${parsed && !parsed.ok ? parsed.error : "missing"}`);
  if (parsed.manifest.id !== pluginId) throw new Error("The plugin's id changed in the source.");
  // Signed releases (lib/kernel/release.ts): a release whose files don't match its signature is never installed; one installed signed is
  // only updated signed.
  const release = checkRelease(theirs, { id: pluginId, version: parsed.manifest.version });
  if (release.status === "bad") throw new Error(`Not installed — the release doesn't hold: ${release.reason}`);
  if (before?.signed && release.status !== "signed") throw new Error(`“${pluginId}” was installed from a signed release; ${parsed.manifest.version} is not signed, so it is not installed.`);
  // The download against the catalog (catalog.ts contentHash): the same files the repository's index describes — otherwise the index is
  // out of date (not refused: the manifest and the signature above are what count; the report says so).
  // (a manifest for a newer extension API than this Zeff speaks doesn't parse: refused above)
  const hash = contentHash(theirs);

  // Base: the version installed before — read where it came from (this source, or the one it came from before it moved: packages.json
  // naming another repository); none when that isn't known — then every difference is a conflict.
  const sameOrigin = !!before && norm(before.url) === norm(s.url) && before.path === remote.path && !!before.sha;
  const oldSource = before?.sha && !sameOrigin ? sourceByUrl(before.url) : undefined;
  const baseBackend = sameOrigin ? b : oldSource ? backendFor(oldSource) : null;
  const basePrefix = before?.path ? `${before.path}/` : "";
  const mine = localFiles(dest);
  const rels = new Set<string>([...theirs.keys(), ...(before?.files ?? [])]);
  const plans: FilePlan[] = [];
  const relList = [...rels].sort().filter((rel) => safeRel(rel));
  // (the old version's files: what the merge compares with — none known, every difference is a conflict)
  const bases = baseBackend && before?.sha ? await baseBackend.files(relList.map((rel) => ({ sha: before.sha!, file: `${basePrefix}${rel}` }))).catch(() => relList.map(() => null)) : relList.map(() => null);
  // (a file made here that the plugin never had and the update doesn't bring: not part of the merge — it stays)
  for (const [i, rel] of relList.entries()) plans.push(await planFile(rel, bases[i], mine.get(rel) ?? null, theirs.get(rel) ?? null));
  // Everything above the RSI layer is tested (docs/rsi.md): a plugin that offers or uses building blocks, or brings tests, brings a test for
  // every function, flow and block of its own — from its files, before anything is written.
  {
    const { isStrict, missingTests, partRef } = await import("@/rsi/coverage");
    if (isStrict(parsed.manifest)) {
      const miss = missingTests(theirs);
      if (miss.length) throw new Error(`Not installed — “${pluginId}” offers or uses building blocks, so every part of it needs a test (its manifest's tests file); none for: ${miss.slice(0, 8).map(partRef).join(", ")}${miss.length > 8 ? ` … (${miss.length})` : ""}.`);
    }
  }
  // Building blocks (docs/rsi.md): what it uses must be here, in a version it fits; an update that an installed plugin built on it doesn't
  // fit (a declared break) waits until that plugin is adapted — nothing that works breaks. (RSI offers the adapting: rsi/change.ts.)
  {
    const { unmetUses, heldBy, unmetText } = await import("@/plugins/workspace/uses");
    const here = scanPlugins(true).plugins.filter((p) => p.id !== pluginId).map((p) => ({ id: p.id, version: p.manifest.version, uses: p.manifest.uses }));
    const unmet = unmetUses({ id: pluginId, version: parsed.manifest.version, uses: parsed.manifest.uses }, here);
    if (unmet.length) throw new Error(`Not installed — “${pluginId}” is built on ${unmetText(unmet)}. Install that first.`);
    const held = had ? heldBy(pluginId, parsed.manifest.version, here) : [];
    if (held.length) {
      (await import("@/rsi/change")).noteHeldUpdate({ plugin: pluginId, from: had!.manifest.version, to: parsed.manifest.version, dependents: held.map((h) => h.id) });
      throw new Error(`Not updated to ${parsed.manifest.version} — ${held.map((h) => `${h.id} works with ${pluginId} ${h.range}`).join(", ")}. Zeff offers to adapt it (the 🔔); the update goes on after.`);
    }
  }
  const to: PendingMerge["to"] = { url: s.url, path: remote.path, branch: tree.branch, sha: tree.sha, version: parsed.manifest.version, files: [...theirs.keys()], ...(release.status === "signed" ? { signed: release.key } : {}) };
  const conflicts = plans.filter((p) => p.outcome === "conflict");
  const report: InstallReport = {
    id: pluginId,
    from: had?.manifest.version ?? null,
    to: parsed.manifest.version,
    files: plans.filter((p) => p.outcome === "take" || p.outcome === "add" || p.outcome === "merged").length,
    kept: plans.filter((p) => p.outcome === "keep" && mine.has(p.rel) && theirs.has(p.rel) && !mine.get(p.rel)!.equals(theirs.get(p.rel)!)).map((p) => p.rel),
    merged: plans.filter((p) => p.outcome === "merged").map((p) => p.rel),
    conflicts: conflicts.map((p) => p.rel),
    verified: { hash, catalog: remote.listing.hash ? remote.listing.hash === hash : null, signed: release.status === "signed" ? release.key : null, files: theirs.size, bytes: [...theirs.values()].reduce((a, x) => a + x.length, 0) },
  };
  return inTurn("write", async () => {
    if (conflicts.length) {
      savePending(pluginsRoot(), { pluginId, to, from: { version: had?.manifest.version ?? null, sha: before?.sha ?? null }, files: plans, at: new Date().toISOString() });
      return report;
    }
    dropPending(pluginsRoot(), pluginId);
    // (new here: on at once — its app set up with it; an update leaves it as you had it)
    report.app = await finish(pluginId, dest, plans, to, sourceId, { enable: !had });
    if (!had) report.enabled = true;
    // Its own tests (manifest `tests`) taken up and run once: one that is red where it was installed is offered to be fixed (rsi/change.ts).
    await (await import("@/rsi/change")).adoptPluginTests(pluginId).catch(() => undefined);
    await (await import("@/rsi/coverage")).testReport({ plugin: pluginId }).catch(() => undefined);
    return report;
  });
}

/** The plan written, the origin kept, its app and the screens made from it updated. */
async function finish(pluginId: string, dest: string, plans: FilePlan[], to: PendingMerge["to"], sourceId?: string, opts: { enable?: boolean } = {}): Promise<InstallReport["app"]> {
  fs.mkdirSync(dest, { recursive: true });
  const screens = screensIn(dest);
  applyPlan(dest, plans);
  setOrigin(pluginId, { url: to.url, path: to.path, branch: to.branch, sha: to.sha, version: to.version, at: new Date().toISOString(), files: to.files, ...(to.signed ? { signed: to.signed } : {}) });
  scanPlugins(true);
  // (its source was checked right before: its listing stays — what is installed is read anew with every answer, withInstalled — so the
  // marketplace shows the update done at once, without asking the network again)
  if (!sourceId) cache().clear();
  if (opts.enable) setEnabled(pluginId, true);
  // Database views that are still its screen as it was: they become the new one (screens-follow.ts).
  await followScreens(screens, screensIn(dest)).catch((e) => console.error(`[plugins] the screens of ${pluginId} didn't follow`, e));
  // Its app, brought up to date the usual way (only when it is installed and the plugin is on — its package is offered then).
  try {
    const life = await import("@/plugins/workspace/package-life");
    const inst = life.getInstalled(pluginId);
    const offered = inst ? await life.offeredPackage(pluginId) : null;
    if (inst && offered?.version && life.compareVersions(offered.version, inst.version) > 0) {
      const r = await life.updateTracked(pluginId, offered);
      return { from: r.from, to: r.to, changes: r.changes.length, kept: r.kept.length };
    }
  } catch {
    // (no workspace: no app to update)
  }
  // On here without its app ever set up (switched on before it was): set up now — its menu entry opens it.
  try {
    const made = await (await import("./plugin-app")).setUpPluginApp(pluginId);
    if (made) return { from: "", to: made.version, changes: 0, kept: 0, made: made.name };
  } catch (e) {
    console.warn(`[plugins] the app of ${pluginId} wasn't set up:`, e instanceof Error ? e.message : e);
  }
  return null;
}

/** An update waiting for its conflicts to be settled (null: none). */
export const pendingMerge = (pluginId: string): PendingMerge | null => pending(pluginsRoot(), pluginId);
export const pendingMerges = (): PendingMerge[] => allPending(pluginsRoot());

/** One conflict settled (mine / theirs / the AI's text / the person's text). */
export async function settleConflict(pluginId: string, rel: string, how: "mine" | "theirs" | "ai" | "edited", content?: string | null): Promise<PendingMerge> {
  const m = pendingMerge(pluginId);
  if (!m) throw new Error("No update is waiting for this plugin.");
  const { resolve } = await import("./merge3");
  m.files = m.files.map((f) => (f.rel === rel ? resolve(f, how, content) : f));
  savePending(pluginsRoot(), m);
  return m;
}

/** The waiting update written, once no conflict is open. */
export async function finishMerge(pluginId: string): Promise<InstallReport> {
  const m = pendingMerge(pluginId);
  if (!m) throw new Error("No update is waiting for this plugin.");
  const open = openConflicts(m);
  if (open.length) throw new Error(`Still open: ${open.map((f) => f.rel).join(", ")}.`);
  const app = await inTurn(`plugin:${pluginId}`, () => inTurn("write", () => finish(pluginId, path.join(pluginsRoot(), pluginId), m.files, m.to)));
  dropPending(pluginsRoot(), pluginId);
  return { id: pluginId, from: m.from.version, to: m.to.version, files: m.files.filter((f) => f.result !== undefined && f.outcome !== "keep").length, kept: [], merged: m.files.filter((f) => f.outcome === "merged" || f.resolved).map((f) => f.rel), conflicts: [], app };
}

/** The waiting update dropped: the plugin stays as it is. */
export const cancelMerge = (pluginId: string): void => dropPending(pluginsRoot(), pluginId);

/** What "Update all" updates: every installed plugin with a newer version in its repository — of two addresses of one, the newer. */
export async function updatesOffered(): Promise<{ id: string; sourceId: string }[]> {
  // (one repository under two addresses offers a plugin twice: the newer one)
  const best = new Map<string, { sourceId: string; version: string; url: string }>();
  for (const st of await checkAll({ fresh: true }))
    for (const p of st.plugins) {
      const offer = { sourceId: st.source.id, version: p.version, url: st.source.url };
      if (p.updateAvailable && p.fromHere && (!best.has(p.id) || betterOffer(p.id, offer, best.get(p.id)!))) best.set(p.id, offer);
    }
  return [...best].map(([id, b]) => ({ id, sourceId: b.sourceId }));
}

/** Every plugin of every source that has a newer version, updated (installed ones only; one with conflicts waits) — side by side: their downloads at once, what they write one after another (installFromSource). */
export async function updateAll(): Promise<InstallReport[]> {
  return Promise.all((await updatesOffered()).map((o) => installFromSource(o.sourceId, o.id)));
}

// ---------------------------------------------------------------------------
// The marketplace's details of one plugin, and taking one out again
// ---------------------------------------------------------------------------

export type PluginDetail = { readme: string | null; screenshots: { path: string; url: string }[]; history: Note[]; sha: string };
const detailCache = () => ((globalThis as { __zeffPluginDetail?: Map<string, PluginDetail> }).__zeffPluginDetail ??= new Map());
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" };

/** What Browse's detail panel shows beyond the catalog: the README in full, the screenshots, the commits that touched the folder (its changelog). */
export async function pluginDetail(sourceId: string, pluginId: string): Promise<PluginDetail> {
  const s = sourceById(sourceId);
  const st = await checkSource(sourceId);
  if (st.error) throw new Error(st.error);
  const p = st.plugins.find((x) => x.id === pluginId);
  if (!p) throw new Error(`The source has no plugin “${pluginId}”.`);
  const key = `${norm(s.url)}|${st.sha}|${p.path}`;
  const hit = detailCache().get(key);
  if (hit) return hit;
  const b = backendFor(s);
  const prefix = p.path ? `${p.path}/` : "";
  const readmeFile = (await b.tree()).files.find((f) => f.path.startsWith(prefix) && /^readme\.md$/i.test(f.path.slice(prefix.length)));
  const readmeBuf = readmeFile && readmeFile.size <= 300_000 ? await b.file(st.sha, readmeFile.path).catch(() => null) : null;
  const screenshots: PluginDetail["screenshots"] = [];
  for (const rel of p.listing.screenshots.slice(0, 4)) {
    const type = IMAGE_TYPES[rel.split(".").pop()?.toLowerCase() ?? ""];
    if (!type || !safeRel(rel)) continue;
    const buf = await b.file(st.sha, `${prefix}${rel}`).catch(() => null);
    if (buf && buf.length <= 1_500_000) screenshots.push({ path: rel, url: `data:${type};base64,${buf.toString("base64")}` });
  }
  const detail: PluginDetail = { readme: readmeBuf ? readmeBuf.toString("utf8").replace(/^﻿/, "") : null, screenshots, history: await b.history(st.sha, p.path, 15).catch(() => []), sha: st.sha };
  detailCache().set(key, detail);
  return detail;
}

/**
 * A plugin taken out of the plugins folder: switched off, its folder moved aside (<plugins>/.removed/<id>-<time> — nothing is deleted, and
 * a dot folder isn't loaded), where it came from forgotten. Its data in Zeff (settings, its app's pages) stays. Not for a built-in's port
 * that the built-in runs through (plugins/ports.ts) — switch the built-in back first.
 */
export async function removePlugin(pluginId: string): Promise<{ movedTo: string }> {
  const found = scanPlugins(true).plugins.find((p) => p.id === pluginId);
  if (!found) throw new Error(`No plugin “${pluginId}” in the plugins folder.`);
  setEnabled(pluginId, false);
  const to = path.join(pluginsRoot(), ".removed", `${pluginId}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(found.dir, to);
  fs.rmSync(path.join(pluginsRoot(), ".origin", `${pluginId}.json`), { force: true });
  dropPending(pluginsRoot(), pluginId);
  scanPlugins(true);
  cache().clear();
  return { movedTo: to };
}

/**
 * A plugin put into the plugins folder by hand (or by an older Zeff) tied to the source that has exactly its files: when its folder's content
 * hash is the one a source's catalog names for it, that source and commit become its origin — so packages.json can name it and its updates
 * come as notes, merged as usual. Changed here, or in no catalog: left as it is (null).
 */
export async function adoptOrigin(pluginId: string): Promise<Origin | null> {
  if (origin(pluginId)) return origin(pluginId);
  const dest = path.join(pluginsRoot(), pluginId);
  if (!fs.existsSync(dest)) return null;
  const mine = contentHash(localFiles(dest));
  for (const st of await checkAll()) {
    const p = st.plugins.find((x) => x.id === pluginId && x.listing.hash === mine);
    if (!p || !st.sha) continue;
    const prefix = p.path ? `${p.path}/` : "";
    const tree = await backendFor(sourceById(st.source.id)).tree();
    if (tree.sha !== st.sha) continue;
    const o: Origin = { url: st.source.url, path: p.path, branch: st.branch, sha: st.sha, version: p.version, at: new Date().toISOString(), files: tree.files.filter((f) => f.path.startsWith(prefix) && safeRel(f.path.slice(prefix.length))).map((f) => f.path.slice(prefix.length)) };
    setOrigin(pluginId, o);
    cache().clear();
    return o;
  }
  return null;
}
