import { execFile } from "node:child_process";
import path from "node:path";
import { currentAccount } from "@/db/accounts";
import { envAddresses, envFileExists, exampleAddresses } from "@/lib/env-file";
import type { SiteSignIn } from "@/lib/browser-signin";
import { t } from "@/lib/i18n/server";
import { getPref, setPref } from "@/lib/prefs";
import { getSecret, secretFrom, setSecret } from "@/lib/secrets/store";

/**
 * What Jira's setup is made of — the capabilities its setup step's buttons do (flow-actions.ts: jira.connection, jira.save-addresses,
 * jira.make-tokens, jira.boards, jira.follow-boards; the step itself is a block of the Team setup plugin): Jira's and Confluence's
 * addresses — this account's, else the ones `.env` names, else `.env.example`'s examples to start from —, after you signed in in the
 * automation Chrome (yourself, single sign-on and all) a Personal Access Token made there for each and kept in this account's Secrets:
 * what Zeff reads Jira with, and what the agents' Atlassian MCP gets (lib/jira/sync.ts). Then the boards to follow, found by name over
 * Jira's REST API. Server only.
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

/**
 * Whether you're signed in to Jira and Confluence in the automation Chrome — each site's own "who am I" asked with your session there
 * (lib/browser-signin.ts; no token made, nothing typed). Only addresses in use (not .env.example's example). `open`: a tab may be
 * opened at a site that has none; without it only tabs already there are asked — what the step asks again and again while you sign in.
 */
export async function signinState(open: boolean): Promise<{ jira: SiteSignIn | null; confluence: SiteSignIn | null; signedIn: boolean; user: string }> {
  const s = atlassianState();
  const inUse = (x: SiteState) => !!x.url && x.from !== null && x.from !== "example";
  const sites = [
    ...(inUse(s.jira) ? [{ key: "jira", base: s.jira.url, me: "/rest/api/2/myself" }] : []),
    ...(inUse(s.confluence) ? [{ key: "confluence", base: s.confluence.url, me: "/rest/api/user/current" }] : []),
  ];
  if (!sites.length) return { jira: null, confluence: null, signedIn: false, user: "" };
  const { whoIsSignedIn } = await import("@/lib/browser-signin");
  const r = await whoIsSignedIn(sites, { open });
  return { jira: r.jira ?? null, confluence: r.confluence ?? null, signedIn: !!r.jira?.user, user: r.jira?.user ?? "" };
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
  // (an answer in a shape boardList doesn't know — Jira or its REST client changed: a drift problem with a sample of what came)
  const { noteDrift, partWentWell } = await import("@/lib/problems");
  if (boardListKnown(payload)) partWentWell("drift", "jira.boards");
  else noteDrift({ part: "jira.boards", title: t("Jira's boards came in a shape Zeff doesn't read"), expected: "a list of boards, or Jira's page with values", got: payload, owner: { layer: "kernel", part: "src/plugins/jira/setup.ts boardList" } });
  const { enabledBoardIds } = await import("@/lib/jira/store");
  const on = new Set(enabledBoardIds());
  const account = (await import("@/db/accounts")).currentAccountId();
  for (const b of found) seenBoards().set(`${account}:${b.id}`, { name: b.name, type: b.type });
  return found.map((b) => ({ ...b, on: on.has(b.id) }));
}

// The boards a search showed (by account and number, since Zeff started): a board ticked by its number alone is followed with its name
// and kind — a view ticks boards by their number.
const g = globalThis as unknown as { __zeffJiraSeenBoards?: Map<string, { name: string; type: string }> };
const seenBoards = () => (g.__zeffJiraSeenBoards ??= new Map());

/** A board a search showed: its name and kind. */
export async function seenBoard(id: number): Promise<{ name: string; type: string } | null> {
  const account = (await import("@/db/accounts")).currentAccountId();
  return seenBoards().get(`${account}:${id}`) ?? null;
}

/** Whether boardList knows the answer's shape: a list, or a page with values or boards. */
export function boardListKnown(payload: unknown): boolean {
  const o = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  return Array.isArray(payload) || Array.isArray(o.values) || Array.isArray(o.boards);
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

/** The boards followed now (for the step and the GitLab projects step's choice) — each with its database in the Workspace (`href`, once it is there). */
export async function followedBoards(): Promise<{ id: number; name: string; type: string; href: string | null }[]> {
  const { listJiraBoards } = await import("@/lib/jira/store");
  const followed = listJiraBoards().filter((b) => b.enabled);
  const hrefOf = followed.length ? await boardHrefs() : () => null;
  return followed.map((b) => ({ id: b.id, name: b.name, type: b.type ?? "", href: hrefOf(b.id) }));
}

/** Where a board's database is in the Workspace (none yet, or no Workspace: null). */
async function boardHrefs(): Promise<(id: number) => string | null> {
  const { isInstalled } = await import("@/plugins/state");
  if (!isInstalled("jira-lage") || !isInstalled("workspace")) return () => null;
  const { jiraBoardDatabase } = await import("@/plugins/jira-lage/to-workspace");
  const { pageHref } = await import("@/plugins/workspace/slugs");
  return (id) => {
    try {
      const db = jiraBoardDatabase(`jira-${id}`);
      return db ? pageHref(db) : null;
    } catch {
      return null; // (no Workspace tables yet)
    }
  };
}

/**
 * The followed boards' databases in the Workspace, now: each made when it isn't there yet (Jira's columns, empty until the tickets
 * come in — the Jira sync started after fills them), so a new team can send a ticket to the agents from its board at once. What failed
 * is a problem kept for Zeff to repair (the Problems page) and said; nothing thrown.
 */
export async function boardDatabasesNow(): Promise<{ error?: string }> {
  const { isInstalled } = await import("@/plugins/state");
  if (!isInstalled("jira-lage") || !isInstalled("workspace")) return {};
  const { partWentWell, recordProblem } = await import("@/lib/problems");
  const ref = "jira.follow-boards";
  try {
    await (await import("@/plugins/jira-lage/to-workspace")).syncJiraBoardDatabases();
    partWentWell("action", ref);
    return {};
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    recordProblem({ kind: "action", ref, title: t("The followed Jira boards as databases in the Workspace"), error, detail: { stack: e instanceof Error ? e.stack : undefined, via: "jira.follow-boards (the Jira boards setup step)", note: "plugins/jira/setup.ts boardDatabasesNow → plugins/jira-lage/to-workspace.ts syncJiraBoardDatabases" } });
    return { error };
  }
}

export type JiraHealth = {
  /** Zeff has Jira's address and a token (its REST API is in use). */
  configured: boolean;
  /** The token answers: who it signs in as. */
  ok: boolean;
  user: string | null;
  error: string | null;
  /** The boards followed, each found in Jira under its name (readable: null — not asked, Jira didn't answer) and its database. */
  boards: { id: number; name: string; readable: boolean | null; href: string | null }[];
  /** Every followed board found in Jira (true while Jira doesn't answer: that is the connection's to say). */
  boardsOk: boolean;
  /** Every followed board has its database in the Workspace (true without the Workspace or Jira's boards plugin). */
  databasesOk: boolean;
};

const healthKept = (globalThis as { __zeffJiraHealth?: Map<string, { at: number; value: JiraHealth }> });

/**
 * How Jira holds up, for the Team setup's probes (src/rsi/probes.ts): the token asked who it is, each followed board looked for in Jira by
 * its name (renamed or gone: not found), and whether it has its database. Asked again after a minute at the earliest (three probes read
 * it). Names and numbers only — no ticket is read.
 */
export async function jiraHealth(): Promise<JiraHealth> {
  const account = (await import("@/db/accounts")).currentAccountId();
  const kept = (healthKept.__zeffJiraHealth ??= new Map()).get(account);
  if (kept && Date.now() - kept.at < 60000) return kept.value;
  const { jiraRestClient, checkJiraRest, withTimeout } = await import("@/lib/jira/connection");
  const followed = await followedBoards();
  const c = jiraRestClient();
  const withDb = async () => {
    const { isInstalled } = await import("@/plugins/state");
    return isInstalled("jira-lage") && isInstalled("workspace");
  };
  const databasesOk = !(await withDb()) || followed.every((b) => !!b.href);
  let value: JiraHealth;
  if (!c) value = { configured: false, ok: false, user: null, error: null, boards: followed.map((b) => ({ id: b.id, name: b.name, readable: null, href: b.href })), boardsOk: true, databasesOk };
  else {
    const check = await withTimeout(checkJiraRest(), 20000, "Jira").catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    const ok = !!check?.ok;
    const { resultToPayload } = await import("@/lib/mcp/stdio");
    const boards = await Promise.all(
      followed.slice(0, 20).map(async (b) => {
        if (!ok) return { id: b.id, name: b.name, readable: null, href: b.href };
        try {
          const payload = resultToPayload(await withTimeout(c.call("jira_get_agile_boards", { board_name: b.name, limit: 50 }), 15000, `Jira's board ${b.name}`));
          return { id: b.id, name: b.name, readable: boardList(payload).some((x) => x.id === b.id), href: b.href };
        } catch {
          return { id: b.id, name: b.name, readable: null, href: b.href };
        }
      }),
    );
    value = { configured: true, ok, user: check?.ok ? check.user : null, error: check && !check.ok ? check.error : null, boards, boardsOk: boards.every((b) => b.readable !== false), databasesOk };
  }
  healthKept.__zeffJiraHealth!.set(account, { at: Date.now(), value });
  return value;
}
