#!/usr/bin/env node
/**
 * Who is signed in at a site in the automation Chrome: your own session there (single sign-on, MFA, whatever your company has), asked
 * through the site's own "who am I" address (`me`: /rest/api/2/myself, /api/v4/user, …) in a tab of it. Nothing is typed, nothing is
 * read off a page, no token is made.
 *
 *   node scripts/browser-who.mjs '{"targets":[{"key":"gitlab","base":"https://git.example.com","me":"/api/v4/user"}],"open":false}'
 *
 * open=false — a check repeated while you sign in: only a tab already on the site is asked, over Chrome's debug connection to that one
 * tab (no other tab is touched, none brought to the front, none opened or moved); none there: { closed: true }; Chrome not running:
 * the same. open=true — a step's first look: a tab opened at the site when there is none (Chrome started when it isn't running) — a
 * company's single sign-on often signs you in there at once.
 *
 * Prints JSON { results: { <key>: { user?, signin?, closed?, error? } } } (user: signed in, as whom). The account's automation Chrome
 * comes from the environment (lib/drivers automationEnv: CHRONO_CDP_ENDPOINT).
 */
import { connectToChrome, reuseTab } from "./chrome-cdp.mjs";

const CDP = (process.env.CHRONO_CDP_ENDPOINT || "http://127.0.0.1:9222").replace(/\/+$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const originOf = (u) => {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/** Runs IN a tab of the site: who its API says is signed in. Self-contained. */
async function who(url) {
  try {
    const r = await fetch(url, { credentials: "same-origin", headers: { accept: "application/json" } });
    if (r.status === 401 || r.status === 403) return { signin: true };
    if (!r.ok) return { error: `answered ${r.status}` };
    const j = await r.json().catch(() => null);
    if (!j || j.type === "anonymous" || (!j.name && !j.username && !j.displayName)) return { signin: true };
    return { user: String(j.displayName || j.name || j.username) };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}

const tabs = async () => {
  const r = await fetch(`${CDP}/json/list`, { signal: AbortSignal.timeout(5000) });
  return ((await r.json()) || []).filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
};

/** who() in one tab, over its own debug socket. */
function evaluateIn(wsUrl, url, ms = 15000) {
  return new Promise((resolve) => {
    let ws;
    const done = (v) => {
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // closed already
      }
      resolve(v);
    };
    const timer = setTimeout(() => done({ error: "the tab didn't answer" }), ms);
    try {
      ws = new WebSocket(wsUrl);
    } catch (e) {
      return done({ error: String(e?.message || e) });
    }
    ws.onerror = () => done({ error: "the tab couldn't be reached" });
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `(${who.toString()})(${JSON.stringify(url)})`, awaitPromise: true, returnByValue: true } }));
    ws.onmessage = (m) => {
      try {
        const msg = JSON.parse(String(m.data));
        if (msg.id !== 1) return;
        const v = msg.result?.result?.value;
        done(v && typeof v === "object" ? v : { error: msg.result?.exceptionDetails?.text || "no answer" });
      } catch {
        // not ours
      }
    };
  });
}

/** A tab on the site; with open: one opened there (Chrome started if need be), waited for until it settled on the site or elsewhere. */
async function tabOn(base, open) {
  const origin = originOf(base);
  let all = await tabs().catch(() => null);
  if (!all) {
    if (!open) return null;
    // (Chrome not running: started at the site — the attach is let go at once, nothing else is done through it)
    const browser = await connectToChrome(CDP, { launchUrls: [`${base}/`] });
    await browser.close().catch(() => {});
    all = await tabs();
  }
  const there = all.find((t) => originOf(t.url) === origin);
  if (there || !open) return there ?? null;
  // (the tab opened for the site before, when it is still there — gone on to a sign-in elsewhere: sent back; else a new one)
  const made = await reuseTab(CDP, `${base}/`);
  if (!made) return null;
  // (on its way: through a sign-in elsewhere, or back on the site — up to 20 s)
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const t = (await tabs().catch(() => [])).find((x) => x.id === made.id);
    if (t && originOf(t.url) && t.url !== "about:blank" && i >= 2) return t;
  }
  return (await tabs().catch(() => [])).find((x) => x.id === made.id) ?? null;
}

async function main() {
  const args = JSON.parse(process.argv[2] || "{}");
  const open = args.open === true;
  const targets = (Array.isArray(args.targets) ? args.targets : []).filter((t) => t && originOf(t.base) && typeof t.me === "string" && t.me.startsWith("/"));
  const results = {};
  for (const t of targets) {
    const base = String(t.base).replace(/\/+$/, "");
    try {
      const tab = await tabOn(base, open);
      if (!tab) results[t.key] = { closed: true };
      // (the tab went to a sign-in elsewhere — the company's single sign-on: not signed in yet)
      else if (originOf(tab.url) !== originOf(base)) results[t.key] = { signin: true };
      else results[t.key] = await evaluateIn(tab.webSocketDebuggerUrl, `${base}${t.me}`);
    } catch (e) {
      results[t.key] = { error: String(e?.message || e).split("\n")[0].slice(0, 200) };
    }
  }
  process.stdout.write(JSON.stringify({ results }));
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ error: String(e?.message || e).split("\n")[0].slice(0, 300) }));
});
