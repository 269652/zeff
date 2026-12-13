import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { t } from "@/lib/i18n/server";
import { zeffUserDir } from "../../../scripts/browser-find.mjs";
import { cdpEndpoint } from "../../../scripts/cdp-endpoint.mjs";
import * as workUnit from "next/dist/server/app-render/work-unit-async-storage.external";
import { ACCOUNT_HEADER } from "@/lib/lock/shared";
import { ALWAYS_RESERVED, prefixOf, PREFIX_HEADER, slugOf, slugProblem } from "@/lib/account-routes";
import { slugify } from "@/lib/slug";

/**
 * Accounts (the Accounts plugin): Zeff more than once — business and private, say. Each account is
 * a database of its own (its data, its settings, its installed plugins) in a folder of its own; the
 * first one is the database Zeff always had (data/zeff.db), the others live in data/accounts/<id>/.
 * Which one you're in is kept here (data/accounts.json): the active one, for whatever names no account — and each
 * account has a route of its own ("/privat/…", the first account's unprefixed — src/lib/account-routes.ts), so two or more
 * run side by side in the browser, each in its tab: a request under the prefix is that account's (the proxy says so,
 * src/proxy.ts). A host of its own ("privat.localhost") still works as well. Work done for one account in the background (a backup,
 * copying settings) runs inside `withAccount`.
 */

export type Account = {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  /** Its automation Chrome's debug port (the first account: 9222) — each account its own browser, its own sign-ins. */
  chromePort?: number;
  /** Its knowledge server's port (the first account: 9555, KNOWLEDGE_URL) — each account its own knowledge base. */
  knowledgePort?: number;
  /** Another account whose automation Chrome (and so its sign-ins) it uses instead of its own — a copy of that account. */
  chromeFrom?: string;
  /** The host name it is served under ("privat.localhost", "business.localhost", "localhost") — any number of accounts side by side. */
  host?: string;
  /** Its route: "/<slug>/…" is this account (unset: its id; the first account's URLs are unprefixed, "/standard/…" an alias). */
  slug?: string;
  /**
   * Whether its workers may use this computer's own setup: Zeff's .env (its secrets — Jira, GitLab …) and your MCP servers
   * (your settings', the folder's). Unset: the first account yes, the others no — a private worker sees nothing of work's.
   */
  workerSetup?: boolean;
  /**
   * The demo: sample data to look around in (src/lib/demo). Nothing syncs in it (no Chrome, no sign-ins) and no action
   * leaves it — "Send" there only says what it would have sent.
   */
  demo?: boolean;
};

/** The first account's automation Chrome (as it always was); the others' from 9231 up. */
export const DEFAULT_CHROME_PORT = 9222;
const freePort = (taken: (number | undefined)[], from = 9231) => {
  let p = from;
  while (taken.includes(p)) p++;
  return p;
};
/** The others' knowledge servers: from 9556 up. */
const KNOWLEDGE_PORT_FROM = 9556;
type Registry = { active: string; installed: boolean; accounts: Account[] };

export const DEFAULT_ACCOUNT = "default";
export const ACCOUNT_COLORS = ["indigo", "emerald", "amber", "rose", "sky", "violet"] as const;

const BASE_DB = process.env.DATABASE_PATH ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "zeff.db");
/** The data folder of the first account — the others' folders are in it (accounts/). */
export const BASE_DIR = path.dirname(BASE_DB);
const FILE = path.join(BASE_DIR, "accounts.json");
export const ACCOUNTS_DIR = path.join(BASE_DIR, "accounts");

const first = (): Account => ({ id: DEFAULT_ACCOUNT, name: "Default", color: "indigo", createdAt: new Date(0).toISOString() });

const state = globalThis as unknown as { __zeffAccounts?: Registry; __zeffAccountsSeen?: { at: number; mtime: number }; __zeffAccountScope?: AsyncLocalStorage<string> };
const scope = (state.__zeffAccountScope ??= new AsyncLocalStorage<string>());

const mtimeOf = () => {
  try {
    return fs.statSync(FILE).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * The registry — kept in memory, read again when the file changed (looked at once a second at most): the web server, the sync
 * host and a script each keep their own, and one that wrote from an old copy put back what another had changed (an account's
 * address gone, 2026-10-28).
 */
function read(): Registry {
  const now = Date.now();
  const seen = state.__zeffAccountsSeen;
  if (state.__zeffAccounts && seen && now - seen.at < 1000) return state.__zeffAccounts;
  const mtime = mtimeOf();
  state.__zeffAccountsSeen = { at: now, mtime };
  if (state.__zeffAccounts && seen && seen.mtime === mtime) return state.__zeffAccounts;
  let r: Registry = { active: DEFAULT_ACCOUNT, installed: false, accounts: [first()] };
  try {
    const v = JSON.parse(fs.readFileSync(FILE, "utf8")) as Partial<Registry>;
    const accounts = Array.isArray(v.accounts) ? v.accounts.filter((a) => a && typeof a.id === "string" && typeof a.name === "string") : [];
    if (!accounts.some((a) => a.id === DEFAULT_ACCOUNT)) accounts.unshift(first());
    r = { active: typeof v.active === "string" ? v.active : DEFAULT_ACCOUNT, installed: !!v.installed, accounts };
  } catch {
    // none yet: just the first account
  }
  if (!r.accounts.some((a) => a.id === r.active)) r.active = DEFAULT_ACCOUNT;
  // Each account (but the first) its own automation Chrome and knowledge server: a port each, kept.
  if (r.accounts.some((a) => a.id !== DEFAULT_ACCOUNT && (!a.chromePort || !a.knowledgePort))) {
    for (const a of r.accounts) {
      if (a.id === DEFAULT_ACCOUNT) continue;
      a.chromePort ||= freePort(r.accounts.map((x) => x.chromePort));
      a.knowledgePort ||= freePort(r.accounts.map((x) => x.knowledgePort), KNOWLEDGE_PORT_FROM);
    }
    try {
      write(r);
    } catch {
      // read-only: assigned again next time
    }
  }
  return (state.__zeffAccounts = r);
}

function write(r: Registry): void {
  fs.mkdirSync(BASE_DIR, { recursive: true });
  fs.writeFileSync(`${FILE}.part`, JSON.stringify(r, null, 2));
  fs.renameSync(`${FILE}.part`, FILE);
  state.__zeffAccounts = r;
  state.__zeffAccountsSeen = { at: Date.now(), mtime: mtimeOf() };
}

/** The registry as the file has it now — before a change is written over it (another process may have changed it). */
function fresh(): Registry {
  state.__zeffAccounts = undefined;
  return read();
}

export const listAccounts = (): Account[] => read().accounts;
/**
 * Read data/accounts.json again at the next question. The registry is kept in memory; a server that doesn't
 * write it (the sync host) calls this to see the account the web server switched to.
 */
export const reloadAccounts = (): void => {
  state.__zeffAccounts = undefined;
  state.__zeffAccountsSeen = undefined;
};

export const accountById = (id: string): Account | undefined => read().accounts.find((a) => a.id === id);

/** Whether this account (the one this runs for) is the demo — nothing synced, nothing sent. */
export const isDemoAccount = (id = currentAccountId()): boolean => !!accountById(id)?.demo;

/** Whether the Accounts plugin is installed — kept here, for all accounts alike (not in one's database). */
export const accountsInstalled = () => read().installed;
export function setAccountsInstalled(installed: boolean): void {
  const r = fresh();
  if (!installed && r.accounts.length > 1) {
    throw new Error(
      t("Delete the other accounts first ({others}) — without the plugin there's only “{first}”.", {
        others: r.accounts.filter((a) => a.id !== DEFAULT_ACCOUNT).map((a) => a.name).join(", "),
        first: r.accounts[0].name,
      }),
    );
  }
  write({ ...r, installed, active: installed ? r.active : DEFAULT_ACCOUNT });
}

/** The account switched to (without the plugin: always the first). */
export const activeAccountId = () => {
  const r = read();
  return r.installed ? r.active : DEFAULT_ACCOUNT;
};

/**
 * The account of the request this code runs in: the host it came to names it (the proxy's header) — read synchronously from
 * Next's request store (every database read in a page, a Server Action, a route handler goes through currentAccountId).
 * Null: not in a request, or a host no account has.
 */
function requestHeader(name: string): string | null {
  try {
    const storage = (workUnit as { workUnitAsyncStorage?: { getStore(): unknown } }).workUnitAsyncStorage ?? (workUnit as { default?: { workUnitAsyncStorage?: { getStore(): unknown } } }).default?.workUnitAsyncStorage;
    const store = storage?.getStore() as { type?: string; headers?: { get(name: string): string | null } } | undefined;
    if (store?.type !== "request") return null;
    return store.headers?.get(name) ?? null;
  } catch {
    return null; // outside Next (a script, a test)
  }
}

function requestAccount(): string | null {
  const id = requestHeader(ACCOUNT_HEADER);
  const r = read();
  return id && r.installed && r.accounts.some((a) => a.id === id) ? id : null;
}

/** The route the request came under ("/privat"; "" unprefixed or not in a request) — the proxy's header. */
export const requestPrefix = (): string => requestHeader(PREFIX_HEADER) ?? "";

/** The account this code runs for: the one `withAccount` set, else the request's (its host), else the active one. */
export const currentAccountId = () => scope.getStore() ?? requestAccount() ?? activeAccountId();
export const currentAccount = (): Account => accountById(currentAccountId()) ?? first();

/** Run something for one account — its database, its folder — whichever is active meanwhile. */
export const withAccount = <T>(id: string, fn: () => T): T => scope.run(id, fn);
// (the change bus — lib/events, which imports nothing — tells a change's account by this: only that account's pages follow it)
(globalThis as { __zeffAccountNow?: () => string }).__zeffAccountNow = () => currentAccountId();

/**
 * Work started now that goes on in the background (a click's sync, Lage, recap, a WhatsApp history):
 * kept in the account it was started in — else each later database read follows whatever account
 * is switched to meanwhile, and its results land in the other one.
 */
export const inThisAccount = <T>(fn: () => T): T => withAccount(currentAccountId(), fn);

export const accountDbPath = (id: string) => (id === DEFAULT_ACCOUNT ? BASE_DB : path.join(ACCOUNTS_DIR, id, "zeff.db"));
/** An account's data folder (its database, work logs, context files, backups by default). */
export const accountDir = (id: string) => path.dirname(accountDbPath(id));

export function setActiveAccount(id: string): void {
  const r = fresh();
  if (!r.accounts.some((a) => a.id === id)) throw new Error(t("Unknown account."));
  write({ ...r, active: id });
}

// backup files are named after it (zeff-konto-<id>-backup-…): "backup" and "config" in it shortened
const slug = (name: string) => slugify(name, { max: Infinity }).replace(/backup|config/g, (w) => w.slice(0, 3)).slice(0, 32).replace(/-+$/, "") || "konto";

export function addAccount(name: string, color: string, chromeFrom?: string, opts: { demo?: boolean } = {}): Account {
  const r = fresh();
  const n = name.trim().slice(0, 60);
  if (!n) throw new Error(t("A name, please."));
  if (r.accounts.some((a) => a.name.toLowerCase() === n.toLowerCase())) throw new Error(t("“{name}” already exists.", { name: n }));
  let id = slug(n);
  for (let i = 2; id === DEFAULT_ACCOUNT || r.accounts.some((a) => a.id === id) || fs.existsSync(path.join(ACCOUNTS_DIR, id)); i++) id = `${slug(n)}-${i}`;
  const a: Account = {
    id,
    name: n,
    color: (ACCOUNT_COLORS as readonly string[]).includes(color) ? color : "emerald",
    createdAt: new Date().toISOString(),
    chromePort: freePort(r.accounts.map((x) => x.chromePort)),
    knowledgePort: freePort(r.accounts.map((x) => x.knowledgePort), KNOWLEDGE_PORT_FROM),
    ...(chromeFrom && r.accounts.some((x) => x.id === chromeFrom) ? { chromeFrom } : {}),
    ...(opts.demo ? { demo: true } : {}),
  };
  fs.mkdirSync(accountDir(id), { recursive: true });
  write({ ...r, accounts: [...r.accounts, a] });
  return a;
}

/** A host name as an account's address: letters, digits, dots and dashes ("privat.localhost"); empty: none. */
export function normalizeHost(v: string | null | undefined): string | undefined {
  const h = String(v ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "");
  if (!h) return undefined;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(h)) throw new Error(t("“{host}” isn't a host name — letters, digits, dots and dashes, e.g. privat.localhost.", { host: String(v) }));
  return h;
}

/** Whether the account's workers get this computer's setup (Zeff's .env, your MCP servers) — see Account.workerSetup. */
export const sharesWorkerSetup = (id: string): boolean => accountById(id)?.workerSetup ?? id === DEFAULT_ACCOUNT;

/** The top-level routes of Zeff (src/app's segments, Next's own, the static files): no account's slug. */
function reservedSlugs(): Set<string> {
  const out = new Set(ALWAYS_RESERVED);
  try {
    for (const e of fs.readdirSync(path.join(process.cwd(), "src", "app"), { withFileTypes: true })) out.add(e.name.replace(/\.[^.]+$/, "").toLowerCase());
  } catch {
    // (no sources at hand: the fixed ones)
  }
  return out;
}

/** An account's route: its slug, checked — lower case letters, digits, dashes; not Zeff's own, not another account's. */
export function normalizeSlug(v: string | null | undefined, id: string, others: Account[]): string | undefined {
  const s = String(v ?? "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  if (!s || s === id) return undefined;
  const taken = new Set(others.flatMap((a) => [slugOf(a), a.id]));
  const problem = slugProblem(s, { reserved: reservedSlugs(), taken });
  if (problem === "pattern") throw new Error(t("“{slug}” can't be a route — lower case letters, digits and dashes, e.g. privat.", { slug: s }));
  if (problem === "reserved") throw new Error(t("“/{slug}” is one of Zeff's own pages — another one, please.", { slug: s }));
  if (problem === "taken") throw new Error(t("“/{slug}” is the route of another account already.", { slug: s }));
  return s;
}

/** Where an account's pages are: "" for the first one (unprefixed), "/privat" for the others. */
export const accountPrefix = (id = currentAccountId()): string => prefixOf(accountById(id) ?? { id });

export function updateAccount(id: string, patch: { name?: string; color?: string; host?: string | null; slug?: string | null; workerSetup?: boolean }): Account {
  const r = fresh();
  const a = r.accounts.find((x) => x.id === id);
  if (!a) throw new Error(t("Unknown account."));
  const name = patch.name?.trim().slice(0, 60);
  if (patch.name !== undefined && !name) throw new Error(t("A name, please."));
  if (name && r.accounts.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new Error(t("“{name}” already exists.", { name }));
  const host = patch.host === undefined ? a.host : normalizeHost(patch.host);
  if (host && r.accounts.some((x) => x.id !== id && x.host === host)) throw new Error(t("“{host}” is the address of another account already.", { host }));
  const slug = patch.slug === undefined ? a.slug : normalizeSlug(patch.slug, id, r.accounts.filter((x) => x.id !== id));
  const next: Account = { ...a, ...(name ? { name } : {}), ...(patch.color && (ACCOUNT_COLORS as readonly string[]).includes(patch.color) ? { color: patch.color } : {}), host, slug, ...(patch.workerSetup !== undefined ? { workerSetup: patch.workerSetup } : {}) };
  if (!host) delete next.host;
  if (!slug) delete next.slug;
  write({ ...r, accounts: r.accounts.map((x) => (x.id === id ? next : x)) });
  return next;
}

/**
 * An account off the list — its folder (database, files) set aside in data/accounts/.deleted/, not
 * gone. Not the first one, not the one you're in.
 */
export function removeAccount(id: string): string {
  const r = fresh();
  if (id === DEFAULT_ACCOUNT) throw new Error(t("The first account stays."));
  if (id === r.active) throw new Error(t("Switch to another account first."));
  if (!r.accounts.some((a) => a.id === id)) throw new Error(t("Unknown account."));
  const from = accountDir(id);
  const to = path.join(ACCOUNTS_DIR, ".deleted", `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  if (fs.existsSync(from)) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
  }
  write({ ...r, accounts: r.accounts.filter((a) => a.id !== id) });
  return to;
}

/**
 * The automation Chrome of the account this runs for: its debug endpoint and its profile folder
 * (null: the first account's, as it always was — %LOCALAPPDATA%\Zeff\chrono-chrome-profile).
 */
export function accountChrome(id = currentAccountId()): { endpoint: string; profile: string | null; port: number } {
  const own = accountById(id);
  // A copy of another account: that one's Chrome, its sign-ins (one step — no chains).
  const a = own?.chromeFrom && own.chromeFrom !== own.id ? (accountById(own.chromeFrom) ?? own) : own;
  if (!a || a.id === DEFAULT_ACCOUNT || !a.chromePort) return { endpoint: cdpEndpoint(DEFAULT_CHROME_PORT), profile: null, port: DEFAULT_CHROME_PORT };
  return { endpoint: cdpEndpoint(a.chromePort), profile: path.join(zeffUserDir(), `chrome-${a.id}`), port: a.chromePort };
}

/**
 * The knowledge server of an account (Knowledge plugin): where it answers, and its data folder
 * (null: the first account's, knowledge/data — as it always was; the others' in their own folder).
 * The launcher runs one per account that has the plugin (data/knowledge-instances.json).
 */
export function accountKnowledge(id = currentAccountId()): { url: string; port: number; dataDir: string | null } {
  const a = accountById(id);
  if (!a || a.id === DEFAULT_ACCOUNT || !a.knowledgePort) {
    const url = (process.env.KNOWLEDGE_URL || "http://127.0.0.1:9555").replace(/\/+$/, "");
    return { url, port: Number(new URL(url).port) || 9555, dataDir: null };
  }
  return { url: `http://127.0.0.1:${a.knowledgePort}`, port: a.knowledgePort, dataDir: path.join(accountDir(a.id), "knowledge") };
}
