#!/usr/bin/env node
/**
 * npm run deploy — Zeff's prod (9333) updated safely, the same way every time (whichever session
 * or person runs it):
 *   1. a lock (data/.deploy.lock): never two deploys at once
 *   2. no Ticket-Lage or work run active in any account (else: stop — or wait, with --wait);
 *      work runs on the launcher's work host don't count: they outlive the restart; nor do an
 *      agent's runs (an outside session through the MCP: nothing of it lives in the server)
 *   3. typecheck, lint (errors), tests (npm test) — side by side, while the old server still serves (Zeff is down only for
 *      the build and the restart, not for the checks too); each into data/logs/deploy-<check>.log
 *   4. the old servers are paused, freeing several GB: the launcher won't restart them while
 *      next build (+ the knowledge server's with --knowledge) writes .next-build
 *   Every step says how long it took.
 *   5. restart through the launcher (it must be running: it brings the server back), the new
 *      build swapped into .next while the server is down (scripts/swap-dist.mjs)
 *      A work session may deploy: its own run (ZEFF_WORK_RUN) isn't waited for, and its worker lives
 *      on the launcher's work host, not under the server that is restarted. A session started
 *      by the server itself (no host) would be killed with it: refused.
 *   6. the server checked: running from this checkout, the main pages load
 *   The sync host (second server from the same code, from its own build folder .next-sync) is restarted only
 *   when it has nothing to do — a sync or a briefing running there doesn't block the deploy of the pages and
 *   isn't cut off by it. Busy: its new build waits in .next-sync-build (`--sync-only` takes it over later).
 * Flags: --wait (wait for runs instead of stopping), --force (cut off what runs — the restart stops it), --knowledge (also build + restart the
 * knowledge servers), --sync (also wait until the sync host is idle and restart it), --sync-only (no build:
 * the host takes the build that waits), --no-sync (leave the sync host alone), --skip-checks (no
 * typecheck/lint/tests — only in an emergency), --sync-host (only the sync host: built without the checks and
 * rolled out once it is idle — the pages' server, its build and the knowledge stay as they are;
 * `npm run deploy:sync`).
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { LIVE, OLD, STAGE, SYNC, clearStage, copyForSyncHost, swapDists } from "./swap-dist.mjs";

// (The drive letter in capitals, however the deploy was started — "c:\…" from VS Code's terminal, "C:\…" from elsewhere: webpack's
// cache is keyed by the checkout's path, so a build from the other spelling found none — every module built again, minutes more.)
const ROOT = path
  .resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..")
  .replace(/^[a-z](?=:)/, (d) => d.toUpperCase());
const DATA = path.join(ROOT, "data");
const LOCK = path.join(DATA, ".deploy.lock");
const PORT = 9333;
/** The sync host's port (launcher: syncPort): the syncs, the scheduler and the briefing run there, so restarting the pages doesn't touch them. */
const SYNC_PORT = 9336;
const PAGES = ["/", "/heute", "/todos", "/mail", "/kanban", "/plugins", "/sync-settings", "/auswerten", "/logins", "/feierabend"];
const args = new Set(process.argv.slice(2));
/** The work run this deploy is part of (a session's worker passes it down in its environment), if any. */
const OWN_RUN = process.env.ZEFF_WORK_RUN ? { id: Number(process.env.ZEFF_WORK_RUN), account: process.env.ZEFF_WORK_ACCOUNT || "default" } : null;
const require = createRequire(path.join(ROOT, "package.json"));

const log = (...a) => console.log("[deploy]", ...a);
const STARTED = Date.now();
/** Seconds since `t`, said. */
const since = (t) => `${Math.round((Date.now() - t) / 1000)} s`;
const fail = (msg) => {
  console.error(`\n[deploy] ✖ ${msg}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. The lock.
function lock() {
  if (fs.existsSync(LOCK)) {
    try {
      const l = JSON.parse(fs.readFileSync(LOCK, "utf8"));
      let alive = false;
      try {
        process.kill(l.pid, 0);
        alive = true;
      } catch {
        alive = false;
      }
      if (alive && Date.now() - l.at < 60 * 60000) fail(`Ein Deploy läuft schon (pid ${l.pid}, seit ${new Date(l.at).toLocaleTimeString("de-DE")}). Warte, bis er fertig ist.`);
    } catch {
      // a broken lock: taken over
    }
  }
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: Date.now() }));
  const free = () => fs.rmSync(LOCK, { force: true });
  process.on("exit", free);
  process.on("SIGINT", () => process.exit(130));
}

/**
 * The work runs whose worker lives on the launcher's work host ("account:id"): a restart of the
 * server doesn't touch them — the host tells the server when they end, retrying until it is up.
 * Only those still running (the host's list, and their process alive).
 */
function hostedRuns() {
  const hosted = new Set();
  try {
    for (const c of JSON.parse(fs.readFileSync(path.join(DATA, "launcher", "work-host.json"), "utf8"))) {
      if (c.ended) continue;
      try {
        process.kill(c.pid, 0);
        hosted.add(`${c.account}:${c.runId}`);
      } catch {
        // the process is gone: not hosted any more
      }
    }
  } catch {
    // no host, no state
  }
  return hosted;
}

// 2./5. Runs active in any account. A work run on the work host doesn't count: it outlives the restart.
function busyRuns({ skipBoards = false } = {}) {
  const hosted = hostedRuns();
  const Database = require("better-sqlite3");
  const dbs = [{ id: "default", file: path.join(DATA, "zeff.db") }];
  try {
    for (const a of JSON.parse(fs.readFileSync(path.join(DATA, "accounts.json"), "utf8")).accounts ?? []) if (a.id !== "default") dbs.push({ id: a.id, file: path.join(DATA, "accounts", a.id, "zeff.db") });
  } catch {
    // one account
  }
  const busy = [];
  for (const { id: account, file: f } of dbs) {
    if (!fs.existsSync(f)) continue;
    const db = new Database(f, { readonly: true });
    try {
      // (The sync host's briefing runs are its own: they don't hold back the pages' server.)
      for (const t of skipBoards ? ["work_runs"] : ["board_runs", "work_runs"])
        for (const r of db.prepare(`select id, status${t === "work_runs" ? ", provider" : ""} from ${t} where status in ('running','queued')`).all()) {
          if (OWN_RUN && t === "work_runs" && r.id === OWN_RUN.id && account === OWN_RUN.account) continue;
          // An agent's run (an outside Claude Code session on a todo, through the MCP) has no process in the server: a restart only fails its next call for a moment.
          if (t === "work_runs" && r.status === "running" && r.provider === "agent") continue;
          // A worker on the launcher's work host outlives the restart (the host reports its end).
          if (t === "work_runs" && r.status === "running" && hosted.has(`${account}:${r.id}`)) continue;
          // An administrator session runs under its own host (scripts/work-session-host.mjs): it outlives it too.
          if (t === "work_runs" && fs.existsSync(path.join(path.dirname(f), "work", "sessions", `${r.id}.host.json`))) continue;
          busy.push(`${path.relative(DATA, f)} ${t} #${r.id}`);
        }
    } finally {
      db.close();
    }
  }
  return busy;
}
/**
 * What the running server does in its memory only (GET /api/busy): a Ticket-Lage run's own steps
 * after the Lage — its row says "ok" by then —, syncs, a Keep board sync … A restart would cut
 * them off. An older server without the route (or none running): nothing.
 */
async function serverBusy() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/busy`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return [];
    const j = await r.json();
    return Array.isArray(j.busy) ? j.busy.map((b) => `Server: ${b}`) : [];
  } catch {
    return [];
  }
}

/**
 * The sync host: whether it answers, and what it is doing (its /api/busy) — it keeps the syncs, the scheduler and
 * the briefing, so while it runs those don't count for the pages' server.
 */
async function syncHost() {
  try {
    const r = await fetch(`http://127.0.0.1:${SYNC_PORT}/api/busy`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return { up: false, busy: [] };
    const j = await r.json();
    return { up: true, busy: Array.isArray(j.busy) ? j.busy.map((b) => `Sync-Host: ${b}`) : [] };
  } catch {
    return { up: false, busy: [] };
  }
}

/** `withHost`: the sync host's work counts too (it is about to be restarted). */
async function busyNow({ withHost = false } = {}) {
  const host = await syncHost();
  const rows = busyRuns({ skipBoards: host.up && !withHost });
  // The host restarts: its runs in the database (a briefing row says "running") and what it holds in memory.
  return [...rows, ...(withHost ? host.busy : []), ...(await serverBusy())];
}

async function waitIdle(what, opts = {}) {
  for (let i = 0; ; i++) {
    const busy = await busyNow(opts);
    if (!busy.length) return;
    // --force: what runs is cut off by the restart (asked for: "stop everything, build now")
    if (args.has("--force")) return void log(`--force: wird abgebrochen: ${busy.join(", ")}`);
    if (!args.has("--wait") && what === "before") fail(`Es läuft gerade etwas: ${busy.join(", ")}. Später noch einmal — oder mit --wait.`);
    if (i === 0) log(`Warte auf: ${busy.join(", ")} …`);
    if (i > 120) fail(`Läuft nach 20 Minuten noch: ${busy.join(", ")}.`);
    await sleep(10000);
  }
}

function exec(label, cmd, cmdArgs, env = {}) {
  log(`${label} …`);
  const t = Date.now();
  // One command line (fixed words only, nothing from outside): the shell finds npx/npm on Windows.
  const status = spawnSync([cmd, ...cmdArgs].join(" "), { cwd: ROOT, stdio: "inherit", shell: true, env: { ...process.env, ...env } }).status;
  log(`${label}: ${since(t)}`);
  return status;
}
function run(label, cmd, cmdArgs) {
  const status = exec(label, cmd, cmdArgs);
  if (status !== 0) fail(`${label} fehlgeschlagen (exit ${status}).`);
}

/**
 * 3. The checks side by side (each a process of its own — there are cores enough), while the old server still serves: one after the
 * other and with Zeff stopped, as before, they were most of a deploy and all of it offline. Each writes into data/logs/deploy-<name>.log;
 * the end of a failing one is shown. Lint keeps a cache of what it read (node_modules/.cache/eslint): only changed files are read
 * again. tsc is incremental already (tsconfig.json, tsconfig.tsbuildinfo).
 */
async function checks() {
  const list = [
    ["Typecheck", "npx tsc --noEmit -p ."],
    ["Lint", "npx eslint src --quiet --cache --cache-location node_modules/.cache/eslint/"],
    ["Tests", "npm test --silent"],
  ];
  const t = Date.now();
  log(`Checks nebeneinander (${list.map(([l]) => l).join(", ")}), der Server läuft weiter …`);
  fs.mkdirSync(path.join(DATA, "logs"), { recursive: true });
  const results = await Promise.all(
    list.map(
      ([label, cmd]) =>
        new Promise((done) => {
          const file = path.join(DATA, "logs", `deploy-${label.toLowerCase()}.log`);
          const out = fs.openSync(file, "w");
          const started = Date.now();
          // (fixed command lines, nothing from outside — the shell finds npx/npm on Windows)
          const p = spawn(cmd, { cwd: ROOT, shell: true, stdio: ["ignore", out, out], env: process.env, windowsHide: true });
          const end = (code) => {
            fs.closeSync(out);
            log(`${code === 0 ? "✓" : "✖"} ${label}: ${since(started)}`);
            done({ label, code, file });
          };
          p.on("error", () => end(-1));
          p.on("exit", (code) => end(code));
        }),
    ),
  );
  const bad = results.filter((r) => r.code !== 0);
  for (const r of bad) {
    const lines = fs.readFileSync(r.file, "utf8").split(/\r?\n/).filter(Boolean);
    console.error(`\n── ${r.label} (${r.file}), the end:\n${lines.slice(-40).join("\n")}`);
  }
  if (bad.length) fail(`${bad.map((r) => r.label).join(", ")} fehlgeschlagen — nichts wurde angehalten oder gebaut.`);
  log(`Checks: ${since(t)}`);
}

let pausedMarkers = [];
const pauseSockets = new Map();
function resumeOldBuilds() {
  for (const [held, marker] of pausedMarkers) {
    if (fs.existsSync(held) && !fs.existsSync(marker)) fs.renameSync(held, marker);
  }
  pausedMarkers = [];
  for (const server of pauseSockets.values()) server.close();
  pauseSockets.clear();
}
process.on("exit", resumeOldBuilds);

async function blockPort(port) {
  if (pauseSockets.has(port)) return;
  for (let i = 0; ; i++) {
    const server = net.createServer((socket) => socket.destroy());
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      pauseSockets.set(port, server);
      return;
    } catch (e) {
      if (e?.code !== "EADDRINUSE" || i >= 25) throw e;
      await sleep(200);
    } finally {
      if (!server.listening) server.close();
    }
  }
}

async function releasePort(port) {
  const server = pauseSockets.get(port);
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
  pauseSockets.delete(port);
}

/**
 * Stop the old servers before a production build. Building beside the live development
 * server made two full module graphs resident at once on Windows and pushed the machine
 * into paging. The missing BUILD_ID keeps the launcher from bringing them back until the
 * new build is swapped in; if anything fails, the exit hook restores the old markers.
 */
async function pauseForBuild(apps, { sync = false } = {}) {
  const liveBuilds = apps.map((app) => path.join(app, LIVE, "BUILD_ID"));
  if (sync) liveBuilds.push(path.join(ROOT, SYNC.LIVE, "BUILD_ID"));
  for (const marker of liveBuilds) {
    if (!fs.existsSync(marker)) continue;
    const held = `${marker}.build-paused`;
    fs.rmSync(held, { force: true });
    fs.renameSync(marker, held);
    pausedMarkers.push([held, marker]);
  }
  const old = [
    ...servers(new RegExp(`next.*(?:start|dev).*-p ${PORT}`)),
    ...portServers([PORT]),
    ...apps.filter((app) => app !== ROOT).flatMap(() => servers(/next.*start knowledge/)),
    ...(sync ? [...servers(new RegExp(`next.*(?:start|dev).*-p ${SYNC_PORT}`)), ...portServers([SYNC_PORT])] : []),
  ];
  const unique = [...new Map(old.map((p) => [p.ProcessId, p])).values()];
  if (unique.length) log(`Für den Build gestoppt: ${unique.map((p) => p.ProcessId).join(", ")}`);
  for (const p of unique) spawnSync("taskkill", ["/PID", String(p.ProcessId), "/T", "/F"], { stdio: "ignore" });
  await sleep(500);
  await blockPort(PORT);
  if (sync) await blockPort(SYNC_PORT);
}

/**
 * 4. next build into <app>/.next-build (ZEFF_DIST_DIR, next.config.ts). It points next-env.d.ts
 * at .next-build/types — put back as it was, for tsc and next dev. tsconfig.json lists
 * .next-build/types already, so the build leaves it alone.
 */
/**
 * The database a build opens: a new, empty one of its own. Loading the pages opens one (the build collects their data), but nothing
 * the build writes holds any data — every page renders on demand; what is prerendered is the icons, the web manifest and Next's error
 * page. Not the live one: the build's workers held its lock for seconds at a time ("database is locked" in the running pages' and the
 * sync host's writes). Not a copy of it either, as before: copying the live database (a gigabyte here) was 11 s of every deploy.
 */
async function buildDatabase() {
  const dir = path.join(ROOT, ".deploy-db");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "zeff.db");
}

async function build(label, app) {
  const envFile = path.join(app, "next-env.d.ts");
  const before = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : null;
  const db = app === ROOT ? await buildDatabase() : null;
  // (Without the checks: without the build's own type check too — next.config.ts, ZEFF_SKIP_TYPECHECK.)
  const status = exec(label, "npx", ["next", "build", "--webpack", ...(app === ROOT ? [] : [path.relative(ROOT, app)])], {
    ZEFF_DIST_DIR: STAGE,
    ZEFF_MOD_HOOKS: "1",
    ZEFF_SKIP_TYPECHECK: "1",
    CIRCLE_NODE_TOTAL: "1",
    // (Node's own four threads for file access: with one, every read of a module and the write of the build's cache waited in line)
    UV_THREADPOOL_SIZE: "4",
    NODE_OPTIONS: "--max-old-space-size=4096",
    ...(db ? { DATABASE_PATH: db } : {}),
  });
  if (db) fs.rmSync(path.dirname(db), { recursive: true, force: true });
  if (before !== null && fs.readFileSync(envFile, "utf8") !== before) fs.writeFileSync(envFile, before);
  if (status !== 0) fail(`${label} fehlgeschlagen (exit ${status}).`);
}

// 6. The processes (Windows): the launcher, the servers.
function processes() {
  // (UTF-8 out: a command line with an "ß" in it — a CLI's prompt — read in the console's code page broke the JSON.)
  const out = execFileSync("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('node.exe','Zeff.exe','electron.exe') } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8" });
  const list = JSON.parse(out || "[]");
  return (Array.isArray(list) ? list : [list]).filter(Boolean);
}
const servers = (pattern) => processes().filter((p) => p.Name === "node.exe" && pattern.test(p.CommandLine ?? ""));
/** The launcher: the bundle's Zeff.exe, or a checkout's own Electron running its launcher/ folder (`electron <app>`, not one of its helpers). */
const launcherRuns = () => {
  const folder = path.join(ROOT, "launcher").toLowerCase();
  return processes().some((p) => p.Name === "Zeff.exe" || (p.Name === "electron.exe" && !/--type=/.test(p.CommandLine ?? "") && (p.CommandLine ?? "").toLowerCase().includes(folder)));
};

/** Server process IDs that own Zeff's ports. Next  dev names its child process "next-server", so matching only the command line misses it. */
function portServers(ports) {
  try {
    const list = ports.join(",");
    const out = execFileSync("powershell", ["-NoProfile", "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-NetTCPConnection -LocalPort ${list} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess | Sort-Object -Unique`], { encoding: "utf8" });
    const ids = new Set(out.split(/\s+/).filter(Boolean).map(Number).filter(Number.isFinite));
    return processes().filter((p) => ids.has(p.ProcessId));
  } catch {
    return [];
  }
}

/**
 * Whether the RUNNING launcher knows the Sync service (the sync host): its bundle's main.js has it, and the
 * launcher was started after that file was last written (an Electron app reads it once, at its start).
 * { ok: true | false | null (no launcher running), why }.
 */
function launcherKnowsSync() {
  let main;
  try {
    const out = execFileSync(
      "powershell",
      ["-NoProfile", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Zeff.exe' } | ForEach-Object { [pscustomobject]@{ exe = $_.ExecutablePath; cmd = $_.CommandLine; start = $_.CreationDate.ToUniversalTime().ToString('o') } } | ConvertTo-Json -Compress"],
      { encoding: "utf8" },
    );
    const list = JSON.parse(out || "[]");
    // The main process (Electron's helpers carry --type=).
    main = (Array.isArray(list) ? list : [list]).filter(Boolean).find((x) => !/--type=/.test(x.cmd ?? ""));
  } catch {
    return { ok: null, why: "" };
  }
  if (!main?.exe) return { ok: null, why: "" };
  const file = path.join(path.dirname(main.exe), "resources", "app", "main.js");
  if (!fs.existsSync(file)) return { ok: null, why: "" };
  if (!/syncPort/.test(fs.readFileSync(file, "utf8")))
    return {
      ok: false,
      why: `Das Launcher-Bundle (${file}) kennt den Sync-Dienst nicht — es ist älter als launcher/main.js. Die Launcher-Dateien ins Bundle kopieren (launcher/* nach ${path.dirname(file)}, wie scripts/dist.mjs es tut), den Launcher beenden (Tray → Beenden) und Zeff.exe neu starten.`,
    };
  if (fs.statSync(file).mtimeMs > Date.parse(main.start) + 2000)
    return { ok: false, why: `Der Launcher läuft mit altem Code (sein Bundle ${file} wurde nach seinem Start aktualisiert). Beenden (Tray → Beenden) und Zeff.exe neu starten.` };
  return { ok: true, why: "" };
}

async function probe(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
    const body = await r.text();
    return { status: r.status, broken: /Application error|Internal Server Error|Attempted to call .* from the server/i.test(body) };
  } catch (e) {
    return { status: 0, broken: true, error: String(e?.message ?? e) };
  }
}

/**
 * The sync host takes the build that waits in .next-sync-build — when it has nothing to do (`wait`: or once it
 * hasn't). The launcher starts it again from the new build. False: it keeps its old build for now.
 */
async function swapSyncHost(wait) {
  const host = await syncHost();
  if (host.up) {
    const busy = await busyNow({ withHost: true });
    if (busy.length && !wait) {
      log(`Der Sync-Host bleibt vorerst auf seinem alten Build — er arbeitet: ${busy.join(", ")}. Der neue wartet in ${SYNC.STAGE}; später: npm run deploy -- --sync-only`);
      return false;
    }
    if (busy.length) await waitIdle("sync", { withHost: true });
  }
  const old = servers(new RegExp(`next.*start.*-p ${SYNC_PORT}`));
  log(`Sync-Host: Neustart ${old.map((p) => p.ProcessId).join(", ") || "(keiner lief)"}`);
  try {
    await swapDists([ROOT], () => {
      for (const p of old) spawnSync("taskkill", ["/PID", String(p.ProcessId), "/T", "/F"], { stdio: "ignore" });
    }, SYNC);
  } catch (e) {
    fail(`${SYNC.STAGE} → ${SYNC.LIVE} ging nicht, alles ist zurück: ${e?.message ?? e}`);
  }
  log(`${SYNC.STAGE} → ${SYNC.LIVE} getauscht (der vorige Build liegt in ${SYNC.OLD}).`);
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    await sleep(3000);
    up = (await syncHost()).up;
  }
  if (!up) fail(`Der Sync-Host antwortet nach 2 Minuten nicht auf :${SYNC_PORT} — der Launcher muss ihn starten (neu gestartet? data/logs/sync.log ansehen).${launcherKnowsSync().why ? ` ${launcherKnowsSync().why}` : ""}`);
  log("✓ Sync-Host läuft");
  return true;
}

async function main() {
  // A session whose worker is a child of Zeff's server would be killed by the restart it asks for.
  if (OWN_RUN && !process.env.ZEFF_WORK_VIA_HOST) fail("Diese Work-Session läuft unter dem Zeff-Server selbst und würde mit dem Neustart beendet. Der Work-Host des Launchers (Tray → Work) muss laufen; starte die Session dann neu.");
  lock();
  log(`Checkout: ${ROOT}`);
  // The sync host needs a launcher that knows it — said BEFORE the build, not after two minutes of waiting for a host nobody starts.
  if (!args.has("--no-sync") && (args.has("--sync") || args.has("--sync-only") || fs.existsSync(path.join(ROOT, SYNC.LIVE, "BUILD_ID")))) {
    const l = launcherKnowsSync();
    if (l.ok === false) fail(l.why);
  }
  if (args.has("--sync-only")) {
    if (!fs.existsSync(path.join(ROOT, SYNC.STAGE, "BUILD_ID"))) fail(`In ${SYNC.STAGE} wartet kein Build für den Sync-Host (erst ein Deploy mit --sync oder ohne --no-sync).`);
    await swapSyncHost(true);
    log("✓ Sync-Host ausgerollt.");
    return;
  }
  // Only the sync host: a build for it (no checks), taken over once it is idle — the pages' server isn't touched.
  if (args.has("--sync-host")) {
    if (!fs.existsSync(path.join(ROOT, SYNC.LIVE, "BUILD_ID"))) fail(`Es gibt noch keinen Sync-Host (${SYNC.LIVE} fehlt) — einmal: npm run deploy -- --sync`);
    if (!launcherRuns()) fail("Der Launcher (Zeff.exe) läuft nicht — ohne ihn käme der Sync-Host nach dem Build nicht wieder.");
    await pauseForBuild([], { sync: true });
    clearStage(ROOT);
    run("Integrationen", "node", ["scripts/integrations.mjs"]);
    log("⚠ Ohne Typecheck (auch nicht im Build), Lint und Tests (--sync-host).");
    await build("Build (Sync-Host)", ROOT);
    copyForSyncHost(ROOT);
    // (The pages' stage emptied again — its cache stays for the next build.)
    clearStage(ROOT);
    log(`Build für den Sync-Host: ${SYNC.STAGE}`);
    await releasePort(SYNC_PORT);
    await swapSyncHost(true);
    log("✓ Sync-Host ausgerollt (die Seiten laufen weiter auf ihrem Build).");
    return;
  }
  await waitIdle("before");
  const apps = [ROOT, ...(args.has("--knowledge") ? [path.join(ROOT, "knowledge")] : [])];
  if (!launcherRuns()) fail("Der Launcher (Zeff.exe) läuft nicht — ohne ihn käme der Server nach dem Build nicht wieder.");
  // The mounted integrations (Chrono, Punch: git submodules under integrations/) into the generated mount files — before anything compiles.
  run("Integrationen", "node", ["scripts/integrations.mjs"]);
  // The checks while the old server still serves (they need neither its memory nor its port) — then what started meanwhile is looked at again.
  if (!args.has("--skip-checks")) {
    await checks();
    await waitIdle("before");
  } else log("⚠ Ohne Typecheck, Lint und Tests (--skip-checks).");
  const syncWasLive = fs.existsSync(path.join(ROOT, SYNC.LIVE, "BUILD_ID"));
  const down = Date.now();
  await pauseForBuild(apps, { sync: syncWasLive && !args.has("--no-sync") });
  for (const app of apps) clearStage(app);
  // (The types were checked just above — the build doesn't check them a second time.)
  await build("Build", ROOT);
  if (args.has("--knowledge")) await build("Build (Wissens-Server)", apps[1]);
  // The sync host (once there is one, or with --sync the first time): its copy of the build, before the pages' swap moves it away.
  const hostWanted = !args.has("--no-sync") && (args.has("--sync") || syncWasLive);
  if (hostWanted) {
    copyForSyncHost(ROOT);
    log(`Build für den Sync-Host: ${SYNC.STAGE}`);
  } else if (!args.has("--no-sync")) log("Kein Sync-Host eingerichtet (erst mit --sync; der Launcher muss dafür neu gestartet sein).");

  // The sync host first: the pages' server, restarted next, then finds it (and hands its work over).
  if (hostWanted) {
    await releasePort(SYNC_PORT);
    await swapSyncHost(args.has("--sync"));
  }
  const old = servers(new RegExp(`next.*start.*-p ${PORT}`));
  const knowledge = args.has("--knowledge") ? servers(/next.*start knowledge/) : [];
  log(`Neustart: ${[...old, ...knowledge].map((p) => p.ProcessId).join(", ") || "(kein Server lief)"}`);
  try {
    await swapDists(apps, () => {
      for (const p of [...old, ...knowledge]) spawnSync("taskkill", ["/PID", String(p.ProcessId), "/T", "/F"], { stdio: "ignore" });
    });
  } catch (e) {
    fail(`${STAGE} → ${LIVE} ging nicht, alles ist zurück (der Launcher startet den alten Build wieder): ${e?.message ?? e}`);
  }
  log(`${STAGE} → ${LIVE} getauscht (der vorige Build liegt in ${OLD}).`);
  await releasePort(PORT);

  // 7. Back, from this checkout, the pages load. (Asked every second: every 3 s was up to 3 s of waiting for nothing.)
  const restart = Date.now();
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    await sleep(1000);
    up = (await probe(`http://127.0.0.1:${PORT}/favicon.ico`)).status === 200;
  }
  if (!up) fail(`Der Server antwortet nach 2 Minuten nicht auf :${PORT} — data/logs ansehen.`);
  log(`Server wieder da: ${since(restart)}`);
  const now = servers(new RegExp(`next.*start.*-p ${PORT}`));
  const fromCheckout = now.some((p) => (p.CommandLine ?? "").toLowerCase().includes(path.join(ROOT, "node_modules", "next").toLowerCase()));
  if (!fromCheckout) fail(`Der Server läuft nicht aus diesem Checkout: ${now.map((p) => p.CommandLine).join(" | ")} (dist\\Zeff\\zeff-launcher.json prüfen).`);
  let bad = 0;
  for (const page of PAGES) {
    const r = await probe(`http://127.0.0.1:${PORT}${page}`);
    const ok = r.status === 200 && !r.broken;
    if (!ok) bad++;
    log(`${ok ? "✓" : "✖"} ${page} ${r.status}${r.broken ? " (Fehlerseite)" : ""}${r.error ? ` ${r.error}` : ""}`);
  }
  if (bad) fail(`${bad} Seite(n) laden nicht.`);
  log(`✓ Ausgerollt — in ${since(STARTED)}, davon ${since(down)} ohne Server.`);
}

main().catch((e) => fail(String(e?.stack ?? e)));
