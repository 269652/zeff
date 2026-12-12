import { randomUUID } from "node:crypto";
import { currentAccountId } from "@/db/accounts";
import { t } from "@/lib/i18n/server";
import { basicAuth, listEnvironments, saveEnvironment, saveEnvironmentLogin, type RepoEnvView } from "@/lib/repo-environments";
import { listRepos } from "@/lib/repos";
import { knowledgeLoginSources } from "./client";

/**
 * A system's login from the knowledge — from its data: compiling extracts every page's accesses (system, address, kind, user, password)
 * into the knowledge server, which gives those for the address's host (or for an entity whose address is on it); for pages not compiled
 * that far yet, the usual ways a page writes a login are read from its lines. No AI here. Each login is tried against the address (HTTP
 * basic auth: no 401), what opens it is offered — the password held here on the server under a token for a while, never given to a page,
 * a flow's run or a log. Taken: into the project's environment (its password into the Secrets store).
 */

/** A login found, as a page sees it: no password. */
export type FoundLogin = { token: string; user: string; source: string; sourceUrl: string; /** Tried: it opens the address (true), it doesn't (false), it couldn't be tried (null). */ works: boolean | null };
export type LoginSearch = { url: string; at: string; found: FoundLogin[]; /** The address answers without a login. */ open?: boolean; note?: string };

const HOLD_MS = 6 * 3600_000;
const held = new Map<string, { account: string; url: string; user: string; password: string; at: number }>();
const searches = new Map<string, LoginSearch>();
/**
 * What a login is for: `basic` — the HTTP basic auth in front of an address (each found one tried against it); `form` — a login on a page
 * behind it (a CMS backend's, an app's): found, not tried (a form can't be tried without signing in).
 */
export type LoginMode = "basic" | "form";
const keyOf = (url: string, mode: LoginMode = "basic") => `${currentAccountId()}|${mode}|${mode === "form" ? url.replace(/[?#].*$/, "") : originOf(url)}`;
/** Words a compiled access has for an HTTP basic auth (its kind) — the rest is a login on a page. */
const BASIC_KIND = /basic|htaccess|http|htpasswd|verzeichnisschutz|server/i;

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

type Pair = { user: string; password: string; source: string; sourceUrl: string };

const SCHEME = /^(https?|mailto|tel|ftp|sftp|ssh|git|file|data|javascript|www)$/i;
const LABEL = /^(user(name)?|benutzer(name)?|nutzer|login|passw(or)?d|passwort|kennwort|pw|pwd|pass|credentials?|zugang(sdaten)?|htaccess|basic|auth)$/i;

/**
 * The logins a page writes the usual ways — read without the AI (that takes minutes; this, none): in an address (https://user:password@host),
 * "user / password" or "user / PW: password" on a line of its own (a password may hold any sign, a "/" too: only the first " / " parts them),
 * "(user:password)", "User: x" with "Passwort: y" on a line near it. Too many is fine: each is tried, only what opens the address is offered.
 */
export function loginsByPattern(pages: { title: string; url: string; lines: string[] }[], host: string): Pair[] {
  const out: Pair[] = [];
  const add = (p: { title: string; url: string }, user: string, password: string) => {
    user = user.trim().replace(/^[("'„“]+|[)"'“”:,;]+$/g, "");
    password = password.trim();
    // (an address or a mail link in brackets — "(https://…)", "(mailto:…)" — is no login)
    if (user && password && user.length <= 80 && password.length <= 120 && !LABEL.test(user) && !/^https?:/i.test(user) && !SCHEME.test(user) && !password.startsWith("//")) out.push({ user, password, source: p.title, sourceUrl: p.url });
  };
  for (const p of pages)
    p.lines.forEach((l, i) => {
      for (const m of l.matchAll(/https?:\/\/([^\s/:@]+):([^\s/@]+)@([^\s/:?#]+)/gi)) if (m[3].toLowerCase() === host) add(p, decodeURIComponent(m[1]), decodeURIComponent(m[2]));
      // "user / password", "user / PW: password" — a line with no address in it
      const slash = /^([^\s/|:]{2,80})\s+\/\s+(?:(?:pw|pwd|passwort|password|kennwort)\s*:\s*)?(\S.*)$/i.exec(l);
      if (slash && !/https?:\/\//i.test(l)) add(p, slash[1], slash[2]);
      // "… (user:password)"
      for (const m of l.matchAll(/\(([^\s:()/]{2,80}):([^\s()]{2,120})\)/g)) add(p, m[1], m[2]);
      // "User: x" — its password on this line or the next three
      const u = /\b(?:user(?:name)?|benutzer(?:name)?|nutzer|login)\s*[:=]\s*(\S+)/i.exec(l);
      if (u)
        for (const near of p.lines.slice(i, i + 4)) {
          const pw = /\b(?:passw(?:or)?d|passwort|kennwort|pw|pwd)\s*[:=]\s*(\S.*)$/i.exec(near);
          if (pw) add(p, u[1], pw[1]);
        }
    });
  return out;
}

/** What the address answers with a login (none: without) — its status, 0: no answer. */
async function statusWith(url: string, login: { user: string; password: string } | null): Promise<number> {
  try {
    const res = await fetch(url, { headers: basicAuth(login), signal: AbortSignal.timeout(8_000), redirect: "follow" });
    void res.body?.cancel().catch(() => undefined);
    return res.status;
  } catch {
    return 0;
  }
}

/** (tests: the reading and the trying replaced) */
let deps = { sources: knowledgeLoginSources, status: statusWith };
export function useLoginDeps(d?: Partial<typeof deps>): void {
  deps = { sources: knowledgeLoginSources, status: statusWith, ...d };
  searches.clear();
}

/**
 * The knowledge asked for the login of an address (of a project: its name, GitLab project, Jira projects help find its pages), each found
 * login tried. `maxAgeMs`: a search that recent is given again (the card asks on each look; the AI reads only now and then).
 */
export async function findLogins(url: string, repoId: number | null, opts: { maxAgeMs?: number; mode?: LoginMode } = {}): Promise<LoginSearch> {
  if (opts.mode === "form") return findFormLogins(url, repoId, opts.maxAgeMs);
  const key = keyOf(url);
  const last = searches.get(key);
  if (last && opts.maxAgeMs && Date.now() - Date.parse(last.at) < opts.maxAgeMs && last.found.every((f) => held.has(f.token))) return last;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    throw new Error(t("The address isn't one (https://…)."));
  }
  const done = (v: Omit<LoginSearch, "url" | "at">): LoginSearch => {
    const s = { url, at: new Date().toISOString(), ...v };
    searches.set(key, s);
    return s;
  };
  // (an address that answers without a login needs none)
  const bare = await deps.status(url, null);
  if (bare && bare !== 401) return done({ found: [], open: true, note: t("{url} answers without a login ({status}).", { url, status: String(bare) }) });
  const repo = repoId ? listRepos().find((r) => r.id === repoId) : null;
  const terms = repo ? (await import("./repo-systems")).termsOf(repo) : [];
  let pages: Awaited<ReturnType<typeof knowledgeLoginSources>>["pages"];
  let accesses: Awaited<ReturnType<typeof knowledgeLoginSources>>["accesses"];
  try {
    ({ pages, accesses } = await deps.sources(url, terms));
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return done({ found: [], note: /404|not found/i.test(m) ? t("The knowledge server can't be asked for logins yet — it needs an update (deploy with the knowledge servers).") : m });
  }
  if (!pages.length && !accesses.length) return done({ found: [], note: t("The knowledge names no login for {host}.", { host }) });
  const seen = new Set<string>();
  const fresh = (pairs: Pair[]) => pairs.filter((p) => !seen.has(`${p.user}\u0000${p.password}`) && seen.add(`${p.user}\u0000${p.password}`));
  // (all tried at once — each one request to the address)
  const tryAll = (pairs: Pair[]) => Promise.all(pairs.map(async (p) => ({ p, status: await deps.status(url, p) })));
  const opens = (x: { status: number }) => !!x.status && x.status !== 401;
  // (what the compile extracted as data first; only when none of it opens it, the lines of pages not compiled that far)
  let tried = await tryAll(fresh(accesses.filter((a) => a.user || a.password).map((a) => ({ user: a.user, password: a.password, source: a.title, sourceUrl: a.pageUrl }))).slice(0, 16));
  if (!tried.some(opens)) tried = [...tried, ...(await tryAll(fresh(loginsByPattern(pages, host)).slice(0, 16)))];
  // (the patterns guess wide: what opens it — else only a few of the others)
  const shown = tried.some(opens) ? tried.filter(opens) : tried.slice(0, 3);
  if (!shown.length) return done({ found: [], note: t("Pages about {host} were found, but no login in them.", { host }) });
  const account = currentAccountId();
  const found: FoundLogin[] = shown.map(({ p, status }) => {
    const token = randomUUID();
    held.set(token, { account, url, user: p.user, password: p.password, at: Date.now() });
    return { token, user: p.user, source: p.source, sourceUrl: p.sourceUrl, works: status === 0 ? null : status !== 401 };
  });
  for (const [k, v] of held) if (Date.now() - v.at > HOLD_MS) held.delete(k);
  found.sort((a, b) => Number(b.works === true) - Number(a.works === true));
  const works = found.filter((f) => f.works).length;
  return done({ found, note: works ? t("{n} login(s) found in the knowledge — tried: it opens {host}.", { n: works, host }) : t("Logins found in the knowledge, but none opens {host}.", { host }) });
}

/**
 * A login on a page (a CMS backend's, an app's) from the knowledge: the accesses the compile found for the host that aren't a basic auth,
 * then the usual ways a page writes one. Not tried — offered as found, the ones whose address is the page's own first.
 */
async function findFormLogins(url: string, repoId: number | null, maxAgeMs?: number): Promise<LoginSearch> {
  const key = keyOf(url, "form");
  const last = searches.get(key);
  if (last && maxAgeMs && Date.now() - Date.parse(last.at) < maxAgeMs && last.found.every((f) => held.has(f.token))) return last;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    throw new Error(t("The address isn't one (https://…)."));
  }
  const done = (v: Omit<LoginSearch, "url" | "at">): LoginSearch => {
    const s = { url, at: new Date().toISOString(), ...v };
    searches.set(key, s);
    return s;
  };
  const repo = repoId ? listRepos().find((r) => r.id === repoId) : null;
  const terms = repo ? (await import("./repo-systems")).termsOf(repo) : [];
  let src: Awaited<ReturnType<typeof knowledgeLoginSources>>;
  try {
    src = await deps.sources(url, terms);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return done({ found: [], note: /404|not found/i.test(m) ? t("The knowledge server can't be asked for logins yet — it needs an update (deploy with the knowledge servers).") : m });
  }
  const path = (() => {
    try {
      return new URL(url).pathname.replace(/\/+$/, "");
    } catch {
      return "";
    }
  })();
  const seen = new Set<string>();
  const pairs = [
    ...src.accesses
      .filter((a) => a.user && a.password && !BASIC_KIND.test(a.kind ?? ""))
      // (its own page's address first: …/typo3 for the backend)
      .sort((a, b) => Number(!!path && (b.url ?? "").includes(path)) - Number(!!path && (a.url ?? "").includes(path)))
      .map((a) => ({ user: a.user, password: a.password, source: a.title, sourceUrl: a.pageUrl })),
    ...loginsByPattern(src.pages, host),
  ].filter((p) => !seen.has(`${p.user}\u0000${p.password}`) && seen.add(`${p.user}\u0000${p.password}`));
  if (!pairs.length) return done({ found: [], note: t("The knowledge names no login for {host}.", { host }) });
  const account = currentAccountId();
  const found: FoundLogin[] = pairs.slice(0, 5).map((p) => {
    const token = randomUUID();
    held.set(token, { account, url, user: p.user, password: p.password, at: Date.now() });
    return { token, user: p.user, source: p.source, sourceUrl: p.sourceUrl, works: null };
  });
  return done({ found, note: t("{n} login(s) found in the knowledge — not tried: a sign-in page can't be tried without signing in.", { n: found.length }) });
}

/**
 * A found login by its token, for the server only: a form that took it in (its fields filled, nothing kept yet) tries it or keeps it with it.
 * Null: no longer held, or another account's.
 */
export function heldLogin(token: string | undefined | null): { user: string; password: string } | null {
  const h = token ? held.get(token) : undefined;
  if (!h || h.account !== currentAccountId() || Date.now() - h.at > HOLD_MS) return null;
  return { user: h.user, password: h.password };
}

/** The last search for an address (none yet: null) — what a card shows without asking again. */
export const lastLoginSearch = (url: string, mode: LoginMode = "basic"): LoginSearch | null => searches.get(keyOf(url, mode)) ?? null;

/**
 * Where a found login goes: the basic auth of the environment's address (`frontend`, the default) or of its backend (`backend`), or one of
 * its logins on a page (`login`: the CMS backend's … — made when its id is new).
 */
export type LoginTarget = { basic: "frontend" | "backend" } | { login: { id?: string; kind: string; label?: string; url?: string } };

/**
 * A found login taken into the project: into its environment `envId` — or the one on the same address, or a new test environment for it.
 * The password goes into the Secrets store; the page only ever had its token.
 */
export function useFoundLogin(token: string, repoId: number, envId?: string | null, target: LoginTarget = { basic: "frontend" }): RepoEnvView {
  const h = held.get(token);
  if (!h || h.account !== currentAccountId()) throw new Error(t("That login is no longer held — search the knowledge again."));
  const envs = listEnvironments(repoId);
  const origin = originOf(h.url);
  const env = (envId ? envs.find((e) => e.id === envId) : null) ?? envs.find((e) => originOf(e.url) === origin || (!!e.backend && originOf(e.backend) === origin));
  let saved: RepoEnvView;
  if ("login" in target) {
    if (!env) throw new Error(t("No such environment."));
    saved =saveEnvironmentLogin(repoId, env.id, { ...target.login, user: h.user }, h.password);
  } else if (target.basic === "backend") {
    if (!env) throw new Error(t("No such environment."));
    saved = saveEnvironment(repoId, { id: env.id, kind: env.kind, url: env.url, backend: env.backend ?? origin, backendUser: h.user }, undefined, h.password);
  } else saved = env ? saveEnvironment(repoId, { id: env.id, kind: env.kind, url: env.url, user: h.user }, h.password) : saveEnvironment(repoId, { kind: "test", label: "Test", url: origin, user: h.user }, h.password);
  held.delete(token);
  for (const [k, s] of searches) if (s.found.some((f) => f.token === token)) searches.delete(k);
  return saved;
}
