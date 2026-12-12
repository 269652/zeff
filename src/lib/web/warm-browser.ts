import fs from "node:fs";
import path from "node:path";
import type { BrowserContext, Page } from "playwright-core";

/**
 * A browser that stays: a hidden Chrome with a profile of its own, kept running between tasks — its sign-ins (cookies) kept, the HTTP basic
 * auths in front of given hosts sent by Zeff with every request (whoever opens the page). Another program reaches it over the Chrome
 * DevTools Protocol (`cdp`: Playwright's `chromium.connectOverCDP(cdp)`, its first context, a tab of its own) and is signed in already —
 * it never needs a password. Kernel driver (it starts a program), generic: what is signed in where is its user's business. Server only.
 */

export type Warm = {
  key: string;
  /** Where another program connects (http://127.0.0.1:port). */
  cdp: string;
  context: BrowserContext;
  /** Zeff's own tab — kept open (signing in, looking whether it still is). */
  home: Page;
  startedAt: number;
};

type Held = { warm?: Warm; starting?: Promise<Warm>; auth: Map<string, string> };
const g = globalThis as { __zeffWarm?: Map<string, Held> };
const held = (g.__zeffWarm ??= new Map());

const root = () => path.join(path.dirname(path.resolve(/*turbopackIgnore: true*/ process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "zeff.db"))), "browsers");

/** (tests: their own launch — a browser without Chrome's channel …) */
let launchDeps: { channel?: string } = { channel: "chrome" };
export function useWarmDeps(d: { channel?: string } = { channel: "chrome" }): void {
  launchDeps = d;
}

function entry(key: string): Held {
  let h = held.get(key);
  if (!h) held.set(key, (h = { auth: new Map() }));
  return h;
}

/** The HTTP basic auth sent to a host by this browser — every tab, Zeff's and another program's (none: removed). */
export function setWarmAuth(key: string, url: string, user: string | null, password: string | null): void {
  let host = "";
  try {
    host = new URL(url).host;
  } catch {
    return;
  }
  const h = entry(key);
  if (user) h.auth.set(host, `Basic ${Buffer.from(`${user}:${password ?? ""}`).toString("base64")}`);
  else h.auth.delete(host);
}

/** The browser of `key` — started when it isn't running (or has gone). */
export async function warmBrowser(key: string): Promise<Warm> {
  const h = entry(key);
  if (h.warm && alive(h.warm)) return h.warm;
  h.warm = undefined;
  if (!h.starting) h.starting = start(key, h).finally(() => (h.starting = undefined));
  return h.starting;
}

// (its own tab gone — the window closed, Chrome ended: started anew)
const alive = (w: Warm) => !w.home.isClosed();

async function start(key: string, h: Held): Promise<Warm> {
  const { chromium } = await import("playwright-core");
  const dir = path.join(root(), key.replace(/[^a-z0-9_-]/gi, "_"));
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  // (a Chrome left over from before — Zeff restarted — holds the profile: the port file is its, not ours)
  fs.rmSync(path.join(dir, "DevToolsActivePort"), { force: true });
  const context = await chromium.launchPersistentContext(dir, { ...(launchDeps.channel ? { channel: launchDeps.channel } : {}), headless: true, args: ["--remote-debugging-port=0"], viewport: { width: 1440, height: 900 } });
  // (the basic auths: sent with every request to their host — the tabs another program opens too, while Zeff runs)
  await context.route("**/*", (route) => {
    let host = "";
    try {
      host = new URL(route.request().url()).host;
    } catch {
      return route.continue();
    }
    const auth = h.auth.get(host);
    return auth ? route.continue({ headers: { ...route.request().headers(), authorization: auth } }) : route.continue();
  });
  const portFile = path.join(dir, "DevToolsActivePort");
  for (let i = 0; i < 50 && !fs.existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0].trim();
  const home = context.pages()[0] ?? (await context.newPage());
  const warm: Warm = { key, cdp: `http://127.0.0.1:${port}`, context, home, startedAt: Date.now() };
  context.on("close", () => {
    if (h.warm === warm) h.warm = undefined;
  });
  h.warm = warm;
  return warm;
}

/** The tabs other than Zeff's own closed — what a task left open (its sign-ins stay). */
export async function tidyWarm(key: string): Promise<void> {
  const w = held.get(key)?.warm;
  if (!w) return;
  for (const p of w.context.pages()) if (p !== w.home) await p.close().catch(() => undefined);
}

/** The browser of `key` closed (its profile — the sign-ins — stays on disk). */
export async function closeWarm(key: string): Promise<void> {
  const h = held.get(key);
  const w = h?.warm;
  if (h) h.warm = undefined;
  await w?.context.close().catch(() => undefined);
}

/** The browsers running now. */
export function warmBrowsers(): { key: string; cdp: string; startedAt: number }[] {
  return [...held.values()].flatMap((h) => (h.warm && alive(h.warm) ? [{ key: h.warm.key, cdp: h.warm.cdp, startedAt: h.warm.startedAt }] : []));
}
