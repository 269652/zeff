/**
 * What Zeff already knows when a run starts in a repo, put into its prompt. Without it every run finds it out again: which commit is
 * checked out where, what is installed, which commands are used here, what earlier runs on the ticket checked.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import { getDb, getSqlite } from "@/db";
import { workReports, workRuns } from "@/db/schema";
import { getTodo } from "@/lib/todos/store";
import { parseActivity } from "@/plugins/workspace/worker-activity";
import { logPath } from "./log";
import { workRef } from "./shared";

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const one = (s: string, max: number) => cut(s.replace(/\s+/g, " ").trim(), max);

/** Git's answer ("" when there is none) — read only, never blocking the server, and without the index lock (another run may be at work there). */
const git = (cwd: string, args: string[]) =>
  new Promise<string>((resolve) =>
    execFile("git", ["--no-optional-locks", ...args], { cwd, encoding: "utf8", timeout: 10000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? "" : String(out).replace(/\s+$/, ""))),
  );

const samePath = (a: string, b: string) => {
  const norm = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
};

/** The repo a run's folder belongs to: Zeff's worktrees (<parent>/.zeff-worktrees/<name>-w12) are the repo <parent>/<name>. */
export function mainRepoOf(dir: string): string {
  const parent = path.dirname(dir);
  return path.basename(parent) === ".zeff-worktrees" ? path.join(path.dirname(parent), path.basename(dir).replace(/(?:-w\d+|-review-(?:gitlab|github)-\d+)$/, "")) : dir;
}

/** A checkout in one line: branch, commit, what isn't committed. */
async function checkoutLine(dir: string): Promise<string | null> {
  const head = await git(dir, ["log", "-1", "--format=%h %s"]);
  if (!head) return null;
  const [sha, ...subject] = head.split(" ");
  const branch = await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const dirty = (await git(dir, ["status", "--porcelain"])).split("\n").filter(Boolean);
  const open = dirty.length ? `nicht committet: ${dirty.slice(0, 8).map((l) => l.trim()).join(", ")}${dirty.length > 8 ? ` (+${dirty.length - 8} weitere)` : ""}` : "sauber";
  return `${branch === "HEAD" ? "ohne Branch (detached)" : `Branch \`${branch}\``}, HEAD \`${sha}\` „${one(subject.join(" "), 90)}“; ${open}`;
}

/** What the branch changes against the default branch: its commits and files. */
async function changesLines(dir: string): Promise<string[]> {
  const origin = await git(dir, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
  let base = "";
  for (const ref of [origin, "origin/main", "origin/master", "main", "master"]) {
    if (ref && (await git(dir, ["rev-parse", "--verify", "-q", ref]))) {
      base = ref;
      break;
    }
  }
  if (!base) return [];
  const commits = (await git(dir, ["log", "--format=%h %s", `${base}..HEAD`])).split("\n").filter(Boolean);
  const files = (await git(dir, ["diff", "--name-status", `${base}...HEAD`])).split("\n").filter(Boolean);
  if (!commits.length && !files.length) return [];
  return [
    `Gegenüber \`${base}\`: ${commits.length} Commit(s), ${files.length} Datei(en).`,
    ...commits.slice(0, 8).map((c) => `  - ${one(c, 120)}`),
    ...(files.length ? [`  Dateien: ${files.slice(0, 20).map((f) => f.replace(/\t/g, " ")).join(" · ")}${files.length > 20 ? ` (+${files.length - 20} weitere)` : ""}`] : []),
  ];
}

const SKIPPED = new Set(["node_modules", "vendor", "public", "var", "dist", "coverage"]);
const MANIFESTS = { "package.json": "node_modules", "composer.json": "vendor" } as const;

/** The folders with a package.json or composer.json, near the top. */
function manifests(root: string): { rel: string; file: keyof typeof MANIFESTS }[] {
  const out: { rel: string; file: keyof typeof MANIFESTS }[] = [];
  let level = [""];
  let seen = 0;
  for (let depth = 0; depth <= 3 && level.length; depth++) {
    const next: string[] = [];
    for (const rel of level) {
      if (seen++ > 400) return out;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(/*turbopackIgnore: true*/ path.join(root, rel), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.isFile() && e.name in MANIFESTS) out.push({ rel, file: e.name as keyof typeof MANIFESTS });
        else if (e.isDirectory() && !e.name.startsWith(".") && !SKIPPED.has(e.name)) next.push(rel ? `${rel}/${e.name}` : e.name);
      }
    }
    level = next;
  }
  return out;
}

const readJson = (file: string): { scripts?: Record<string, unknown> } => {
  try {
    return JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8"));
  } catch {
    return {};
  }
};

const exists = (...p: string[]) => fs.existsSync(/*turbopackIgnore: true*/ path.join(...p));

const onPath = (name: string) =>
  String(process.env.PATH ?? "")
    .split(path.delimiter)
    .some((dir) => dir && (process.platform === "win32" ? [".exe", ".cmd", ".bat"] : [""]).some((ext) => exists(dir, name + ext)));

/** The scripts a check asks for, the likeliest first. */
const SCRIPTS = [/^test$/, /^type-?check/, /^(test|e2e)/, /^check/, /^lint/, /^build/, /^storybook/, /^(dev|start|serve)/];
const rank = (name: string) => SCRIPTS.findIndex((r) => r.test(name));

/** How DDEV's projects stand on this machine (`ddev list -j`: its last line's "raw") — "" when there is no DDEV. Replaced in tests. */
export const ddevProbe = {
  list: () =>
    new Promise<string>((resolve) =>
      execFile("ddev", ["list", "-j"], { encoding: "utf8", timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out) => resolve(err ? "" : String(out))),
    ),
};

/**
 * DDEV's answer kept a while: `ddev list` asks docker about every project and takes up to 15 s here — a worker's start (a checker's too)
 * waited for it every time before its first step. Fresh for a minute; older, it is answered at once and asked anew meanwhile; none yet, it
 * waits DDEV_WAIT at most (the answer, when it comes, is kept for the next). `ddevWarm` asks ahead (a run about to start).
 */
const DDEV_FRESH = 60_000;
const DDEV_WAIT = 3000;
let ddevKept: { fn: () => Promise<string>; at: number; out: string; pending: Promise<string> | null } | null = null;

function ddevAsk(): Promise<string> {
  // (a probe replaced — tests: what was kept was another's)
  if (ddevKept?.fn !== ddevProbe.list) ddevKept = { fn: ddevProbe.list, at: 0, out: "", pending: null };
  const kept = ddevKept;
  if (!kept.pending)
    kept.pending = kept
      .fn()
      .catch(() => "")
      .then((out) => {
        Object.assign(kept, { at: Date.now(), out, pending: null });
        return out;
      });
  return kept.pending;
}

/** DDEV asked ahead, so a run about to start finds its answer kept. */
export function ddevWarm(): void {
  if (!ddevKept || ddevKept.fn !== ddevProbe.list || Date.now() - ddevKept.at > DDEV_FRESH) void ddevAsk();
}

/** `ddev list -j`'s answer: kept if fresh, else at once from before (asked anew meanwhile); null when none came in DDEV_WAIT. */
async function ddevList(): Promise<string | null> {
  const kept = ddevKept?.fn === ddevProbe.list ? ddevKept : null;
  if (kept?.at && Date.now() - kept.at < DDEV_FRESH) return kept.out;
  const asked = ddevAsk();
  if (kept?.at) return kept.out;
  return Promise.race([asked, new Promise<null>((r) => setTimeout(() => r(null), DDEV_WAIT))]);
}

type DdevProject = { name: string; status: string; approot: string; url: string };

/** The projects of `ddev list -j`'s answer. */
export function ddevProjects(out: string): DdevProject[] {
  for (const line of out.trim().split(/\r?\n/).reverse()) {
    try {
      const raw = (JSON.parse(line) as { raw?: unknown }).raw;
      if (Array.isArray(raw))
        return (raw as Record<string, unknown>[]).map((p) => ({ name: String(p.name ?? ""), status: String(p.status_desc ?? p.status ?? ""), approot: String(p.approot ?? ""), url: String(p.primary_url ?? p.httpsurl ?? "") })).filter((p) => p.name);
    } catch {
      // (a line that isn't its answer)
    }
  }
  return [];
}

/** The name a folder's DDEV project has: its config.yaml's, unless a config.*.yaml read after it names another (DDEV reads them in order). */
export function ddevName(root: string): string | null {
  const dir = path.join(root, ".ddev");
  let files: string[];
  try {
    files = fs.readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => /^config\.(?:.+\.)?yaml$/.test(f));
  } catch {
    return null;
  }
  let name: string | null = null;
  for (const f of ["config.yaml", ...files.filter((f) => f !== "config.yaml").sort()]) {
    try {
      const m = /^name:\s*["']?([\w.-]+)/m.exec(fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, f), "utf8"));
      if (m) name = m[1];
    } catch {
      // (gone meanwhile)
    }
  }
  return name;
}

/** The running environments of this folder and its main checkout (DDEV): their names, where they run, their addresses — and a name both share. */
async function runningLines(dir: string, main: string | null): Promise<string[]> {
  if (!exists(dir, ".ddev") && !(main && exists(main, ".ddev"))) return [];
  const own = ddevName(dir);
  const mains = main ? ddevName(main) : null;
  const listed = await ddevList();
  const projects = ddevProjects(listed ?? "");
  const mine = (p: DdevProject) => !!p.approot && (samePath(p.approot, dir) || (!!main && (samePath(p.approot, main) || samePath(mainRepoOf(p.approot), main))));
  const out = projects.filter(mine).map((p) => {
    const where = samePath(p.approot, dir) ? "dein Ordner" : main && samePath(p.approot, main) ? "der Haupt-Checkout" : `\`${p.approot}\``;
    return `- DDEV-Projekt „${p.name}“ (${where}): ${p.status}${p.url ? ` — ${p.url}` : ""}`;
  });
  if (listed === null) out.push("- DDEV hat noch nicht geantwortet (`ddev list` dauert hier lange) — welche Projekte laufen, zeigt dir `ddev list`.");
  if (own && main && own === mains && !samePath(dir, main)) {
    out.push(
      `- Dein Ordner heißt als DDEV-Projekt wie der Haupt-Checkout („${own}“): Zwei Projekte gleichen Namens laufen nicht nebeneinander. Nutz die Umgebung des Haupt-Checkouts, oder gib deiner Kopie mit einer Datei, die git nicht verfolgt (\`.ddev/config.zzz-<name>.yaml\` mit \`name:\`), einen eigenen Namen — und prüf dann, welche Hostnamen die Konfiguration des Projekts erwartet.`,
    );
  }
  return out;
}

/** Data a worktree lacks: settings files, dumps and snapshots, uploaded files — by their names. */
const DATA = /(?:^|\/)(?:\.env[^/]*|[^/]*(?:snapshot|dump|backup|fixture|seed)[^/]*\/?|fileadmin\/|uploads?\/|media\/|storage\/|[^/]+\.(?:sql|gz|zip|tar|tgz|bz2|7z|sqlite|db))$/i;
/** Not data: what is installed or built, an editor's or an AI's own. */
const NOT_DATA = /(?:^|\/)(?:node_modules|vendor|\.git|\.claude|\.idea|\.vscode|\.zeff[^/]*|typo3temp|_assets|test-results|playwright-report|coverage|dist)\//i;

/** What the main checkout holds that git doesn't (a dump, uploaded files, local settings) — a worktree lacks it; with what is in its folders. */
async function untrackedInMain(main: string): Promise<string[]> {
  const listed = (await git(main, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"])).split("\n").filter(Boolean);
  // (data anywhere; at the top, anything but what is installed or built)
  const top = listed.filter((p) => !NOT_DATA.test(p) && (DATA.test(p) || (!p.replace(/\/$/, "").includes("/") && !SKIPPED.has(p.replace(/\/$/, "")) && !/lock|\.log$|^\.(?:idea|vscode|claude|cache|DS_Store)/i.test(p))));
  return top.slice(0, 12).map((p) => {
    if (!p.endsWith("/")) return `\`${p}\``;
    let inside: string[] = [];
    try {
      inside = fs.readdirSync(/*turbopackIgnore: true*/ path.join(main, p)).slice(0, 6);
    } catch {
      // (not readable)
    }
    return `\`${p}\`${inside.length ? ` (${inside.map((f) => "`" + f + "`").join(", ")})` : ""}`;
  });
}

/** What is installed where, the project's scripts, and which of the tools it needs this machine has. */
function environmentLines(dir: string, main: string | null): string[] {
  const found = manifests(dir).slice(0, 8);
  const out: string[] = [];
  for (const m of found) {
    const dep = MANIFESTS[m.file];
    const has = (root: string) => (exists(root, m.rel, dep) ? "vorhanden" : "fehlt");
    const scripts = Object.entries(readJson(path.join(dir, m.rel, m.file)).scripts ?? {})
      .filter(([name]) => rank(name) >= 0 && !/watch|headed|report|debug|:ui$/.test(name))
      .sort(([a], [b]) => rank(a) - rank(b))
      .slice(0, 8)
      .map(([name, cmd]) => `\`${name}\`${typeof cmd === "string" ? ` = \`${one(cmd, 80)}\`` : ""}`);
    // (a sub-package with nothing installed anywhere and nothing to run says nothing)
    if (m.rel && !scripts.length && !exists(dir, m.rel, dep) && !(main && exists(main, m.rel, dep))) continue;
    out.push(`- \`${m.rel ? `${m.rel}/` : ""}${m.file}\`: ${dep} hier ${has(dir)}${main ? `, im Haupt-Checkout ${has(main)}` : ""}.${scripts.length ? ` Skripte: ${scripts.join(", ")}` : ""}`);
  }
  const roots = [dir, ...(main ? [main] : [])];
  const ddev = roots.some((r) => exists(r, ".ddev", "config.yaml"));
  if (ddev) out.push("- DDEV-Projekt (.ddev/config.yaml).");
  const any = (file: string) => found.some((m) => m.file === file) || roots.some((r) => exists(r, file));
  const needed = [
    ...(any("package.json") ? ["node", "npm"] : []),
    ...(any("pnpm-lock.yaml") ? ["pnpm"] : []),
    ...(any("yarn.lock") ? ["yarn"] : []),
    ...(any("composer.json") ? ["php", "composer"] : []),
    ...(ddev ? ["ddev", "docker"] : any("docker-compose.yml") || any("compose.yaml") ? ["docker"] : []),
    ...(any("pyproject.toml") || any("requirements.txt") ? ["python"] : []),
    ...(any("Makefile") ? ["make"] : []),
  ];
  if (needed.length) {
    const there = needed.filter(onPath);
    const gone = needed.filter((n) => !there.includes(n));
    out.push(`- Auf diesem Rechner im PATH: ${there.join(", ") || "nichts davon"}${gone.length ? ` · nicht im PATH: ${gone.join(", ")}` : ""}.`);
  }
  return out;
}

const BUILDS = /^(?:ddev\s+exec\s+)?(?:npm|pnpm|yarn|npx|composer|php|phpunit|vendor[\\/]bin[\\/]\S+|pytest|python3?|go|cargo|make|mvn|gradle|dotnet|bundle|rake)(?:\s|$)|^ddev\s+(?:start|restart|exec|composer|npm|launch)(?:\s|$)|^docker\s+(?:compose|exec|run)\s/;
/** A look around, not how something is run here. */
const LOOKING = /--help\b|--version\b|\s-v$|^ddev\s+exec\s+['"]?(?:pwd|ls|cat|sed|grep|test|head|tail|find|which|sh)\b|\slist(?:\s+--raw)?$/i;
const SECRET = /token|passw|secret|api[-_]?key|authorization|bearer/i;

/** The commands of a worker's log that build, test or run something (Copilot's "▸" lines, Claude's tool calls). */
export function commandsIn(log: string): string[] {
  const codes: string[] = [];
  const plain: string[] = [];
  for (const line of log.split("\n")) {
    if (!line.startsWith("{")) {
      plain.push(line);
      continue;
    }
    try {
      const blocks = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content;
      for (const b of Array.isArray(blocks) ? (blocks as { type?: string; name?: string; input?: { command?: unknown } }[]) : []) {
        if (b.type === "tool_use" && /^(bash|powershell|shell)$/i.test(b.name ?? "") && typeof b.input?.command === "string") codes.push(b.input.command);
      }
    } catch {
      // (a line cut off at the start of the tail)
    }
  }
  // (parseActivity drops the first line, which may be a cut one)
  for (const s of parseActivity(`\n${plain.join("\n")}`, 400)) if (s.kind === "shell" && !s.failed) codes.push(s.code);
  const out: string[] = [];
  for (const part of codes.flatMap((c) => c.split(/\r?\n|;|&&|\|\||\s\|\s/))) {
    const cmd = part.trim().replace(/^&\s+/, "").replace(/\s+2>&1$/, "");
    const quotes = (q: string) => cmd.split(q).length % 2 === 1;
    // (a "\n" in it: a piece of a text a command was given, not a command)
    // (the folder itself — "${PWD}:/var/www/html" — is the same in any folder: kept; a container's command is long)
    if (cmd.length > (/^docker /.test(cmd) ? 600 : 220) || cmd.replace(/\$\{?PWD\}?/g, "").includes("$") || cmd.includes("\\n") || !quotes("'") || !quotes('"')) continue;
    if (!BUILDS.test(cmd) || LOOKING.test(cmd) || SECRET.test(cmd)) continue;
    if (!out.includes(cmd)) out.push(cmd);
  }
  return out;
}

const tail = (file: string, max: number) => {
  try {
    const size = fs.statSync(/*turbopackIgnore: true*/ file).size;
    const fd = fs.openSync(/*turbopackIgnore: true*/ file, "r");
    const buf = Buffer.alloc(Math.min(size, max));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    fs.closeSync(fd);
    return buf.toString("utf8");
  } catch {
    return "";
  }
};

/** The commands the last runs in this repo worked with, newest first. */
function earlierCommands(repo: string, runId: number): string[] {
  const own = mainRepoOf(repo);
  const runs = getDb()
    .select({ id: workRuns.id, repo: workRuns.repo })
    .from(workRuns)
    .orderBy(desc(workRuns.id))
    .limit(200)
    .all()
    .filter((r) => r.id !== runId && r.repo && samePath(mainRepoOf(r.repo), own))
    .slice(0, 12);
  const out: string[] = [];
  for (const r of runs) {
    for (const cmd of commandsIn(tail(logPath(r.id), 256 * 1024))) if (!out.includes(cmd)) out.push(cmd);
    if (out.length >= 14) break;
  }
  // (without PHP here, a bare "php …" or "vendor/bin/…" ran in a container — told like this it only fails)
  const usable = onPath("php") ? out : out.filter((c) => !/^(?:php|phpunit|composer|vendor[\\/])/.test(c));
  return usable.slice(0, 14).map((c) => `- \`${c}\``);
}

const list = (json: string | null): string[] => {
  try {
    const v: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** What earlier runs on the ticket checked, with which result — newest first, each check once. */
function earlierChecks(ticket: string, runId: number): string[] {
  // (only a real ticket key: todos without one share a word, not a subject)
  if (!/^[A-Z][A-Z0-9]*-\d+$/.test(ticket)) return [];
  const reports = getDb().select().from(workReports).where(eq(workReports.ticket, ticket)).orderBy(desc(workReports.id)).limit(10).all();
  const out: string[] = [];
  const said = new Set<string>();
  let size = 0;
  for (const r of reports) {
    if (r.runId === runId) continue;
    const checks = list(r.checks).map((c) => one(c, 220)).filter((c) => !said.has(c.toLowerCase())).slice(0, 15);
    if (!checks.length) continue;
    const sha = getDb().select({ sha: workRuns.baseSha }).from(workRuns).where(eq(workRuns.id, r.runId)).get()?.sha;
    const head = `**${workRef(r.runId)}** · ${one(getTodo(r.todoId)?.text ?? r.title, 70)}${sha ? ` · begann auf \`${sha.slice(0, 8)}\`` : ""}`;
    const block = [head, ...checks.map((c) => `- ${c}`)];
    size += block.join("\n").length;
    if (size > 2500 && out.length) break;
    out.push(...block);
    for (const c of checks) said.add(c.toLowerCase());
  }
  return out;
}

// ---- the repo's test recipe: how its tests and build are started in a run's folder, as a worker found it working

const recipes = () => {
  const db = getSqlite();
  db.exec("create table if not exists work_test_recipes (repo text primary key, text text not null, run_id integer, at text not null)");
  return db;
};
const recipeKey = (repo: string) => (process.platform === "win32" ? path.resolve(mainRepoOf(repo)).toLowerCase() : path.resolve(mainRepoOf(repo)));

/** The heading a worker reports a recipe under — and the line that asks for it. */
export const RECIPE_HEADING = "## Testrezept";
export const RECIPE_ASK = `Hast du einen funktionierenden Weg gefunden, die Tests oder den Build in deinem Ordner zu starten, der unten nicht schon als Testrezept steht (oder ist das dort falsch geworden): schreib ihn in deine summary unter der Überschrift „${RECIPE_HEADING}“ — die exakten Befehle, die bei dir liefen (je Zeile einer, mit einem Wort, was er prüft; keine Passwörter). Zeff merkt ihn sich für die nächsten Läufe in diesem Repo.`;

/** The heading a checker reports the environment it tested in under (how it was built: start, data, index) — kept apart from the test recipe. */
export const ENV_HEADING = "## Umgebungsrezept";
const envRecipes = () => {
  const db = getSqlite();
  db.exec("create table if not exists work_env_recipes (repo text primary key, text text not null, run_id integer, at text not null)");
  return db;
};

/** A section of a summary (its heading's words, up to the next heading of that level) — null: none, too short, or with a secret in it. */
function sectionOf(summary: string, heading: string): string | null {
  const m = new RegExp(`^#{2,3}\\s*${heading}[^\\n]*\\n([\\s\\S]*?)(?=^#{1,3} |(?![\\s\\S]))`, "m").exec(summary);
  const text = m?.[1]?.trim();
  return text && text.length >= 10 && !SECRET.test(text) ? text : null;
}

/** The recipes a worker reported in its summary ("## Testrezept", a checker's "## Umgebungsrezept" — each up to the next heading of that level), kept for its repo. Whether one was. */
export function keepRecipe(repo: string | null, runId: number, summary: string | null | undefined): boolean {
  if (!repo || !summary) return false;
  let kept = false;
  const test = sectionOf(summary, "Testrezept");
  if (test) {
    recipes().prepare("insert or replace into work_test_recipes (repo, text, run_id, at) values (?, ?, ?, ?)").run(recipeKey(repo), test.slice(0, 3000), runId, new Date().toISOString());
    kept = true;
  }
  const env = sectionOf(summary, "Umgebungsrezept");
  if (env) {
    envRecipes().prepare("insert or replace into work_env_recipes (repo, text, run_id, at) values (?, ?, ?, ?)").run(recipeKey(repo), env.slice(0, 4000), runId, new Date().toISOString());
    kept = true;
  }
  return kept;
}

type KeptRow = { repo: string; text: string; run_id: number | null; at: string };

/** A recipe kept for the repo — or, kept before a review's folder counted as its repo's, under that folder's own path (the newest). */
function keptFor(db: ReturnType<typeof getSqlite>, table: "work_test_recipes" | "work_env_recipes", repo: string): { text: string; runId: number | null; at: string } | null {
  const key = recipeKey(repo);
  const r = (db.prepare(`select repo, text, run_id, at from ${table} where repo = ?`).get(key) as KeptRow | undefined) ?? (db.prepare(`select repo, text, run_id, at from ${table} order by at desc`).all() as KeptRow[]).find((x) => recipeKey(x.repo) === key);
  return r ? { text: r.text, runId: r.run_id, at: r.at } : null;
}

/** The repo's environment recipe as kept (null: none yet). */
export function envRecipeFor(repo: string): { text: string; runId: number | null; at: string } | null {
  return keptFor(envRecipes(), "work_env_recipes", repo);
}

/** The repo's recipe as kept (null: none yet). */
export function recipeFor(repo: string): { text: string; runId: number | null; at: string } | null {
  return keptFor(recipes(), "work_test_recipes", repo);
}

/** The block itself ("" when the run isn't in a git repo). */
export async function knownAbout(v: { cwd: string; repo: string | null; ticket: string; runId: number }): Promise<string> {
  if (!v.repo) return "";
  const here = await checkoutLine(v.cwd);
  if (!here) return "";
  const first = /^worktree (.+)$/m.exec(await git(v.cwd, ["worktree", "list", "--porcelain"]))?.[1];
  const main = first && !samePath(first, v.cwd) && exists(first) ? path.resolve(first) : null;
  // (asked meanwhile: DDEV answers in seconds)
  const running = runningLines(v.cwd, main);
  const outside = main ? untrackedInMain(main) : Promise.resolve([]);
  const mainState = main ? await checkoutLine(main) : null;
  const section = (title: string, lines: string[]) => (lines.length ? ["", `### ${title}`, ...lines] : []);
  const recipe = recipeFor(v.repo);
  const env = envRecipeFor(v.repo);
  return [
    "## Was Zeff schon weiß",
    "Beim Start selbst gelesen bzw. aus früheren Läufen. Ermittle das nicht noch einmal — prüf nur nach, was für dein Ergebnis zählt oder sich seitdem geändert haben kann.",
    // (first: how tests and build run here — a run that had to find it out spent most of its time on it)
    ...section(
      `Testrezept: so starten Tests und Build hier (bewährt${recipe?.runId ? ` — ${workRef(recipe.runId)}` : ""}${recipe ? `, ${recipe.at.slice(0, 10)}` : ""})`,
      recipe ? [recipe.text, "", "Nimm diese Befehle, statt die Umgebung neu zu erkunden. " + RECIPE_ASK] : [RECIPE_ASK],
    ),
    // (how a checker built the environment it tested in: the next check starts from it — it only looks whether it still runs)
    ...(env ? section(`Umgebungsrezept: so wurde die Prüfumgebung hier aufgebaut (bewährt — ${env.runId ? workRef(env.runId) : "früherer Lauf"}, ${env.at.slice(0, 10)})`, [env.text, "", "Nimm diese Schritte, statt die Umgebung neu zu erkunden: Prüf zuerst, ob sie noch läuft, und bring sie auf den jetzigen Stand. Stimmt etwas daran nicht mehr, schreib das Richtige in deine Abschlussnachricht unter „## Umgebungsrezept“."]) : []),
    ...section("Stand der Ordner", [`- Dein Ordner \`${v.cwd}\`: ${here}`, ...(main && mainState ? [`- Haupt-Checkout \`${main}\`: ${mainState}`] : []), ...(await changesLines(v.cwd))]),
    ...section("Umgebung", [...environmentLines(v.cwd, main), ...(await running)]),
    ...section("Im Haupt-Checkout, aber nicht im Git (fehlt in einem Worktree — ein Dump, hochgeladene Dateien, lokale Einstellungen)", (await outside).map((x) => `- ${x}`)),
    ...section("Befehle, mit denen frühere Läufe in diesem Repo gearbeitet haben (neueste zuerst)", earlierCommands(v.repo, v.runId)),
    ...section("Was frühere Läufe an diesem Ticket geprüft haben (neueste zuerst — gilt nur für den Stand, auf dem sie liefen)", earlierChecks(v.ticket, v.runId)),
  ].join("\n");
}
