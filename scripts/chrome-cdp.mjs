/**
 * Attaching Playwright to the user's debug Chrome (the one `npm run chrono:chrome` starts).
 * Shared by every browser driver (src/plugins/<id>/driver.mjs) and scripts/chrono-mcp.mjs.
 *
 * connectOverCDP attaches to EVERY open tab and waits for each, so a single tab that doesn't
 * answer — a frozen/hung tab or one stuck on a dialog (seen with an idle "New Tab" page) — makes
 * the whole attach time out with an opaque error. So first ping each tab over its own CDP socket;
 * the ones that stay silent (after being woken) are closed and opened anew at their address
 * (replaceTabs), so one stuck tab no longer stops every driver. One that won't even close is LEFT OUT
 * of the attach — a local filter between Playwright and Chrome (cdp-filter.mjs) hides it; without
 * that filter (another Playwright) it fails fast, naming the tab, as it did before.
 * When Chrome isn't running at all, start it (with the page the tool needs) instead.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { NO_BROWSER_MESSAGE, chromeProfileDir, findBrowser } from "./browser-find.mjs";
import { bridgeLaunch, bridgedPort } from "./cdp-endpoint.mjs";
import { startCdpFilter } from "./cdp-filter.mjs";

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
};

/**
 * Run `fn` holding the lock for one app's tab ("Chrono", "Outlook"), across processes: each
 * run reloads its tab and pages through weeks, so a second run waits for the first (up to
 * 2.5 min) rather than reloading the tab under it. A lock whose process is gone is stale — one whose
 * process lives only past an hour (a hung driver: the longest run, a WhatsApp history, stops at 45
 * minutes). Per account's Chrome (its debug port): two accounts' Chromes don't wait for each other.
 */
export async function withTabLock(app, tool, fn, debug = () => {}) {
  const port = /:(\d+)/.exec(process.env.CHRONO_CDP_ENDPOINT || "")?.[1] ?? "9222";
  const file = path.join(os.tmpdir(), `zeff-${app.toLowerCase()}-${port}-mcp.lock`);
  const until = Date.now() + 150000;
  for (;;) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, tool, at: Date.now() }), { flag: "wx" });
      break;
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      let holder = null;
      try {
        holder = JSON.parse(readFileSync(file, "utf8"));
      } catch {}
      if (!holder || !isAlive(holder.pid) || Date.now() - holder.at > 60 * 60000) {
        try {
          unlinkSync(file);
        } catch {}
        continue;
      }
      if (Date.now() > until) {
        throw new Error(`${app} is busy with another run (${holder.tool}, started ${new Date(holder.at).toLocaleTimeString()}) — try again when it's done.`);
      }
      debug(`waiting for ${holder.tool} (pid ${holder.pid}) to finish`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      if (JSON.parse(readFileSync(file, "utf8")).pid === process.pid) unlinkSync(file);
    } catch {}
  }
}

/**
 * The socket a tab is asked over: Playwright's own WebSocket client (the `ws` package, plain sockets), else Node's. Node's (undici) left a
 * handle half-closed after two tabs' sockets in one process: the process then died on Windows with Node's own assertion (UV_HANDLE_CLOSING)
 * instead of ending.
 */
const TabSocket = (() => {
  try {
    const u = createRequire(import.meta.url)("playwright-core/lib/utilsBundle");
    return typeof u.ws === "function" ? u.ws : WebSocket;
  } catch {
    return WebSocket;
  }
})();

/** Ask one tab to evaluate 1+1; resolves false when it doesn't answer within `ms`. */
function pingTab(wsUrl, ms) {
  return new Promise((resolve) => {
    let ws;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      closeThen(ws, () => resolve(ok));
    };
    const timer = setTimeout(() => done(false), ms);
    try {
      ws = new TabSocket(wsUrl);
    } catch {
      done(false);
      return;
    }
    ws.onerror = () => done(false);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "1+1", returnByValue: true } }));
    ws.onmessage = (m) => {
      try {
        if (JSON.parse(String(m.data)).id === 1) done(true);
      } catch { /* not ours */ }
    };
  });
}

/**
 * Tabs that don't answer: each is brought to the front (what un-freezes a tab Chrome put to sleep) and asked
 * again. The ones that still don't answer. Nothing is closed or changed in them. `ping`/`activate` are
 * there for the tests.
 */
export async function wakeTabs(cdp, tabs, { ping = pingTab, activate = (t) => fetch(`${cdp.replace(/\/+$/, "")}/json/activate/${t.id}`, { signal: AbortSignal.timeout(3000) }) } = {}) {
  const still = [];
  for (const t of tabs) {
    try {
      await activate(t);
    } catch {
      // not to be woken: asked anyway
    }
    if (!(await ping(t.webSocketDebuggerUrl, 6000))) still.push(t);
  }
  return still;
}

/** `ws` closed, then `then()` — once it is (at most a second later): nothing of it is left half-closed when a driver's process ends. */
function closeThen(ws, then) {
  if (!ws || ws.readyState === 3) return void then();
  const after = setTimeout(then, 1000);
  ws.onclose = () => (clearTimeout(after), then());
  try {
    ws.close();
  } catch {
    clearTimeout(after);
    then();
  }
}

/** One tab's own CDP socket: `expression` evaluated there (awaited, its value as JSON). What it throws is thrown; no answer within `ms`, a refusal or a socket closed first: an error. */
function tabEvaluate(wsUrl, expression, ms) {
  return new Promise((resolve, reject) => {
    let ws;
    let settled = false;
    const end = (f, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      closeThen(ws, () => f(v));
    };
    const timer = setTimeout(() => end(reject, new Error(`The tab didn't answer within ${Math.round(ms / 1000)} s.`)), ms);
    try {
      ws = new TabSocket(wsUrl);
    } catch (e) {
      end(reject, e);
      return;
    }
    ws.onerror = () => end(reject, new Error("The connection to the tab failed."));
    ws.onclose = () => end(reject, new Error("The tab closed before it answered."));
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    ws.onmessage = (m) => {
      let msg;
      try {
        msg = JSON.parse(String(m.data));
      } catch {
        return;
      }
      if (msg.id !== 1) return;
      if (msg.error) return end(reject, new Error(String(msg.error.message || "The tab refused it.")));
      const x = msg.result?.exceptionDetails;
      if (x) return end(reject, new Error(String(x.exception?.description || x.text || "It failed in the tab.").split("\n")[0]));
      end(resolve, msg.result?.result?.value ?? null);
    };
  });
}

const originOf = (u) => {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/**
 * `fn(arg)` run in an open tab of `origin` — the site's session goes along, as with page.evaluate (a site's API called as you) — over
 * that one tab's own CDP socket: nothing attached to the whole browser, no other tab asked, woken or touched, so it takes milliseconds
 * where connectToChrome takes seconds (every tab pinged, sleeping ones woken, all of them attached). A tab whose address `skip` refuses
 * (a sign-in page) isn't used; one Chrome put to sleep is brought to the front once. `fn` is self-contained (its source is sent) and
 * answers JSON. Answers { value, url } (url: where the tab is after it ran) — or null when Chrome isn't there or no tab of `origin`
 * answers: then go the long way (connectToChrome, a tab opened). What `fn` throws is thrown; a tab closed while it ran is an error, not
 * null (what it did may have happened). `deps` are there for the tests.
 *
 * `openUrl` (an address on `origin`): with Chrome there but no tab of `origin` answering, one is opened at it — by Chrome's own
 * /json/new, nothing attached — and `fn` runs there once it has loaded (within `loadMs`): a second, not the minutes of the long way.
 * The tab stays open for the next time. Landed on a page `skip` refuses (a sign-in), or one of its tabs is on such a page already (brought
 * to the front, none opened): { value: null, url, refused: true } — `fn` not run.
 */
export async function evaluateInTab(cdp, { origin, skip = () => false, timeout = 120000, openUrl, loadMs = 30000 } = {}, fn, arg, deps = {}) {
  const base = String(cdp).replace(/\/+$/, "");
  const {
    list = listTargets,
    ping = pingTab,
    activate = (t) => fetch(`${base}/json/activate/${t.id}`, { signal: AbortSignal.timeout(3000) }),
    evaluate = tabEvaluate,
    // (Chrome takes a new tab only by PUT since 111 — the one opened for the site before, when it is still there: reuseTab)
    open = (url) => reuseTab(base, url),
    wait = sleep,
  } = deps;
  const targets = await list(base).catch(() => null);
  if (!Array.isArray(targets) || !origin) return null;
  const tabs = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl && originOf(t.url) === origin && !skip(t.url));
  const expression = `(async () => { const f = (${String(fn)}); return { value: await f(${JSON.stringify(arg ?? null)}), url: location.href }; })()`;
  for (const t of tabs.slice(0, 3)) {
    if (!(await ping(t.webSocketDebuggerUrl, 2500))) {
      await Promise.resolve().then(() => activate(t)).catch(() => {});
      if (!(await ping(t.webSocketDebuggerUrl, 6000))) continue;
    }
    const r = await evaluate(t.webSocketDebuggerUrl, expression, timeout);
    return { value: r?.value ?? null, url: String(r?.url ?? t.url) };
  }
  if (!openUrl || originOf(openUrl) !== origin) return null;
  // (one of its tabs waits for a sign-in already: that one brought to the front and said — not one more opened at each try)
  const waiting = targets.find((t) => t.type === "page" && originOf(t.url) === origin && skip(t.url));
  if (waiting) {
    await Promise.resolve().then(() => activate(waiting)).catch(() => {});
    return { value: null, url: String(waiting.url), refused: true };
  }
  // (none to use: a tab of its own, opened by Chrome itself — then asked until its page has loaded, wherever it went: a sign-in, a redirect)
  const made = await Promise.resolve()
    .then(() => open(openUrl))
    .catch(() => null);
  if (!made?.webSocketDebuggerUrl) return null;
  const start = Date.now();
  const until = start + loadMs;
  let at = null;
  while (Date.now() < until) {
    at = await evaluate(made.webSocketDebuggerUrl, "(() => ({ state: document.readyState, url: location.href }))()", 3000).catch(() => null);
    // (a tab taken again and sent back may still show the page it was on for a moment: elsewhere counts once it had two seconds to go)
    if (at && at.state !== "loading" && /^https?:/.test(at.url ?? "") && (originOf(at.url) === origin || Date.now() - start > 2000)) break;
    at = null;
    await wait(150);
  }
  if (!at) return null;
  if (originOf(at.url) !== origin || skip(at.url)) return { value: null, url: String(at.url), refused: true };
  const r = await evaluate(made.webSocketDebuggerUrl, expression, timeout);
  return { value: r?.value ?? null, url: String(r?.url ?? at.url) };
}

/** Where the tabs Zeff opened are noted (per Chrome: its debug address), so the next time takes the same tab again. */
const openedFile = (cdp) => path.join(os.tmpdir(), `zeff-opened-tabs-${String(cdp).replace(/[^\w]+/g, "_").slice(-60)}.json`);

/**
 * A tab for `url`'s site that Zeff opens — the one it opened for that site before when it is still there (it may have gone on to a sign-in
 * elsewhere, the company's single sign-on, or to another page: then it is sent back to `url` and brought to the front), else a new one by
 * Chrome's own /json/new, noted. Not a tab more at every try: a tab that left its site was taken for none and another one opened (six
 * GitLab tabs, three sign-in pages). Answers the tab ({ id, url, webSocketDebuggerUrl }) or null. `deps` are there for the tests.
 */
export async function reuseTab(cdp, url, deps = {}) {
  const base = String(cdp).replace(/\/+$/, "");
  const site = originOf(url);
  if (!site) return null;
  const {
    list = listTargets,
    open = async (u) => (await fetch(`${base}/json/new?${encodeURI(u)}`, { method: "PUT", signal: AbortSignal.timeout(5000), headers: { connection: "close" } })).json(),
    activate = (t) => fetch(`${base}/json/activate/${t.id}`, { signal: AbortSignal.timeout(3000) }),
    go = (t, u) => tabEvaluate(t.webSocketDebuggerUrl, `(() => { location.assign(${JSON.stringify(u)}); return true; })()`, 5000),
    file = openedFile(base),
  } = deps;
  let noted = {};
  try {
    noted = JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch {
    // (none noted yet)
  }
  const all = await list(base).catch(() => null);
  if (!Array.isArray(all)) return null;
  const had = all.find((t) => t.id === noted[site] && t.type === "page" && t.webSocketDebuggerUrl);
  if (had) {
    if (originOf(had.url) !== site) await Promise.resolve().then(() => go(had, url)).catch(() => {});
    await Promise.resolve().then(() => activate(had)).catch(() => {});
    return had;
  }
  const made = await Promise.resolve().then(() => open(url)).catch(() => null);
  if (!made?.id) return null;
  try {
    writeFileSync(file, JSON.stringify({ ...noted, [site]: made.id }));
  } catch {
    // (not noted: the next try opens one more, as before)
  }
  return made;
}

/** Whether hung tabs are replaced: one or two, fewer than half of all (most of them silent: a busy Chrome, not hung tabs). */
export const replaceable = (hung, all) => hung > 0 && hung <= 2 && hung * 2 < all;

/**
 * Tabs that stay hung (after being woken): closed — Chrome's browser process does it, the tab's own frozen page
 * can't stop it — and each web page opened anew at its address, so the app is there again for the drivers (a
 * frozen Punch tab held up every sync of this Chrome; hidden instead, a driver opened a second one, a GitLab tab
 * each turn). Pages that aren't web pages (a new tab, chrome://) aren't reopened. The ones it couldn't close.
 * `close`/`open` are there for the tests.
 */
export async function replaceTabs(
  cdp,
  tabs,
  {
    // Closed only once it's gone from the list: a hung renderer can keep it "closing" for a while — and attached to then, it
    // holds the attach up as before (left out then, below).
    close = async (t) => {
      const base = cdp.replace(/\/+$/, "");
      if (!(await fetch(`${base}/json/close/${t.id}`, { signal: AbortSignal.timeout(5000) })).ok) return false;
      for (let i = 0; i < 20; i++) {
        if (!(await listTargets(base)).some((x) => x.id === t.id)) return true;
        await sleep(500);
      }
      return false;
    },
    // (Chrome takes a new tab only by PUT since 111.)
    open = (url) => fetch(`${cdp.replace(/\/+$/, "")}/json/new?${encodeURI(url)}`, { method: "PUT", signal: AbortSignal.timeout(5000) }),
  } = {},
) {
  const left = [];
  for (const t of tabs) {
    const closed = await Promise.resolve()
      .then(() => close(t))
      .catch(() => false);
    if (!closed) {
      left.push(t);
      continue;
    }
    if (/^https?:\/\//.test(t.url ?? "")) await Promise.resolve().then(() => open(t.url)).catch(() => {});
  }
  return left;
}

/** The filter that leaves the hung tabs out of the attach (null: there is none here — the caller fails as before). */
async function hungTabsFiltered(cdp, stuck) {
  try {
    const version = await (await fetch(`${cdp.replace(/\/+$/, "")}/json/version`, { signal: AbortSignal.timeout(5000) })).json();
    return await startCdpFilter(version.webSocketDebuggerUrl, new Set(stuck.map((t) => t.id)));
  } catch {
    return null;
  }
}

/** A problem attaching to the automation Chrome, worded for the user; the MCP tools pass it through as-is. */
export class ChromeConnectError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listTargets(cdp, ms = 5000) {
  // (connection: close — the list's connection kept open beside a tab's socket, a driver's process that then ends dies on Windows
  // with Node's own assertion, UV_HANDLE_CLOSING, instead of ending)
  const res = await fetch(`${cdp}/json/list`, { signal: AbortSignal.timeout(ms), headers: { connection: "close" } });
  return res.json();
}

/** Whether a failed request found nothing listening (the browser not running) — not one that only took too long (a busy browser). */
export function isRefused(e) {
  for (let x = e, i = 0; x && i < 4; x = x.cause, i++) {
    const code = x.code ?? x.errno;
    if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "ENOTFOUND" || code === "EADDRNOTAVAIL") return true;
    if (x.name === "TimeoutError" || x.name === "AbortError") return false;
  }
  return !/timeout|aborted/i.test(String(e?.message ?? e));
}

/**
 * Start the automation browser like `npm run chrono:chrome` (scripts/chrono-chrome.ps1): debug port + its
 * own profile (browser-find.mjs: %LOCALAPPDATA%\Zeff, ~/Library/Application Support/Zeff, ~/.local/share/zeff),
 * detached so it outlives this MCP process, opening `urls`. Chrome, else Edge (on every Windows 10/11),
 * Brave, Chromium — or the browser CHROME_PATH names.
 */
function launchChrome(port, urls) {
  const browser = findBrowser();
  if (!browser) throw new ChromeConnectError(`The automation browser isn't running. ${NO_BROWSER_MESSAGE}`);
  // An account of its own (Zeff's Accounts plugin): its own profile — its own sign-ins.
  const profile = chromeProfileDir();
  mkdirSync(profile, { recursive: true });
  const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", ...urls];
  const child = spawn(browser.path, args, { detached: true, stdio: "ignore" });
  child.on("error", () => {}); // not startable: the debug port never comes up, waitForLaunch says so
  child.unref();
}

/** After a launch: wait for the debug port, then (best effort) for each start page to arrive back from SSO. */
async function waitForLaunch(cdp, urls) {
  const hosts = urls.map((u) => new URL(u).host);
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 45000) {
    try {
      const pages = (await listTargets(cdp)).filter((t) => t.type === "page");
      up = true;
      if (hosts.every((h) => pages.some((p) => { try { return new URL(p.url).host === h; } catch { return false; } }))) {
        await sleep(1500); // let the app boot past its first render
        return;
      }
    } catch {
      // port not up yet
    }
    await sleep(500);
  }
  if (!up) throw new ChromeConnectError("Started the automation browser, but its debug port never came up — close its window (an already running Chrome / Edge with this profile can block it) and try again.");
  // Still on a sign-in page: carry on — the tool reports "not signed in" so you can sign in there.
}

/**
 * Attach to the automation Chrome. When it isn't running and `launchUrls` is given (Chrono /
 * Punch), start it first — so the export buttons work without "npm run chrono:chrome".
 */
export async function connectToChrome(cdp, { timeout = 20000, launchUrls = [] } = {}, deps = {}) {
  const { list = listTargets } = deps;
  let targets;
  try {
    // (A Chrome with many tabs can take seconds to list them while it is busy: it answers, only slowly — asked again with more time,
    // and said as busy, not as "not running", when it still doesn't. Only a port that refuses is a browser not running.)
    targets = await list(cdp).catch(async (e) => {
      if (!isRefused(e)) return list(cdp, 20000);
      await sleep(1500);
      return list(cdp);
    });
  } catch (e) {
    if (!isRefused(e)) throw new ChromeConnectError(`The automation browser is running but too busy to answer (${cdp} took longer than 20 s) — close tabs you don't need there, or wait a moment, and try again.`);
    const { hostname, port } = new URL(cdp);
    // In a container the browser is the host's: started by asking the bridge (scripts/chrome-bridge.mjs).
    const bridged = bridgedPort(cdp);
    if (!launchUrls.length || (!bridged && !["127.0.0.1", "localhost"].includes(hostname))) {
      throw new ChromeConnectError(
        `The automation browser isn't running (nothing answers on ${cdp}). Open Menu → Sign-ins in Zeff and use "Sign in" (that starts it), sign in to Chrono/Punch there if asked, and try again.`,
      );
    }
    if (bridged) await bridgeLaunch(bridged, launchUrls).catch((e) => { throw new ChromeConnectError(e.message); });
    else launchChrome(port || "9222", launchUrls);
    await waitForLaunch(cdp, launchUrls);
    targets = await listTargets(cdp);
  }
  const tabs = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
  const answers = await Promise.all(tabs.map((t) => pingTab(t.webSocketDebuggerUrl, 3000)));
  // A busy machine can hold Chrome up for a few seconds: those asked once more, with more time.
  const slow = tabs.filter((_, i) => !answers[i]);
  const again = slow.length ? (await sleep(1500), await Promise.all(slow.map((t) => pingTab(t.webSocketDebuggerUrl, 8000)))) : [];
  // Chrome freezes tabs that stay in the background for a while (Memory Saver): they answer again once
  // they're brought to the front — so wake them before giving up. (A really hung tab stays stuck.)
  const hung = await wakeTabs(cdp, slow.filter((_, i) => !again[i]));
  // Still hung: closed and opened anew (what was done by hand) — only one that won't close is left out below. Only a tab
  // hung on its own, though: most of them silent is a busy Chrome, not hung tabs — all of them reopened at once, Teams
  // didn't load again ("Hoppla"); those are left out as before.
  const stuck = replaceable(hung.length, tabs.length) ? await replaceTabs(cdp, hung) : hung;
  if (hung.length > stuck.length) {
    const names = hung.filter((t) => !stuck.includes(t)).map((t) => `“${t.title || t.url}”`).join(", ");
    process.stderr.write(`[chrome-cdp] closed (a web page opened anew) ${hung.length - stuck.length === 1 ? "a tab that wasn't" : "tabs that weren't"} responding: ${names}\n`);
    await sleep(1500); // the new ones under way before the attach
  }
  if (stuck.length) {
    const names = stuck.map((t) => `“${t.title || t.url}” (${t.url.slice(0, 60)})`).join(", ");
    // The rest is attached without them — through the filter that leaves them out.
    const proxy = await hungTabsFiltered(cdp, stuck);
    if (proxy) {
      process.stderr.write(`[chrome-cdp] left out ${stuck.length === 1 ? "a tab that isn't" : "tabs that aren't"} responding: ${names}\n`);
      const browser = await chromium.connectOverCDP(proxy.endpoint, { timeout }).catch((e) => {
        proxy.close();
        throw e;
      });
      const close = browser.close.bind(browser);
      browser.close = async () => {
        try {
          await close();
        } finally {
          proxy.close();
        }
      };
      browser.hungTabs = stuck.map((t) => ({ id: t.id, title: t.title, url: t.url }));
      return browser;
    }
    throw new ChromeConnectError(
      `A tab in the automation Chrome isn't responding: ${names}. Close ${stuck.length === 1 ? "that tab" : "those tabs"} (or dismiss any dialog open there) and try again.`,
    );
  }
  return chromium.connectOverCDP(cdp, { timeout });
}
