import { getPref, setPref } from "@/lib/prefs";
import { deleteSecret, getSecret, setSecret } from "@/lib/secrets/store";

/**
 * A code project's environments: its test, stage, live … systems — each its address, the HTTP basic-auth login in front of it (the
 * password kept encrypted in the Secrets store, never given back to a page), its backend and CMS, a note. What the agent board checks
 * a ticket against ("is it on test?") and what its agents are given to look at it. Per repo, so every board and ticket of the repo
 * knows them. Server only.
 */

export type EnvKind = "test" | "stage" | "prod" | "dev" | "other";
export type RepoEnv = { id: string; kind: EnvKind; label: string; url: string; user?: string; backend?: string; cms?: string; notes?: string };
/** As a page sees it: whether a password is kept — never the password. */
export type RepoEnvView = RepoEnv & { hasPassword: boolean };

const KEY = "repos.environments";
const KINDS: EnvKind[] = ["test", "stage", "prod", "dev", "other"];

const all = () => getPref<Record<string, RepoEnv[]>>(KEY, {});
export const secretName = (repoId: number, envId: string) => `REPO_ENV_${repoId}_${envId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PASSWORD`;

export function listEnvironments(repoId: number): RepoEnvView[] {
  return (all()[String(repoId)] ?? []).map((e) => ({ ...e, hasPassword: !!getSecret(secretName(repoId, e.id)) }));
}

/**
 * One environment kept (made when its id is new). `password`: undefined keeps the one kept, "" removes it. The address must be one
 * (http/https); a login in it is taken out into the fields.
 */
export function saveEnvironment(repoId: number, input: Partial<RepoEnv> & { url: string }, password?: string): RepoEnvView {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new Error("The address isn't one (https://…).");
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("The address isn't one (https://…).");
  // (a login written into the address: into its fields — the address kept without it)
  let user = (input.user ?? "").trim();
  if (url.username) {
    user ||= decodeURIComponent(url.username);
    if (url.password && password === undefined) password = decodeURIComponent(url.password);
    url.username = "";
    url.password = "";
  }
  const kind: EnvKind = KINDS.includes(input.kind as EnvKind) ? (input.kind as EnvKind) : "test";
  const list = all()[String(repoId)] ?? [];
  const id = (input.id ?? "").replace(/[^a-z0-9_]/gi, "").slice(0, 24) || `${kind}${list.filter((e) => e.kind === kind).length ? `_${list.length + 1}` : ""}`;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const env: RepoEnv = {
    id,
    kind,
    label: str(input.label, 60) || kind,
    url: url.toString().replace(/\/$/, url.pathname === "/" ? "" : "/"),
    ...(user ? { user: user.slice(0, 120) } : {}),
    ...(str(input.backend, 300) ? { backend: str(input.backend, 300) } : {}),
    ...(str(input.cms, 80) ? { cms: str(input.cms, 80) } : {}),
    ...(str(input.notes, 2000) ? { notes: str(input.notes, 2000) } : {}),
  };
  const next = list.some((e) => e.id === id) ? list.map((e) => (e.id === id ? env : e)) : [...list, env];
  setPref(KEY, { ...all(), [String(repoId)]: next });
  if (password !== undefined) setSecret(secretName(repoId, id), password);
  return { ...env, hasPassword: !!getSecret(secretName(repoId, id)) };
}

export function deleteEnvironment(repoId: number, envId: string): void {
  const list = all()[String(repoId)] ?? [];
  setPref(KEY, { ...all(), [String(repoId)]: list.filter((e) => e.id !== envId) });
  deleteSecret(secretName(repoId, envId));
}

/** An environment with its login, for Zeff's own checks and the agents it gives it to (server only — never to a page). */
export type EnvAccess = { url: string; user: string | null; password: string | null; label: string; repoId: number; envId: string };

export function environmentAccess(repoId: number, kind: EnvKind = "test"): EnvAccess | null {
  const env = (all()[String(repoId)] ?? []).find((e) => e.kind === kind);
  if (!env) return null;
  const password = getSecret(secretName(repoId, env.id)) || null;
  return { url: env.url, user: env.user ?? null, password, label: env.label, repoId, envId: env.id };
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
