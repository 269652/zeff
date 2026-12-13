import { execFile } from "node:child_process";
import path from "node:path";
import { currentAccount } from "@/db/accounts";
import { envAddresses, envFileExists, exampleAddresses } from "@/lib/env-file";
import { t } from "@/lib/i18n/server";
import { getPref, setPref } from "@/lib/prefs";
import { getSecret, secretFrom, setSecret } from "@/lib/secrets/store";

/**
 * Jira's part of the setup assistant (setup-steps.tsx): Jira's and Confluence's addresses — this account's, else the ones `.env` names,
 * else `.env.example`'s examples to start from —, the sign-in in the automation Chrome (you sign in yourself, single sign-on and all),
 * then a Personal Access Token made there for each and kept in this account's Secrets: what Zeff reads Jira with, and what the agents'
 * Atlassian MCP gets (lib/jira/sync.ts). Then the boards to follow, found by name over Jira's REST API. Server only.
 */

export type Site = "jira" | "confluence";
const URL_KEY: Record<Site, string> = { jira: "JIRA_URL", confluence: "CONFLUENCE_URL" };
const TOKEN_KEY: Record<Site, string> = { jira: "JIRA_PERSONAL_TOKEN", confluence: "CONFLUENCE_PERSONAL_TOKEN" };
const isAddress = (v: string) => /^https?:\/\/[^\s/$.?#][^\s]*$/i.test(v);
const tidy = (v: string) => String(v ?? "").trim().replace(/\/+$/, "");

export type SiteState = {
  /** The address to use (empty: none known). */
  url: string;
  /** Where it comes from: this account, the .env file, the environment, .env.example's example, or nowhere. */
  from: "account" | "env-file" | "env" | "example" | null;
  /** Where the token comes from: this account's own, the environment's (shared by every account), or none. */
  token: "account" | "env" | null;
};
export type AtlassianState = { jira: SiteState; confluence: SiteState; envFile: boolean; example: { jira?: string; confluence?: string }; connected: { user: string; at: string } | null };

/** What the step shows: each address and where it is from, whether a token is this account's own. */
export function atlassianState(): AtlassianState {
  const file = envAddresses();
  const example = exampleAddresses();
  const site = (s: Site): SiteState => {
    const key = URL_KEY[s] as "JIRA_URL" | "CONFLUENCE_URL";
    const own = secretFrom(key) === "account" ? getSecret(key) : "";
    const env = process.env[key]?.trim() ?? "";
    const [url, from] = own ? [own, "account" as const] : file[key] ? [file[key]!, "env-file" as const] : env ? [env, "env" as const] : example[key] ? [example[key]!, "example" as const] : ["", null];
    return { url: tidy(url), from, token: secretFrom(TOKEN_KEY[s]) };
  };
  return { jira: site("jira"), confluence: site("confluence"), envFile: envFileExists(), example: { jira: example.JIRA_URL, confluence: example.CONFLUENCE_URL }, connected: getPref<{ user: string; at: string } | null>("setup.atlassian", null) };
}

/** The addresses kept for this account (Confluence may be empty: then none). */
export function saveAddresses(v: { jira: string; confluence?: string }): void {
  const jira = tidy(v.jira);
  const confluence = tidy(v.confluence ?? "");
  if (!isAddress(jira)) throw new Error(t("Jira's address must start with https:// (e.g. https://jira.example.com)."));
  if (confluence && !isAddress(confluence)) throw new Error(t("Confluence's address must start with https:// (e.g. https://confluence.example.com)."));
  setSecret("JIRA_URL", jira);
  setSecret("CONFLUENCE_URL", confluence);
}

/** The site in front in the automation Chrome, to sign in there. */
export async function openSignIn(site: Site): Promise<{ ok: boolean; message: string }> {
  const url = getSecret(URL_KEY[site]);
  if (!isAddress(url)) return { ok: false, message: t("Save the address first.") };
  const { openInAutomationChrome } = await import("@/lib/attention");
  return openInAutomationChrome(url, site === "jira" ? "Jira" : "Confluence");
}

type TokenResult = { ok: boolean; token?: string; user?: string; signin?: boolean; error?: string };

/** browser-token.mjs run in this account's automation Chrome: the tokens, or why not. */
function runBrowserToken(targets: { key: Site; base: string }[], name: string): Promise<{ results?: Partial<Record<Site, TokenResult>>; error?: string }> {
  return new Promise((resolve) => {
    void import("@/plugins/drivers").then(({ automationEnv }) => {
      const script = path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "plugins", "jira", "browser-token.mjs");
      execFile(process.execPath, [script, JSON.stringify({ targets, name, days: 365 })], { timeout: 120000, windowsHide: true, maxBuffer: 1024 * 1024, env: { ...process.env, ...automationEnv() } }, (err, stdout) => {
        try {
          resolve(JSON.parse(String(stdout ?? "")));
        } catch {
          resolve({ error: err ? String(err.message).split("\n")[0].slice(0, 300) : t("The automation Chrome didn't answer.") });
        }
      });
    });
  });
}

/** How a site's token went — never the token itself. */
export type TokenView = { ok: boolean; user?: string; signin?: boolean; error?: string };
export type TokensReport = { jira: TokenView; confluence: TokenView | null; user: string | null };

/**
 * Signed in in the automation Chrome: a token made for Jira (and Confluence, when its address is set) and kept in this account's
 * Secrets, then the connection checked with it. The tokens never leave the server: the report says only who and whether.
 */
export async function makeTokens(): Promise<TokensReport> {
  const jira = getSecret("JIRA_URL");
  const confluence = getSecret("CONFLUENCE_URL");
  if (!isAddress(jira)) throw new Error(t("Save the address first."));
  const day = new Date().toISOString().slice(0, 10);
  const name = `Zeff · ${currentAccount().name} · ${day}`;
  const targets = [{ key: "jira" as const, base: tidy(jira) }, ...(isAddress(confluence) ? [{ key: "confluence" as const, base: tidy(confluence) }] : [])];
  const out = await runBrowserToken(targets, name);
  if (out.error || !out.results) throw new Error(out.error ?? t("The automation Chrome didn't answer."));
  const strip = (r: TokenResult | undefined): TokenView => (r ? { ok: !!r.ok, ...(r.user ? { user: r.user } : {}), ...(r.signin ? { signin: true } : {}), ...(r.error ? { error: r.error } : {}) } : { ok: false, error: t("No answer for it.") });
  const j = out.results.jira;
  const c = out.results.confluence;
  if (j?.ok && j.token) setSecret("JIRA_PERSONAL_TOKEN", j.token);
  if (c?.ok && c.token) setSecret("CONFLUENCE_PERSONAL_TOKEN", c.token);
  let user: string | null = null;
  if (j?.ok) {
    const check = await (await import("@/lib/jira/connection")).checkJiraRest();
    if (check?.ok) user = check.user;
    else throw new Error(t("The Jira token was made, but Jira doesn't take it: {why}", { why: check?.error ?? "?" }));
    setPref("setup.atlassian", { user, at: new Date().toISOString() });
  }
  return { jira: strip(j), confluence: targets.length > 1 ? strip(c) : null, user };
}

export type BoardHit = { id: number; name: string; type: string; on: boolean };

/** Jira's boards by name (all you may see — Jira says which), the ones followed already marked. */
export async function searchBoards(q: string): Promise<BoardHit[]> {
  const c = (await import("@/lib/jira/connection")).jiraRestClient();
  if (!c) throw new Error(t("Connect Jira first (the step before)."));
  // (the client answers as an MCP tool does — the list inside its envelope)
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const payload = resultToPayload(await c.call("jira_get_agile_boards", { ...(q.trim() ? { board_name: q.trim() } : {}), limit: 50 }));
  const found = boardList(payload);
  const { enabledBoardIds } = await import("@/lib/jira/store");
  const on = new Set(enabledBoardIds());
  return found.map((b) => ({ ...b, on: on.has(b.id) }));
}

/** The boards in a jira_get_agile_boards answer (a list, or Jira's own page with `values`), the ones without a number left out. */
export function boardList(payload: unknown): { id: number; name: string; type: string }[] {
  const o = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const list = Array.isArray(payload) ? payload : Array.isArray(o.values) ? o.values : Array.isArray(o.boards) ? o.boards : [];
  return (list as Record<string, unknown>[])
    .map((b) => ({ id: Number(b?.id), name: String(b?.name ?? ""), type: String(b?.type ?? "") }))
    .filter((b) => Number.isFinite(b.id) && b.id > 0);
}

/** The boards followed from now on (the next Jira sync brings their tickets, each board a database in the Workspace); the rest left as they are. */
export async function chooseBoards(boards: { id: number; name: string; type?: string }[], off: number[] = []): Promise<number> {
  const { setBoardEnabled, upsertBoards } = await import("@/lib/jira/store");
  const list = boards.filter((b) => Number.isFinite(b.id) && b.id > 0).map((b) => ({ id: b.id, name: String(b.name).slice(0, 200), type: b.type ?? null }));
  upsertBoards(list);
  for (const b of list) setBoardEnabled(b.id, true);
  for (const id of off) setBoardEnabled(id, false);
  return list.length;
}

/** The boards followed now (for the step and the GitLab projects step's choice). */
export async function followedBoards(): Promise<{ id: number; name: string }[]> {
  const { listJiraBoards } = await import("@/lib/jira/store");
  return listJiraBoards()
    .filter((b) => b.enabled)
    .map((b) => ({ id: b.id, name: b.name }));
}
