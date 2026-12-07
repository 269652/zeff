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
export type EnvLogin = { id: string; kind: LoginKind; label: string; url?: string; user: string };
/** As a page sees it: whether a password is kept — never the password. */
export type RepoEnvView = Omit<RepoEnv, "logins"> & { hasPassword: boolean; hasBackendPassword: boolean; logins: (EnvLogin & { hasPassword: boolean })[] };
const LOGIN_KINDS: LoginKind[] = ["backend", "frontend", "app", "other"];
export const loginSecretName = (repoId: number, envId: string, loginId: string) => `REPO_ENV_${repoId}_${envId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${loginId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PASSWORD`;

const KEY = "repos.environments";
const KINDS: EnvKind[] = ["test", "stage", "prod", "dev", "other"];

const all = () => getPref<Record<string, RepoEnv[]>>(KEY, {});
export const secretName = (repoId: number, envId: string) => `REPO_ENV_${repoId}_${envId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PASSWORD`;
/** The password of the basic auth in front of an environment's backend, when it has its own. */
export const backendSecretName = (repoId: number, envId: string) => `REPO_ENV_${repoId}_${envId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_BACKEND_PASSWORD`;

export function listEnvironments(repoId: number): RepoEnvView[] {
  return (all()[String(repoId)] ?? []).map((e) => ({ ...e, hasPassword: !!getSecret(secretName(repoId, e.id)), hasBackendPassword: !!getSecret(backendSecretName(repoId, e.id)), logins: (e.logins ?? []).map((l) => ({ ...l, hasPassword: !!getSecret(loginSecretName(repoId, e.id, l.id)) })) }));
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
  const logins = env.logins ?? [];
  const id = String(input.id ?? "").replace(/[^a-z0-9_]/gi, "").slice(0, 24) || `${kind}${logins.some((l) => l.id === kind) ? `_${logins.length + 1}` : ""}`;
  const login: EnvLogin = { id, kind, label: String(input.label ?? "").trim().slice(0, 60) || kind, ...(url ? { url } : {}), user };
  const next = logins.some((l) => l.id === id) ? logins.map((l) => (l.id === id ? login : l)) : [...logins, login];
  setPref(KEY, { ...all(), [String(repoId)]: list.map((e) => (e.id === envId ? { ...e, logins: next } : e)) });
  if (password !== undefined) setSecret(loginSecretName(repoId, envId, id), password);
  return listEnvironments(repoId).find((e) => e.id === envId)!;
}

export function deleteEnvironmentLogin(repoId: number, envId: string, loginId: string): void {
  const list = all()[String(repoId)] ?? [];
  setPref(KEY, { ...all(), [String(repoId)]: list.map((e) => (e.id === envId ? { ...e, logins: (e.logins ?? []).filter((l) => l.id !== loginId) } : e)) });
  deleteSecret(loginSecretName(repoId, envId, loginId));
}

/** An environment's other logins with their passwords — for Zeff's agents only (server only, never to a page, never into a flow). */
export function environmentLogins(repoId: number, envId: string): (EnvLogin & { password: string | null })[] {
  const env = (all()[String(repoId)] ?? []).find((e) => e.id === envId);
  return (env?.logins ?? []).map((l) => ({ ...l, password: getSecret(loginSecretName(repoId, envId, l.id)) || null }));
}

export function deleteEnvironment(repoId: number, envId: string): void {
  const list = all()[String(repoId)] ?? [];
  for (const l of list.find((e) => e.id === envId)?.logins ?? []) deleteSecret(loginSecretName(repoId, envId, l.id));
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
  const env = (all()[String(repoId)] ?? []).find((e) => e.kind === kind);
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
