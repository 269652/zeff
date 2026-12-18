import { AsyncLocalStorage } from "node:async_hooks";
import { fork, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/db";
import { checkedUrl } from "../flows/actions";
import { resolveAction } from "../flows/capabilities";
import { ensureDeclared } from "../flows/declare";
import type { FlowPermissions } from "../flows/types";
import { getPlugin } from "@/lib/ext/registry";
import { getLanguage } from "@/lib/i18n/server";
import { pluginSettings } from "@/lib/ext/plugin-settings";
import { secretValues } from "../flows/store";
import { noted } from "@/lib/usage";
import { withAbort } from "@/lib/abort";
import { partWentWell, recordProblem } from "@/lib/problems";
import { getLambda } from "./store";
import type { Lambda, LambdaManifest } from "./types";
import { checkFields, checkHits, checkSchema, type FieldValue, type LookupHitOut } from "./validate";

/**
 * A lambda run: its files written to a folder of their own (one per version, so a run never sees half a save), its npm dependencies
 * installed there (without their install scripts), a Node process started on it with the permission model — reading that folder only,
 * no writing, no processes, a memory limit, a time limit, an empty environment. Its fetch and context.zeff.call come here: checked
 * against its manifest (the domains, never a private address; the Zeff functions it names, only those that change nothing). Its answer
 * is checked against its kind; secrets never show in an error or log. At most four run at once. Server only.
 */

export type LambdaRun = ({ ok: true; result: unknown; logs: string[]; ms: number } | { ok: false; error: string; problems?: string[]; stack?: string; logs: string[]; ms: number }) & { /** What its calls got, in order (a function's run: always) — what a replay answers them from. */ tape?: LambdaTape };

/**
 * A function's calls out and what they got, in the order made: its fetches (the answer whole — the body as base64) and the Zeff functions
 * it called. Kept with a failure (the problem's situation), so the run can be played again without the network and without doing
 * anything (runLambda's `replay`): what a test that reproduces it runs — red before a repair, green after.
 */
export type LambdaTape = {
  fetches: { method: string; url: string; status: number; statusText?: string; headers?: Record<string, string>; body: string; error?: string }[];
  calls: { name: string; input: unknown; value?: unknown; error?: string }[];
};

/** A replay's answer to a call out: the first one not used yet of the same kind and address — none: the run reached what wasn't recorded. */
function fromTape<T extends { used?: boolean }>(list: T[], same: (x: T) => boolean, what: string): T {
  const hit = list.find((x) => !x.used && same(x));
  if (!hit) throw new Error(`Not in the recording: ${what} — the run went where the recorded one didn't (a test's recording lacks it).`);
  hit.used = true;
  return hit;
}

// (turbopackIgnore: a file run at runtime, not a module of the build — the production build fails to resolve it otherwise.)
const DRIVER_RUNNER = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "plugins", "workspace", "lambdas", "driver-runner.mjs");

/** What a driver gets besides the job: the account's automation Chrome and Zeff's generic Chrome helper (scripts/chrome-cdp.mjs). */
async function driverJob(): Promise<{ cdp: string; chromeHelper: string; commands: Record<string, string> }> {
  const { automationCdp } = await import("@/plugins/drivers");
  const { pathToFileURL } = await import("node:url");
  // (uv and uvx where this computer has them, even when Zeff's own PATH doesn't — what context.resolveCommand answers)
  const { resolveBareCommand } = await import("@/lib/prerequisites-shared");
  return { cdp: automationCdp(), commands: { uvx: resolveBareCommand("uvx"), uv: resolveBareCommand("uv") }, chromeHelper: pathToFileURL(path.join(/*turbopackIgnore: true*/ process.cwd(), "scripts", "chrome-cdp.mjs")).href };
}

const RUNNER = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "plugins", "workspace", "lambdas", "runner.mjs");
const MAX_BODY = 5_000_000;
/**
 * How many run at once — per lane, so what you look at never waits behind the background: "view" (what a screen reads: its <data lambda>),
 * "driver" (a connector's session in Chrome for something you asked: a deploy checked, a message sent), "sync" (a connector's session a
 * sync flow runs — a mail sync takes minutes; never in the way of what you asked) and "background" (the rest: flows on a schedule, AI steps).
 * One lane: a view waited for minutes while four long syncs held every place.
 */
type Lane = "view" | "driver" | "sync" | "background";
/** What a screen reads waits at most this long, whatever a function may take in the background (its timeoutMs, up to 30 minutes). */
export const VIEW_TIMEOUT_MS = 120_000;
const PARALLEL: Record<Lane, number> = { view: 4, driver: 3, sync: 3, background: 4 };
const lanes: Record<Lane, { running: number; queue: (() => void)[] }> = { view: { running: 0, queue: [] }, driver: { running: 0, queue: [] }, sync: { running: 0, queue: [] }, background: { running: 0, queue: [] } };
const slot = async (lane: Lane) => {
  const l = lanes[lane];
  if (l.running >= PARALLEL[lane]) await new Promise<void>((res) => l.queue.push(res));
  l.running++;
  return () => {
    l.running--;
    l.queue.shift()?.();
  };
};

/** The secrets a lambda may read: your Studio secrets, and an external plugin's lambda its plugin's settings — only those it names. */
export function secretsFor(m: Pick<LambdaManifest, "secrets">, plugin?: string): Record<string, string> {
  const all: Record<string, string> = { ...secretValues() };
  // An external plugin's lambda: its plugin's settings (lib/ext/plugin-settings.ts) — its own, never another plugin's — over yours.
  if (plugin?.startsWith("ext:")) Object.assign(all, extSettingsFor(plugin.slice(4)));
  return Object.fromEntries((m.secrets ?? []).filter((k) => all[k]).map((k) => [k, all[k]]));
}

/**
 * The kernel's automated Chrome (lib/web/browser.ts) for a lambda: only an external plugin's, only while it is on and you granted it the
 * `browser` permission (it clicks and types on public sites), only an address its lambda.json allows — and the driver's own check of
 * every address the page loads (never the machine's own network).
 */
async function browse(m: LambdaManifest, input: unknown, plugin?: string) {
  const p = plugin?.startsWith("ext:") ? getPlugin(plugin.slice(4)) : undefined;
  if (!p?.enabled || !p.permissions.has("browser")) throw new Error("Opening pages in a browser needs the plugin's “browser” permission (granted when you switch the plugin on).");
  const i = (input && typeof input === "object" ? input : {}) as { url?: unknown; steps?: unknown; maxChars?: unknown };
  const url = await checkedUrl(String(i.url ?? ""), { web: m.web ?? [] });
  const { browserOpen, MAX_STEPS } = await import("@/lib/web/browser");
  const steps = (Array.isArray(i.steps) ? i.steps : []).slice(0, MAX_STEPS).flatMap((x) => {
    const o = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
    return ["click", "fill", "press", "wait", "scroll"].includes(String(o.action)) ? [{ action: o.action as "click", ...(typeof o.target === "string" ? { target: o.target } : {}), ...(typeof o.text === "string" ? { text: o.text } : {}) }] : [];
  });
  const opts = { steps, maxChars: Math.min(40000, Math.max(1000, Number(i.maxChars) || 12000)) };
  // (Tests: a stand-in for the Chrome — the driver itself is tested on its own, tests/browser-plugin.test.ts.)
  const stand = (globalThis as { __zeffBrowseStandIn?: typeof browserOpen }).__zeffBrowseStandIn;
  return (stand ?? browserOpen)(url.toString(), opts);
}

/** The user's language now ("de", "en" …): a lambda says things in it (context.language). */
function languageNow(): string {
  try {
    return getLanguage();
  } catch {
    return "en";
  }
}

/** An external plugin's settings as a lambda's secrets: the values set, as text. */
function extSettingsFor(pluginId: string): Record<string, string> {
  const p = getPlugin(pluginId);
  if (!p?.enabled) return {};
  const v = pluginSettings(pluginId, p.manifest);
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== "").map(([k, x]) => [k, String(x)]));
}

const hide = (s: string, secrets: Record<string, string>) => Object.values(secrets).filter((v) => v.length >= 4).reduce((acc, v) => acc.split(v).join("•••"), s);
const safeName = (n: string) => n.replace(/[^a-z0-9._-]/g, "_");

/** The npm executable (npm.cmd on Windows), or null where there is none. */
const npmBin = () => (process.platform === "win32" ? "npm.cmd" : "npm");

/** Its dependencies installed into its folder (once per set of them): what npm said. */
export async function installDeps(dir: string, deps: Record<string, string>): Promise<{ ok: boolean; log: string }> {
  const marker = path.join(dir, ".installed");
  if (!Object.keys(deps).length || fs.existsSync(marker)) return { ok: true, log: "" };
  return new Promise((resolve) => {
    let log = "";
    const p = spawn(npmBin(), ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", "--no-package-lock", "--loglevel=error"], { cwd: dir, shell: process.platform === "win32", env: { ...process.env, npm_config_update_notifier: "false" } });
    p.stdout.on("data", (d) => (log += String(d)));
    p.stderr.on("data", (d) => (log += String(d)));
    const timer = setTimeout(() => p.kill(), 180000);
    p.on("error", (e) => (clearTimeout(timer), resolve({ ok: false, log: `npm isn't on this computer (${e.message}) — a lambda with dependencies needs Node.js with npm installed.` })));
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) fs.writeFileSync(marker, new Date().toISOString());
      resolve({ ok: code === 0, log: log.slice(-8000) || (code === 0 ? "installed" : `npm ended with ${code}`) });
    });
  });
}

/** Its folder for this version: the files, a package.json, the dependencies. */
export async function materialize(l: Lambda): Promise<{ dir: string; install: { ok: boolean; log: string } }> {
  const deps = l.manifest.dependencies ?? {};
  const hash = crypto.createHash("sha1").update(JSON.stringify([l.files, deps])).digest("hex").slice(0, 16);
  const base = path.join(dataDir(), "lambdas", safeName(l.manifest.name));
  const dir = path.join(base, hash);
  if (!fs.existsSync(path.join(dir, "index.mjs"))) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [f, code] of Object.entries(l.files)) fs.writeFileSync(path.join(dir, f), code);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: safeName(l.manifest.name).replace(/\./g, "-"), private: true, type: "module", dependencies: deps }, null, 2));
    // (The older versions go, the three newest stay.)
    try {
      const old = fs.readdirSync(base).map((d) => ({ d, t: fs.statSync(path.join(base, d)).mtimeMs })).sort((a, b) => b.t - a.t).slice(3);
      for (const o of old) fs.rmSync(path.join(base, o.d), { recursive: true, force: true });
    } catch {
      // (In use: next time.)
    }
  }
  return { dir, install: await installDeps(dir, deps) };
}

/** A fetch of the lambda's, done here: the address checked (each redirect too), 5 MB at most, the answer whole. */
async function proxyFetch(m: LambdaManifest, req: { url: string; method?: string; headers?: Record<string, string>; body?: string; bodyBase64?: string }, resolve?: (host: string) => Promise<string[]>) {
  const perms: FlowPermissions = { web: m.web ?? [] };
  let url = await checkedUrl(req.url, perms, resolve);
  const method = (req.method ?? "GET").toUpperCase();
  for (let hop = 0; hop < 5; hop++) {
    const r = await fetch(url, { method, headers: { "user-agent": "Zeff/0.1 (personal app; https://getzeff.com)", ...(req.headers ?? {}) }, body: method === "GET" || method === "HEAD" ? undefined : typeof req.bodyBase64 === "string" ? Buffer.from(req.bodyBase64, "base64") : req.body, redirect: "manual", signal: AbortSignal.timeout(20000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) {
      url = await checkedUrl(new URL(r.headers.get("location")!, url).toString(), perms, resolve);
      continue;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BODY) throw new Error(`${url.hostname}: the answer is larger than 5 MB.`);
    return { status: r.status, statusText: r.statusText, headers: Object.fromEntries([...r.headers].filter(([k]) => !/^set-cookie$/i.test(k))), body: buf.toString("base64") };
  }
  throw new Error("Too many redirects.");
}

/** A Zeff function the lambda named: one that changes nothing, with the lambda's web. */
async function proxyCall(m: LambdaManifest, name: string, input: unknown, plugin?: string) {
  // (the one gate: src/os/rights.ts — named in its lambda.json, and, once it is found below, only reading)
  const gate = (await import("@/os/rights")).whyNot;
  const named = gate({ kind: "lambda", zeff: m.zeff ?? [] }, name);
  if (named) throw new Error(named);
  if (name === "web.browse") return browse(m, input, plugin);
  // (a kernel action by its row, a core.* primitive, or a capability declared in the database — the lambda's own grants bind it)
  ensureDeclared();
  const a = resolveAction(name, async () => {
    throw new Error("A lambda can't run a capability that is a program of flow nodes — use one that wraps a primitive, or call a flow.");
  });
  if (!a) throw new Error(`There is no Zeff function “${name}”.`);
  const why = gate({ kind: "lambda", zeff: m.zeff ?? [], asked: name }, a);
  if (why) throw new Error(why);
  // (an external plugin's lambda reads its own plugin's stores — it never writes: store.put is refused above)
  const own = plugin?.startsWith("ext:") ? ((getPlugin(plugin.slice(4))?.manifest.contributes as { stores?: { name: string }[] } | undefined)?.stores ?? []).map((x) => `${plugin.slice(4)}.${x.name}`) : [];
  // (and its own plugin's sign-ins: a fresh access token — oauth.token — for the calls its fetch makes)
  const ownOauth = plugin?.startsWith("ext:") ? ((getPlugin(plugin.slice(4))?.manifest.contributes as { oauth?: { id: string }[] } | undefined)?.oauth ?? []).map((x) => `${plugin.slice(4)}.${x.id}`) : [];
  const perms: FlowPermissions = { web: m.web ?? [], ai: true, ...(own.length ? { store: own } : {}), ...(ownOauth.length ? { oauth: ownOauth } : {}), ...(m.sql?.length ? { sql: m.sql } : {}), ...(m.sqlMaxRows ? { sqlMaxRows: m.sqlMaxRows } : {}) };
  return a.run((input && typeof input === "object" ? input : {}) as Record<string, unknown>, {
    flow: `lambda:${m.name}`,
    runId: null,
    dryRun: false,
    perms,
    web: (u) => checkedUrl(u, perms),
    canWrite: () => {
      throw new Error("A lambda doesn't write.");
    },
    may: () => undefined,
    log: () => undefined,
  });
}

/** A lambda run with this event: what it returned (unchecked — see invokeLookup / invokeFunction), its log, how long it took. */
/** Where a driver lambda may run: called as a driver (driver.call — the flow allowed it), a plugin's only while granted exec. Null: it may. */
function driverRefused(l: Lambda, asDriver: boolean): string | null {
  if (!asDriver) return `“${l.manifest.name}” is a driver: only a flow calls it, through driver.call with its driver permission.`;
  if (l.plugin?.startsWith("ext:")) {
    const p = getPlugin(l.plugin.slice(4));
    if (!p?.enabled || !p.permissions.has("exec")) return `The plugin ${l.plugin.slice(4)} may not run programs — its “exec” permission isn't granted (switch it on again to grant it).`;
  }
  return null;
}

/**
 * A lambda's process takes long to start (Node and its permission model, a second or more on a PC with a virus scanner), and a flow
 * runs several lambdas one after the other. So the next process for a lambda is started as soon as one is taken and waits, idle,
 * for its job (lambdas/runner.mjs gets the job by message): the next run starts at once. Each process still runs one job and ends —
 * nothing is shared between runs. Idle ones end after ten minutes (a panel opened within a sitting finds one warm); at most 16 wait.
 */
const warm = new Map<string, { child: ChildProcess; timer: NodeJS.Timeout }>();
const forkSandboxed = (runner: string, dir: string, memoryMb: number): ChildProcess =>
  fork(/*turbopackIgnore: true*/ runner, [], {
    execPath: process.execPath,
    execArgv: ["--permission", `--allow-fs-read=${dir}${path.sep}`, `--allow-fs-read=${runner}`, `--max-old-space-size=${memoryMb}`, "--disallow-code-generation-from-strings"],
    cwd: dir,
    env: { ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}), NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
const setRef = (c: ChildProcess, on: boolean) => {
  for (const h of [c, c.stdout, c.stderr, c.channel] as ({ ref?: () => void; unref?: () => void } | null | undefined)[]) (on ? h?.ref : h?.unref)?.call(h);
};
function warmUp(runner: string, dir: string, memoryMb: number): void {
  const key = `${runner}|${dir}|${memoryMb}`;
  if (warm.has(key) || warm.size >= 16) return;
  const child = forkSandboxed(runner, dir, memoryMb);
  const drop = () => {
    const w = warm.get(key);
    if (w?.child === child) (clearTimeout(w.timer), warm.delete(key));
  };
  child.on("error", drop);
  child.on("exit", drop);
  child.stderr?.resume();
  setRef(child, false); // (an idle one doesn't keep the program alive)
  const timer = setTimeout(() => (drop(), child.kill()), 600_000);
  timer.unref();
  warm.set(key, { child, timer });
}
function takeSandboxed(runner: string, dir: string, memoryMb: number): ChildProcess {
  const key = `${runner}|${dir}|${memoryMb}`;
  const w = warm.get(key);
  let child: ChildProcess | null = null;
  if (w) {
    clearTimeout(w.timer);
    warm.delete(key);
    child = w.child.connected && w.child.exitCode === null ? w.child : null;
    if (child) setRef(child, true);
  }
  // (the next one starts while this one runs)
  setTimeout(() => warmUp(runner, dir, memoryMb), 0);
  return child ?? forkSandboxed(runner, dir, memoryMb);
}

/**
 * A lambda's sandbox process started ahead, nothing run (a view says which lambdas its closed panels would ask — the first click then
 * finds a process waiting instead of paying Node's start, a second or more with a virus scanner). Only function lambdas; never throws.
 */
export async function prewarmLambda(l: Lambda): Promise<void> {
  try {
    if (l.held || l.manifest.kind !== "function") return;
    const { dir, install } = await materialize(l);
    if (install.ok) warmUp(RUNNER(), dir, l.manifest.memoryMb ?? 128);
  } catch {
    // warming is a favor: a failure surfaces when the lambda really runs
  }
}

/**
 * Played through (a change's check, rsi/change.ts): while it runs, the lambdas named are played — from an empty recording, so with no
 * network and nothing done, also when the AI wrote them and they are switched off — wherever something calls them: a flow's
 * lambda.invoke (a dry run), another lambda's zeff.call("lambda.invoke") in its replay. So a dependent's test meets the block as it is
 * now, not the answer its own recording kept.
 */
const through = ((globalThis as { __zeffPlayedThrough?: AsyncLocalStorage<Set<string>> }).__zeffPlayedThrough ??= new AsyncLocalStorage<Set<string>>());
export const withPlayedThrough = <T>(names: string[], fn: () => Promise<T>): Promise<T> => through.run(new Set([...(through.getStore() ?? []), ...names]), fn);
const EMPTY_TAPE = (): LambdaTape => ({ fetches: [], calls: [] });

/** A lambda run with this event — and noted as one use (lib/usage: its name, how long, whether it failed; never the event or the result). */
export async function runLambda(l: Lambda, event: unknown, opts: { resolve?: (host: string) => Promise<string[]>; asDriver?: boolean; /** How it was started (a view reading its data: "view") and from which Workspace page (its number) — for what is noted only. */ via?: string; page?: string; /** A sync's driver session: its own lane (slot). */ background?: boolean; /** Played again from a recording (a test, a repair's check): every call out answered from it — no network, nothing done; also when it is switched off; never a problem. */ replay?: LambdaTape; /** Its recording wanted back (a test made from a real run). */ keepTape?: boolean; /** Made-up secrets for a replay (a test's — never real ones). */ secrets?: Record<string, string> } = {}): Promise<LambdaRun> {
  if (opts.replay) return runLambdaNow(l, event, opts);
  const { tape, ...r } = await runLambdaKept(l, event, opts);
  // (its recording goes with its problem, or to who asked for it — not along with every answer)
  return opts.keepTape && tape ? { ...r, tape } : r;
}

async function runLambdaKept(l: Lambda, event: unknown, opts: Parameters<typeof runLambda>[2] & object): Promise<LambdaRun> {
  const r = await noted({ kind: "lambda", name: l.manifest.name, via: opts.via ?? "", ref: opts.page }, () => runLambdaNow(l, event, opts), (r) => !r.ok);
  // A failure is a problem of the function (lib/problems — with its stack and log, for the AI to repair); a run that went well ends it.
  // (held — switched off because the AI wrote it — is no failure of the function: it waits for you)
  if (r.ok) partWentWell("lambda", l.manifest.name);
  else if (!l.held)
    recordProblem({
      kind: "lambda",
      ref: l.manifest.name,
      title: `Function “${l.manifest.label || l.manifest.name}” failed`,
      href: `/studio?lambda=${encodeURIComponent(l.manifest.name)}`,
      error: r.error,
      // (its situation: the event and what its calls got — a test plays it again: red now, green once repaired)
      detail: { ...(r.stack ? { stack: r.stack } : {}), ...(r.logs.length ? { logs: r.logs } : {}), ...(opts.via ? { via: opts.via } : {}), ...(l.plugin ? { note: `Part of the plugin ${l.plugin}.` } : {}), situation: { lambda: l.manifest.name, event: event as never, ...(r.tape ? { tape: r.tape as never } : {}) } },
    });
  return r;
}

async function runLambdaNow(l: Lambda, event: unknown, opts: { resolve?: (host: string) => Promise<string[]>; asDriver?: boolean; via?: string; background?: boolean; replay?: LambdaTape; secrets?: Record<string, string> }): Promise<LambdaRun> {
  const t0 = Date.now();
  // (a replay does nothing for real — no network, every call answered from its recording: a function switched off may be played; a
  // driver, outside the sandbox, never)
  if (opts.replay && l.manifest.kind === "driver") return { ok: false, error: "A driver isn't played from a recording (it runs outside the sandbox).", logs: [], ms: 0 };
  const replay = opts.replay ? { fetches: opts.replay.fetches.map((x) => ({ ...x })), calls: opts.replay.calls.map((x) => ({ ...x })) } : null;
  const tape: LambdaTape = { fetches: [], calls: [] };
  // (taken now: the process's messages come in another context)
  const played = through.getStore();
  // What the AI wrote is inert until you switch it on (the Studio tries it out as it is in the editor: that never comes here held).
  if (l.held && !replay) return { ok: false, error: `The function “${l.manifest.name}” was written by the AI and is switched off — look at it in the Studio (Functions) and switch it on there.`, logs: [], ms: 0 };
  const driver = l.manifest.kind === "driver";
  if (driver) {
    const no = driverRefused(l, opts.asDriver === true);
    if (no) return { ok: false, error: no, logs: [], ms: 0 };
  }
  const secrets = opts.replay && opts.secrets ? opts.secrets : secretsFor(l.manifest, l.plugin);
  const { dir, install } = await materialize(l);
  if (!install.ok) return { ok: false, error: `Its dependencies couldn't be installed: ${install.log}`, logs: [], ms: Date.now() - t0 };
  const release = await slot(driver ? (opts.background ? "sync" : "driver") : opts.via === "view" ? "view" : "background");
  const limit = opts.via === "view" ? Math.min(l.manifest.timeoutMs ?? 20000, VIEW_TIMEOUT_MS) : (l.manifest.timeoutMs ?? 20000);
  // What it asked of Zeff (an AI answer above all) ends with it: a stopped run's calls were answered for nobody, and paid for.
  const stop = new AbortController();
  try {
    // (a driver: the account's automation Chrome and where uv is — worked out here, the Promise below isn't async)
    const driverExtra = driver ? await driverJob() : {};
    const driverEnv = driver ? (await import("@/plugins/drivers")).automationEnv() : {};
    return await new Promise<LambdaRun>((resolve) => {
      const runner = driver ? DRIVER_RUNNER() : RUNNER();
      // (a driver: not sandboxed — the account's Chrome and the network, as a plugin's program; a lambda: its own folder only)
      const child = driver
        ? fork(/*turbopackIgnore: true*/ runner, [], { execPath: process.execPath, execArgv: [`--max-old-space-size=${Math.max(256, l.manifest.memoryMb ?? 256)}`], cwd: dir, env: { ...process.env, ...driverEnv, NODE_ENV: "production" }, stdio: ["ignore", "pipe", "pipe", "ipc"] })
        : takeSandboxed(runner, dir, l.manifest.memoryMb ?? 128);
      let stderr = "";
      child.stderr?.on("data", (d) => (stderr = (stderr + String(d)).slice(-4000)));
      let done = false;
      const finish = (r: LambdaRun) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stop.abort();
        if (child.exitCode === null) child.kill();
        // (what its calls got, with its secrets' values hidden)
        const kept = tape.fetches.length || tape.calls.length ? { tape: JSON.parse(hide(JSON.stringify(tape), secrets)) as LambdaTape } : {};
        resolve(r.ok ? { ...r, ...kept } : { ...r, error: hide(r.error, secrets), logs: r.logs.map((x) => hide(x, secrets)), ...(r.stack ? { stack: hide(r.stack, secrets) } : {}), ...kept });
      };
      const timer = setTimeout(() => finish({ ok: false, error: `took longer than ${limit / 1000} s (stopped)`, logs: [], ms: Date.now() - t0 }), limit);
      child.on("message", (msg: { type?: string; id?: number; ok?: boolean; result?: unknown; error?: string; stack?: string; logs?: string[]; ms?: number; url?: string; method?: string; headers?: Record<string, string>; body?: string; bodyBase64?: string; name?: string; input?: unknown }) => {
        if (msg.type === "done") return finish(msg.ok ? { ok: true, result: msg.result, logs: (msg.logs ?? []).map((x) => hide(x, secrets)), ms: Date.now() - t0 } : { ok: false, error: msg.error ?? "failed", stack: msg.stack, logs: msg.logs ?? [], ms: Date.now() - t0 });
        const answer = (p: Promise<unknown>) =>
          p.then(
            (value) => !done && child.connected && child.send({ id: msg.id, value }),
            (e: unknown) => !done && child.connected && child.send({ id: msg.id, error: hide(e instanceof Error ? e.message : String(e), secrets) }),
          );
        if (msg.type === "fetch") {
          const method = String(msg.method ?? "GET").toUpperCase();
          const url = String(msg.url);
          // (played: its answer from the recording — else asked, and recorded)
          const got = replay
            ? Promise.resolve().then(() => {
                const x = fromTape(replay.fetches as (LambdaTape["fetches"][number] & { used?: boolean })[], (f) => f.method === method && f.url === url, `${method} ${url}`);
                if (x.error) throw new Error(x.error);
                return { status: x.status, statusText: x.statusText ?? "", headers: x.headers ?? {}, body: x.body };
              })
            : proxyFetch(l.manifest, { url, method: msg.method, headers: msg.headers, body: msg.body, bodyBase64: msg.bodyBase64 }, opts.resolve);
          void answer(
            got.then(
              (a) => (tape.fetches.push({ method, url, status: a.status, statusText: a.statusText, headers: a.headers, body: a.body }), a),
              (e: unknown) => {
                tape.fetches.push({ method, url, status: 0, body: "", error: e instanceof Error ? e.message : String(e) });
                throw e;
              },
            ),
          );
        } else if (msg.type === "call") {
          const name = String(msg.name);
          const inner = msg.input && typeof msg.input === "object" ? (msg.input as { name?: unknown; event?: unknown }) : {};
          const playIt = replay && played && name === "lambda.invoke" && typeof inner.name === "string" && played.has(inner.name);
          const got = playIt
            ? through.run(played, () => invokeLambda(String(inner.name), inner.event ?? {})).then((r) => {
                if (!r.ok) throw new Error(r.error);
                return r.result;
              })
            : replay
            ? Promise.resolve().then(() => {
                const calls = replay.calls as (LambdaTape["calls"][number] & { used?: boolean })[];
                // (the same input first; else the next call of that name — an input with the time in it differs each run)
                const same = calls.some((c) => !c.used && c.name === name && JSON.stringify(c.input) === JSON.stringify(msg.input));
                const x = fromTape(calls, (c) => c.name === name && (!same || JSON.stringify(c.input) === JSON.stringify(msg.input)), `the Zeff function ${name}`);
                if (x.error) throw new Error(x.error);
                return x.value;
              })
            : Promise.resolve().then(() => withAbort(stop, () => proxyCall(l.manifest, name, msg.input, l.plugin)));
          void answer(
            got.then(
              (value) => (tape.calls.push({ name, input: msg.input, value }), value),
              (e: unknown) => {
                tape.calls.push({ name, input: msg.input, error: e instanceof Error ? e.message : String(e) });
                throw e;
              },
            ),
          );
        }
      });
      child.on("exit", (code) => {
        const ended = () => finish({ ok: false, error: `the process ended (${code ?? "killed"})${stderr ? `: ${stderr.trim().split("\n").slice(-3).join(" ")}` : ""}`, logs: [], ms: Date.now() - t0 });
        // (What it sent last — its result — may still lie unread: when this process was busy, Node tells the end first.)
        if (done || !child.connected) return void setImmediate(ended);
        child.once("disconnect", () => setImmediate(ended));
        setTimeout(ended, 2000).unref();
      });
      child.on("error", (e) => finish({ ok: false, error: e.message, logs: [], ms: Date.now() - t0 }));
      child.send({ type: "job", dir, name: l.manifest.name, event, secrets, timeoutMs: limit, language: languageNow(), ...driverExtra });
    });
  } finally {
    release();
  }
}

/** A lookup lambda's search: its hits, checked. */
export async function lookupSearch(name: string, query: string, language: string, opts: { resolve?: (host: string) => Promise<string[]> } = {}): Promise<LookupHitOut[]> {
  const l = getLambda(name);
  if (!l || l.manifest.kind !== "lookup") throw new Error(`There is no lookup lambda “${name}”.`);
  const r = await runLambda(l, { mode: "search", query, language }, opts);
  if (!r.ok) throw new Error(r.error);
  const c = checkHits(r.result);
  if (!c.ok) throw new Error(`${name} returned what a search can't: ${c.problems.slice(0, 3).join("; ")}`);
  return c.value;
}

/** A lookup lambda's details: one hit's fields, checked against its manifest. */
export async function lookupDetails(name: string, id: string, language: string, opts: { resolve?: (host: string) => Promise<string[]> } = {}): Promise<Record<string, FieldValue>> {
  const l = getLambda(name);
  if (!l || l.manifest.kind !== "lookup") throw new Error(`There is no lookup lambda “${name}”.`);
  const r = await runLambda(l, { mode: "details", id, language }, opts);
  if (!r.ok) throw new Error(r.error);
  const c = checkFields(r.result, l.manifest);
  if (!c.ok) throw new Error(`${name} returned what its manifest doesn't say: ${c.problems.slice(0, 3).join("; ")}`);
  return c.value;
}

/** Any lambda run, its output checked (a lookup's by its mode, a function's against its schema). */
export async function invokeLambda(name: string, event: unknown, opts: { resolve?: (host: string) => Promise<string[]>; asDriver?: boolean; /** A sync's driver session: its own lane. */ background?: boolean } = {}): Promise<LambdaRun & { problems?: string[] }> {
  const l = getLambda(name);
  if (!l) throw new Error(`There is no lambda “${name}”.`);
  const r = await runLambda(l, event, through.getStore()?.has(name) ? { ...opts, replay: EMPTY_TAPE() } : opts);
  if (!r.ok) return r;
  const mode = (event as { mode?: string } | null)?.mode;
  const problems = l.manifest.kind === "lookup" ? (mode === "search" ? checkHits(r.result) : checkFields(r.result, l.manifest)) : l.manifest.output ? { ok: false as const, problems: checkSchema(r.result, l.manifest.output) } : { ok: true as const };
  const list = "problems" in problems ? problems.problems : [];
  return list.length ? { ok: false, error: `Its output doesn't fit: ${list.slice(0, 3).join("; ")}`, problems: list, logs: r.logs, ms: r.ms } : r;
}
