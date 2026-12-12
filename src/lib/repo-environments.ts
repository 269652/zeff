import { getPref, setPref } from "@/lib/prefs";
import { deleteSecret, getSecret, setSecret } from "@/lib/secrets/store";

/**
 * A code project's environments: its test, stage, live … systems — each its address, the HTTP basic-auth login in front of it (the
 * password kept encrypted in the Secrets store, never given back to a page), its backend and CMS, a note. What the agent board checks
 * a ticket against ("is it on test?") and what its agents are given to look at it. Per repo, so every board and ticket of the repo
 * knows them. Server only.
 */

export type EnvKind = "test" | "stage" | "prod" | "dev" | "other";
export type RepoEnv = { id: string; kind: EnvKind; label: string; url: string; user?: string; backend?: string; /** The HTTP basic auth in front of the backend's address, when it has its own (none: the environment's `user`). */ backendUser?: string; cms?: string; notes?: string; /** Its other logins — the CMS backend's, an app's … (the HTTP basic auth in front is `user`). */ logins?: EnvLogin[] };
/** A login of an environment besides its HTTP basic auth: what it is for, where you sign in, the user — its password in the Secrets store. */
export type LoginKind = "backend" | "frontend" | "app" | "other";
export type EnvLogin = { id: string; kind: LoginKind; label: string; url?: string; user: string; /** When it was last kept — of several of a kind, the newest counts. */ at?: string };

/** A login's id not taken yet: its kind, else its kind with the first free number. */
function freeId(kind: string, logins: EnvLogin[]): string {
  if (!logins.some((l) => l.id === kind)) return kind;
  for (let n = 2; ; n++) if (!logins.some((l) => l.id === `${kind}_${n}`)) return `${kind}_${n}`;
}

/** Of an environment's logins, the one of a kind that counts: the last kept (none dated: the last in the list). */
export function newestLogin<T extends EnvLogin>(logins: T[], kind: LoginKind): T | undefined {
  return logins
    .map((l, i) => ({ l, i }))
    .filter((x) => x.l.kind === kind)
    .sort((a, b) => (a.l.at ?? "").localeCompare(b.l.at ?? "") || a.i - b.i)
    .at(-1)?.l;
}
/** As a page sees it: whether a password is kept — never the password. */
export type RepoEnvView = Omit<RepoEnv, "logins"> & { hasPassword: boolean; hasBackendPassword: boolean; logins: (EnvLogin & { hasPassword: boolean })[] };
const LOGIN_KINDS: LoginKind[] = ["backend", "frontend", "app", "other"];
/**
 * The password of one of an environment's logins — under "LOGIN_": a login's id ("backend") never meets the environment's own names
 * (before, the CMS login "backend" and the backend's basic auth were one secret: keeping one overwrote the other).
 */
export const loginSecretName = (repoId: number, envId: string, loginId: string) => `REPO_ENV_${repoId}_${envId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_LOGIN_${loginId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PASSWORD`;
const legacyLoginSecretName = (repoId: number, envId: string, loginId: string) => `REPO_ENV_${repoId}_${envId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${loginId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PASSWORD`;

/**
 * A login's password — moved over from its old name once. Not where the old name was the environment's own (the login "backend" shared the
 * backend's basic auth: what is kept there now is the basic auth's — that login's password is asked for again).
 */
/** A login's password gone — under its name and its old one (never the environment's own). */
function deleteLoginSecret(repoId: number, envId: string, loginId: string): void {
  deleteSecret(loginSecretName(repoId, envId, loginId));
  const old = legacyLoginSecretName(repoId, envId, loginId);
  if (old !== backendSecretName(repoId, envId) && old !== secretName(repoId, envId)) deleteSecret(old);
}

function loginPassword(repoId: number, envId: string, loginId: string): string {
  const name = loginSecretName(repoId, envId, loginId);
  const now = getSecret(name);
  if (now) return now;
  const old = legacyLoginSecretName(repoId, envId, loginId);
  if (old === backendSecretName(repoId, envId) || old === secretName(repoId, envId)) return "";
  const was = getSecret(old);
  if (was) {
    setSecret(name, was);
    deleteSecret(old);
  }
  return was;
}

const KEY = "repos.environments";
const KINDS: EnvKind[] = ["test", "stage", "prod", "dev", "other"];

const all = () => getPref<Record<string, RepoEnv[]>>(KEY, {});
export const secretName = (repoId: number, envId: string) => `REPO_ENV_${repoId}_${envId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PASSWORD`;
/** The password of the basic auth in front of an environment's backend, when it has its own. */
export const backendSecretName = (repoId: number, envId: string) => `REPO_ENV_${repoId}_${envId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_BACKEND_PASSWORD`;

export function listEnvironments(repoId: number): RepoEnvView[] {
  return (all()[String(repoId)] ?? []).map((e) => ({ ...e, hasPassword: !!getSecret(secretName(repoId, e.id)), hasBackendPassword: !!getSecret(backendSecretName(repoId, e.id)), logins: (e.logins ?? []).map((l) => ({ ...l, hasPassword: !!loginPassword(repoId, e.id, l.id) })) }));
}

/**
 * One environment kept (made when its id is new). `password`: undefined keeps the one kept, "" removes it. The address must be one
 * (http/https); a login in it is taken out into the fields.
 */
export function saveEnvironment(repoId: number, input: Partial<RepoEnv> & { url: string }, password?: string, backendPassword?: string): RepoEnvView {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new Error("The address isn't one (https://…).");
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("The address isn't one (https://…).");
  // (a login written into the address: into its fields — the address kept without it)
  const kind: EnvKind = KINDS.includes(input.kind as EnvKind) ? (input.kind as EnvKind) : "test";
  const list = all()[String(repoId)] ?? [];
  const id0 = (input.id ?? "").replace(/[^a-z0-9_]/gi, "").slice(0, 24) || `${kind}${list.filter((e) => e.kind === kind).length ? `_${list.length + 1}` : ""}`;
  const id = id0;
  const had = list.find((e) => e.id === id);
  let user = ("user" in input ? (input.user ?? "") : (had?.user ?? "")).trim();
  if (url.username) {
    user ||= decodeURIComponent(url.username);
    if (url.password && password === undefined) password = decodeURIComponent(url.password);
    url.username = "";
    url.password = "";
  }
  // (a field not given at all — a short form that asks only for the address and its login — stays as kept; given empty, it is removed)
  const str = (k: "label" | "backend" | "backendUser" | "cms" | "notes", max: number) => {
    const v = k in input ? input[k] : had?.[k];
    return typeof v === "string" ? v.trim().slice(0, max) : "";
  };
  const backend = str("backend", 300);
  const env: RepoEnv = {
    id,
    kind,
    label: str("label", 60) || kind,
    url: url.toString().replace(/\/$/, url.pathname === "/" ? "" : "/"),
    ...(user ? { user: user.slice(0, 120) } : {}),
    ...(backend ? { backend } : {}),
    ...(backend && str("backendUser", 120) ? { backendUser: str("backendUser", 120) } : {}),
    ...(str("cms", 80) ? { cms: str("cms", 80) } : {}),
    ...(str("notes", 2000) ? { notes: str("notes", 2000) } : {}),
    // (its other logins stay as they are — they are kept one by one: saveEnvironmentLogin)
    ...(had?.logins?.length ? { logins: had.logins } : {}),
  };
  const next = list.some((e) => e.id === id) ? list.map((e) => (e.id === id ? env : e)) : [...list, env];
  setPref(KEY, { ...all(), [String(repoId)]: next });
  if (password !== undefined) setSecret(secretName(repoId, id), password);
  if (backendPassword !== undefined) setSecret(backendSecretName(repoId, id), backendPassword);
  return listEnvironments(repoId).find((e) => e.id === id)!;
}

/**
 * A login of an environment kept (the CMS backend's, an app's …): made when its id is new, else changed. `password`: undefined keeps the
 * one kept, "" removes it. Its address: where you sign in (the backend's), if not the environment's own.
 */
export function saveEnvironmentLogin(repoId: number, envId: string, input: { id?: string; kind?: string; label?: string; url?: string; user: string }, password?: string): RepoEnvView {
  const list = all()[String(repoId)] ?? [];
  const env = list.find((e) => e.id === envId);
  if (!env) throw new Error("No such environment.");
  const user = String(input.user ?? "").trim().slice(0, 120);
  if (!user) throw new Error("A login needs its user.");
  const kind: LoginKind = LOGIN_KINDS.includes(input.kind as LoginKind) ? (input.kind as LoginKind) : "backend";
  let url = String(input.url ?? "").trim();
  if (url) {
    try {
      const u = new URL(url, env.url);
      if (!/^https?:$/.test(u.protocol)) throw new Error();
      url = u.toString();
    } catch {
      throw new Error("The address isn't one (https://…).");
    }
  }
  let logins = env.logins ?? [];
  // (no id — a card asked for it: the same user's login of that kind is changed, not one more made beside it)
  const same = !input.id ? logins.find((l) => l.kind === kind && l.user.toLowerCase() === user.toLowerCase()) : undefined;
  const id = String(input.id ?? same?.id ?? "").replace(/[^a-z0-9_]/gi, "").slice(0, 24) || freeId(kind, logins);
  // (its password given anew: the other entries of the same user and kind go — the old copies whose passwords no longer count)
  if (password) {
    for (const l of logins.filter((l) => l.id !== id && l.kind === kind && l.user.toLowerCase() === user.toLowerCase())) deleteLoginSecret(repoId, envId, l.id);
    logins = logins.filter((l) => l.id === id || l.kind !== kind || l.user.toLowerCase() !== user.toLowerCase());
  }
  const login: EnvLogin = { id, kind, label: String(input.label ?? "").trim().slice(0, 60) || kind, ...(url ? { url } : {}), user, at: new Date().toISOString() };
  const next = logins.some((l) => l.id === id) ? logins.map((l) => (l.id === id ? login : l)) : [...logins, login];
  setPref(KEY, { ...all(), [String(repoId)]: list.map((e) => (e.id === envId ? { ...e, logins: next } : e)) });
  if (password !== undefined) setSecret(loginSecretName(repoId, envId, id), password);
  return listEnvironments(repoId).find((e) => e.id === envId)!;
}

/**
 * The HTTP basic auth in front of an address kept where it belongs: on the environment's own host — the environment's; else the backend's
 * (the address becoming the backend's when it has none on that host). `password`: undefined keeps the one kept.
 */
export function saveBasicAuthFor(repoId: number, envId: string, url: string, user: string, password?: string): RepoEnvView {
  const env = (all()[String(repoId)] ?? []).find((e) => e.id === envId);
  if (!env) throw new Error("No such environment.");
  const u = user.trim();
  if (!u) throw new Error("A login needs its user.");
  const host = (x: string) => {
    try {
      return new URL(x).host;
    } catch {
      return "";
    }
  };
  if (host(url) === host(env.url)) return saveEnvironment(repoId, { id: env.id, kind: env.kind, url: env.url, user: u }, password);
  const backend = env.backend && host(env.backend) === host(url) ? env.backend : url;
  return saveEnvironment(repoId, { id: env.id, kind: env.kind, url: env.url, backend, backendUser: u }, undefined, password);
}

export function deleteEnvironmentLogin(repoId: number, envId: string, loginId: string): void {
  const list = all()[String(repoId)] ?? [];
  setPref(KEY, { ...all(), [String(repoId)]: list.map((e) => (e.id === envId ? { ...e, logins: (e.logins ?? []).filter((l) => l.id !== loginId) } : e)) });
  deleteLoginSecret(repoId, envId, loginId);
}

/** An environment's other logins with their passwords — for Zeff's agents only (server only, never to a page, never into a flow). */
export function environmentLogins(repoId: number, envId: string): (EnvLogin & { password: string | null })[] {
  const env = (all()[String(repoId)] ?? []).find((e) => e.id === envId);
  return (env?.logins ?? []).map((l) => ({ ...l, password: loginPassword(repoId, envId, l.id) || null }));
}

export function deleteEnvironment(repoId: number, envId: string): void {
  const list = all()[String(repoId)] ?? [];
  for (const l of list.find((e) => e.id === envId)?.logins ?? []) deleteLoginSecret(repoId, envId, l.id);
  setPref(KEY, { ...all(), [String(repoId)]: list.filter((e) => e.id !== envId) });
  deleteSecret(secretName(repoId, envId));
  deleteSecret(backendSecretName(repoId, envId));
}

/**
 * An environment with its login, for Zeff's own checks and the agents it gives it to (server only — never to a page). `backend`: its backend's
 * address with the basic auth in front of it — its own when it has one, else the environment's.
 */
export type EnvAccess = { url: string; user: string | null; password: string | null; label: string; repoId: number; envId: string; backend: { url: string; user: string | null; password: string | null } | null };

export function environmentAccess(repoId: number, kind: EnvKind = "test"): EnvAccess | null {
  return accessOf(repoId, (all()[String(repoId)] ?? []).find((e) => e.kind === kind));
}

/** The same for one environment by its id (a login checked from its card). */
export function environmentAccessById(repoId: number, envId: string): EnvAccess | null {
  return accessOf(repoId, (all()[String(repoId)] ?? []).find((e) => e.id === envId));
}

function accessOf(repoId: number, env: RepoEnv | undefined): EnvAccess | null {
  if (!env) return null;
  const password = getSecret(secretName(repoId, env.id)) || null;
  const backend = env.backend ? (env.backendUser ? { url: env.backend, user: env.backendUser, password: getSecret(backendSecretName(repoId, env.id)) || null } : { url: env.backend, user: env.user ?? null, password }) : null;
  return { url: env.url, user: env.user ?? null, password, label: env.label, repoId, envId: env.id, backend };
}

/** The Authorization header of a login (none: no login). */
export function basicAuth(a: Pick<EnvAccess, "user" | "password"> | null): Record<string, string> {
  if (!a?.user) return {};
  return { Authorization: `Basic ${Buffer.from(`${a.user}:${a.password ?? ""}`).toString("base64")}` };
}

/** An address with the login written into it (https://user:password@host/…) — for an agent's browser; as is without a login. */
export function urlWithLogin(url: string, a: Pick<EnvAccess, "user" | "password"> | null): string {
  if (!a?.user) return url;
  try {
    const u = new URL(url);
    u.username = encodeURIComponent(a.user);
    u.password = encodeURIComponent(a.password ?? "");
    return u.toString();
  } catch {
    return url;
  }
}
