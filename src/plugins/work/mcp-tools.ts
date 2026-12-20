import { getSqlite } from "@/db";
import { errorMessage } from "@/lib/errors";
import { listRepos, type RepoView } from "@/lib/repos";
import { mcpHostsPoint, ticketTextsPoint, type McpHost, type TicketText } from "./mcp-point";
import { MCP_PRESETS, presetFor, type McpEntry, type McpHostView, type McpNeed, type McpOverview } from "./mcp-shared";

/**
 * The MCP servers a project's workers work with: what each worker program (its plugin's host) has, how each stands, which ones a project
 * needs for its tickets — and what a worker is told: the servers it has for this project, and the links on its ticket each one reads
 * (a Figma design in a comment, say). Nothing here knows a tracker or a program: the hosts and the ticket texts are contributed. Server only.
 */

async function hosts(): Promise<McpHost[]> {  return mcpHostsPoint.list().map((c) => c.impl);
}

function needsTable() {
  const db = getSqlite();
  db.exec("create table if not exists work_mcp_needs (repo_id integer not null, name text not null, hint text not null default '', links text, primary key (repo_id, name))");
  return db;
}

/** The servers a project needs for its tickets. */
export function mcpNeeds(repoId: number): McpNeed[] {
  return needsTable().prepare("select name, hint, links from work_mcp_needs where repo_id = ? order by name").all(repoId) as McpNeed[];
}

/** One need set (null: no longer needed). A server the presets know brings its hint and link pattern when none is given. */
export function setMcpNeed(repoId: number, name: string, need: { hint?: string; links?: string | null } | null): void {
  const db = needsTable();
  if (!need) {
    db.prepare("delete from work_mcp_needs where repo_id = ? and name = ?").run(repoId, name);
    return;
  }
  const preset = presetFor(name);
  const links = need.links === undefined ? (preset?.links ?? null) : need.links?.trim() || null;
  if (links) new RegExp(links, "i"); // (a pattern that isn't one: refused here, not at a worker's start)
  db.prepare("insert into work_mcp_needs (repo_id, name, hint, links) values (?, ?, ?, ?) on conflict(repo_id, name) do update set hint = excluded.hint, links = excluded.links").run(repoId, name.trim(), (need.hint ?? preset?.hint ?? "").trim(), links);
}

/** A host's answer, waited for at most `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)} s`)), ms))]);
}

// The last check per host and folder (connecting to each server takes a while): kept for what a worker is told, and shown until checked anew.
const checked = new Map<string, { at: number; servers: McpEntry[] }>();
const keyOf = (host: string, folder: string | null) => `${host}|${folder ?? ""}`;

/**
 * The servers read just now (not connected to), as they stood at the last check: a checked one's status and what it can do, and the ones only
 * a check finds (the claude.ai connectors).
 */
function withLastCheck(now: McpEntry[], last: McpEntry[] | undefined): McpEntry[] {
  if (!last) return now;
  const known = now.map((s) => {
    const was = last.find((x) => x.name === s.name);
    return was && s.status === "unchecked" ? { ...s, status: was.status, note: was.note, can: { ...s.can, ...was.can } } : s;
  });
  return [...known, ...last.filter((x) => !now.some((s) => s.name === x.name))];
}

/**
 * The servers Zeff itself gives every run of a worker program (not in the program's own settings, so its list doesn't show them): Zeff's own
 * (todos, the ticket's context, search — Jira's data comes through it), the plugins' — and Jira's, for the runs that write to Jira. Zeff's
 * own is asked now (its tool list, with the run's kind of key); Jira's stands as Zeff's Jira sync does.
 */
export async function zeffGivenServers(): Promise<McpEntry[]> {
  const out: McpEntry[] = [];
  const { currentAccountId } = await import("@/db/accounts");
  const { accountToken } = await import("@/lib/account-tokens");
  const account = currentAccountId();
  const base = (process.env.ZEFF_URL || `http://127.0.0.1:${process.env.PORT || 9333}`).replace(/\/$/, "");
  let zeff: Pick<McpEntry, "status" | "note"> = { status: "unchecked", note: null };
  try {
    const res = await fetch(`${base}/api/mcp/${encodeURIComponent(account)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accountToken("mcp", account)}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      signal: AbortSignal.timeout(8000),
    });
    zeff = res.ok ? { status: "connected", note: "Zeff's own — todos, the ticket's context and comments (Jira's data), search; given to every run" } : { status: res.status === 401 ? "needs-auth" : "failed", note: `Zeff's endpoint answered HTTP ${res.status}` };
  } catch (e) {
    zeff = { status: "failed", note: `Zeff's endpoint didn't answer: ${errorMessage(e).slice(0, 120)}` };
  }
  out.push({ name: "zeff", kind: "http", scope: "Zeff", ...zeff, can: {} });
  try {
    const { extWorkerMcpServers } = await import("@/lib/ext/work");
    for (const name of Object.keys(extWorkerMcpServers())) out.push({ name, kind: "stdio", scope: "Zeff plugin", status: "unchecked", note: "a plugin's — given to every run", can: {} });
  } catch {
    // (no plugins)
  }
  const { getJiraSyncConfig } = await import("@/lib/jira/sync");
  if (!getJiraSyncConfig().configured) out.push({ name: "zeff-jira", kind: "stdio", scope: "Zeff", status: "failed", note: "Zeff's Jira connection isn't set up (Jira tab)", can: {} });
  else {
    const all = await (await import("@/lib/sync/source-health")).sourceHealth({ stale: true });
    const h = all.find((x) => x.key === "jira") ?? all.find((x) => x.key === "flow:jira.sync");
    const ok = !h || h.state === "ok";
    out.push({ name: "zeff-jira", kind: "stdio", scope: "Zeff", status: ok ? "connected" : h!.state === "failing" || h!.state === "drift" ? "failed" : "unchecked", note: ok ? "Zeff's Jira connection works — given to the runs that write to Jira" : `Zeff's Jira sync: ${h!.state}`, can: {} });
  }
  return out;
}

async function viewOf(h: McpHost, folder: string | null, check: boolean, given: McpEntry[] = []): Promise<McpHostView> {
  const base = { id: h.id, name: h.name, signInNote: h.signInNote ?? null, canAdd: !!h.add };
  if (!h.available()) return { ...base, available: false, servers: [], error: null };
  try {
    const servers = await within(h.list(folder, check), check ? 150000 : 20000);
    if (check) checked.set(keyOf(h.id, folder), { at: Date.now(), servers });
    const own = check ? servers : withLastCheck(servers, checked.get(keyOf(h.id, folder))?.servers);
    return { ...base, available: true, servers: [...own, ...given.filter((g) => !own.some((s) => s.name === g.name))], error: null };
  } catch (e) {
    return { ...base, available: true, servers: [], error: errorMessage(e) };
  }
}

const repoView = (r: RepoView) => ({ id: r.id, name: r.name, path: r.path });

/** The popover's answer: every program's servers for the project (`check`: each connected to now), and what the project needs. */
export async function mcpOverview(repoId: number | null, check: boolean): Promise<McpOverview> {
  const repos = listRepos().filter((r) => r.ok);
  const repo = repoId == null ? null : (repos.find((r) => r.id === repoId) ?? null);
  const all = await hosts();
  const given = await zeffGivenServers().catch(() => []);
  return {
    repo: repo ? repoView(repo) : null,
    repos: repos.map((r) => ({ id: r.id, name: r.name })),
    hosts: await Promise.all(all.map((h) => viewOf(h, repo?.path ?? null, check, given))),
    needs: repo ? mcpNeeds(repo.id) : [],
    checkedAt: new Date().toISOString(),
  };
}

/** One thing done on a host's server (sign in, out, remove, on, off) — what to tell you. */
export async function mcpDo(hostId: string, op: "login" | "logout" | "remove" | "enable" | "disable", name: string, repoId: number | null): Promise<string> {
  const h = (await hosts()).find((x) => x.id === hostId);
  if (!h) throw new Error(`No program "${hostId}" here.`);
  const folder = repoId == null ? null : (listRepos().find((r) => r.id === repoId)?.path ?? null);
  checked.delete(keyOf(h.id, folder));
  if (op === "login") {
    if (!h.login) throw new Error(h.signInNote ?? `${h.name} has no sign-in of its own.`);
    return h.login(name, folder);
  }
  if (op === "logout" && h.logout) await h.logout(name, folder);
  else if (op === "remove" && h.remove) await h.remove(name, folder);
  else if ((op === "enable" || op === "disable") && h.setEnabled) await h.setEnabled(name, op === "enable", folder);
  else throw new Error(`${h.name} can't do that.`);
  return `${name}: ${op === "remove" ? "removed" : op === "logout" ? "signed out" : op === "enable" ? "on" : "off"}.`;
}

export async function mcpAdd(hostId: string, spec: import("./mcp-shared").McpSpec, repoId: number | null): Promise<void> {
  const h = (await hosts()).find((x) => x.id === hostId);
  if (!h?.add) throw new Error(`${h?.name ?? hostId} can't add a server here.`);
  if (!/^[\w.-]+$/.test(spec.name)) throw new Error("A server's name: letters, digits, - _ . only.");
  if (spec.transport !== "stdio" && !/^https?:\/\//.test(spec.url ?? "")) throw new Error("A remote server needs its URL (https://…).");
  if (spec.transport === "stdio" && !spec.command?.trim()) throw new Error("A local server needs its command.");
  const folder = repoId == null ? null : (listRepos().find((r) => r.id === repoId)?.path ?? null);
  checked.delete(keyOf(h.id, folder));
  await h.add(spec, folder);
}

/**
 * The servers a worker program (`provider`) keeps for a project's folder, for its worker in a copy of it elsewhere (a worktree) — none when
 * the program keeps none by folder, or they can't be read (the worker then has what the program gives it there).
 */
export async function projectServersFor(provider: string, repo: string): Promise<Record<string, unknown>> {
  const host = (await hosts()).find((h) => h.id === provider);
  try {
    return host?.folderServers?.(repo) ?? {};
  } catch (e) {
    console.error(`[mcp] ${provider}'s servers for ${repo}`, e);
    return {};
  }
}

/** The links on a ticket (its description and comments, from its tracker's plugin) matching a pattern — each once, where it was. */
export async function ticketLinks(ticket: string, pattern: string): Promise<{ url: string; where: TicketText }[]> {  let re: RegExp;
  try {
    re = new RegExp(pattern, "i");
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: { url: string; where: TicketText }[] = [];
  for (const c of ticketTextsPoint.list())
    for (const t of c.impl(ticket))
      for (const m of t.text.matchAll(/https?:\/\/[^\s|\]\)"'<>]+/g)) {
        const url = m[0].replace(/[.,;:]+$/, "");
        if (re.test(url) && !seen.has(url)) {
          seen.add(url);
          out.push({ url, where: t });
        }
      }
  return out;
}

const when = (at?: string | null) => (at ? new Date(at).toLocaleDateString("de-DE") : "");

/**
 * What a worker is told about its tools in a project (empty: nothing to tell): the servers the project needs and the ones its program has
 * that read a kind of link on the ticket — with that link, where it is (who wrote it, when), what to do with it, and whether the server
 * stood connected at the last check. Its program's servers read quickly (no connecting) — never a reason to hold the worker back.
 */
/** A tool a ticket's worker needs: the project needs it, or its ticket carries links of its kind — and how it stands with the program. */
export type TicketTool = McpNeed & { needed: boolean; there: boolean; /** A server the presets know (its id) — what sets it up. */ preset?: string; status: McpEntry["status"] | null; /** The links of its kind on the ticket, each with where it is. */ found: { url: string; where: TicketText }[] };

async function ticketTools(v: { repo: string; ticket: string | null; provider: string; check?: boolean }): Promise<TicketTool[]> {
  const repo = listRepos().find((r) => r.path === v.repo);
  const needs = repo ? mcpNeeds(repo.id) : [];
  const host = (await hosts()).find((h) => h.id === v.provider);
  let has: McpEntry[] = [];
  if (host?.available()) has = await within(host.list(v.repo, !!v.check), v.check ? 150000 : 20000).catch(() => []);
  // (checked now: kept as the last check — the MCP menu shows it too)
  if (host && v.check && has.length) checked.set(keyOf(host.id, v.repo), { at: Date.now(), servers: has });
  const last = host ? checked.get(keyOf(host.id, v.repo))?.servers : undefined;
  // (what the program says now wins — a sign-in since the last check; else that check's word)
  const statusOf = (name: string) => {
    const now = has.find((s) => s.name === name)?.status;
    return now && now !== "unchecked" ? now : (last?.find((s) => s.name === name)?.status ?? now ?? null);
  };
  // Needed ones, then those it has that the presets know a kind of link for.
  const items: (McpNeed & { needed: boolean })[] = [...needs.map((n) => ({ ...n, needed: true }))];
  for (const s of has) {
    const p = presetFor(s.name);
    if (p && !items.some((i) => i.name === s.name)) items.push({ name: s.name, hint: p.hint, links: p.links, needed: false });
  }
  // (and the ones the presets know a kind of link for that the program doesn't have — offered to set up; one server for a kind of link is enough)
  for (const p of MCP_PRESETS)
    if (p.links && !items.some((i) => i.name === p.spec.name || i.links === p.links)) items.push({ name: p.spec.name, hint: p.hint, links: p.links, needed: false, preset: p.id } as McpNeed & { needed: boolean; preset: string });
  const out: TicketTool[] = [];
  for (const i of items) {
    const links = v.ticket && i.links ? await ticketLinks(v.ticket, i.links) : [];
    // (one it merely has, with nothing on the ticket for it: not needed here)
    if (!i.needed && !links.length) continue;
    out.push({ ...i, found: links, there: has.some((s) => s.name === i.name), status: statusOf(i.name), ...(presetFor(i.name) ? { preset: presetFor(i.name)!.id } : {}) });
  }
  return out;
}

/** A precondition of a ticket's work at a glance: green (ready), yellow (not known yet), red (in the way) — and why. */
export type ToolLight = { name: string; light: "green" | "yellow" | "red"; note: string; /** What a click does about it (setUpTool): set-up — the presets know it; sign-in — added, not signed in. */ fix?: "set-up" | "sign-in" };

/** The lights for the tools a ticket's worker (`provider`) needs in `repo` — from what was last checked (the MCP menu checks anew). */
export async function toolLights(v: { repo: string; ticket: string | null; provider: string; check?: boolean }): Promise<ToolLight[]> {
  const host = (await hosts()).find((h) => h.id === v.provider);
  const who = host?.name ?? v.provider;
  return (await ticketTools(v)).map((i) => {
    const why = i.needed ? "the project needs it" : `the ticket links to it (${i.found.length})`;
    if (!i.there) return { name: i.name, light: "red", note: `not set up for ${who} — ${why}`, ...(i.preset ? { fix: "set-up" as const } : {}) };
    if (i.status === "connected") return { name: i.name, light: "green", note: `connected (${who})` };
    if (i.status === "needs-auth") return { name: i.name, light: "red", note: `not signed in (${who}) — ${why}`, ...(host?.login ? { fix: "sign-in" as const } : {}) };
    if (i.status === "failed") return { name: i.name, light: "red", note: `not reachable at the last check (${who})` };
    if (i.status === "disabled") return { name: i.name, light: "red", note: `turned off (${who})` };
    return { name: i.name, light: "yellow", note: `set up, not checked yet (${who}) — “Check again” connects to it` };
  });
}

/**
 * A tool a ticket needs, set up by your click: a server the presets know added to the program for the project's folder only (scope local —
 * nothing written into the repository), the project needing it from now on — then its sign-in (a browser opens on this computer). One
 * there already: only the sign-in. What to tell you.
 */
export async function setUpTool(hostId: string, repoPath: string, name: string): Promise<string> {
  const p = presetFor(name);
  if (!p) throw new Error(`"${name}" is no server Zeff knows how to set up — the agents can build one (🔔).`);
  const h = (await hosts()).find((x) => x.id === hostId);
  if (!h) throw new Error(`No program "${hostId}" here.`);
  const repo = listRepos().find((r) => r.path === repoPath) ?? null;
  const there = (await within(h.list(repoPath, false), 20000).catch(() => [] as McpEntry[])).some((s) => s.name === p.spec.name);
  if (!there) await mcpAdd(hostId, { ...p.spec, scope: "local" }, repo?.id ?? null);
  if (repo) setMcpNeed(repo.id, p.spec.name, {});
  checked.delete(keyOf(h.id, repoPath));
  if (!h.login) return `${p.label}: ${there ? "there already" : "added"}. ${h.signInNote ?? ""}`.trim();
  return h.login(p.spec.name, repoPath);
}

export async function projectToolsNote(v: { repo: string; ticket: string | null; provider: string }): Promise<string> {
  const lines: string[] = [];
  for (const i of await ticketTools(v)) {
    const st = i.status;
    const state = !i.there ? " — ⚠ bei dir nicht eingerichtet" : st === "needs-auth" ? " — ⚠ nicht angemeldet" : st === "failed" ? " — ⚠ zuletzt nicht erreichbar" : st === "disabled" ? " — ⚠ ausgeschaltet" : "";
    lines.push(`- **${i.name}**${state}${i.hint ? ` — ${i.hint}` : ""}`);
    for (const l of i.found.slice(0, 12)) lines.push(`  - ${l.where.what}${l.where.by ? ` von ${l.where.by}` : ""}${l.where.at ? ` (${when(l.where.at)})` : ""}: ${l.url}`);
  }
  if (!lines.length) return "";
  return [
    "### Werkzeuge (MCP) für dieses Ticket",
    "Diese MCP-Server sind für das Projekt vorgesehen — nutz sie, bevor du umsetzt; die Links stehen im Ticket:",
    ...lines,
    "Ist ein Server nicht eingerichtet, nicht erreichbar oder nicht angemeldet: nenn ihn im Ergebnisfeld `needs` (kind mcp, mit dem Link) und in deinem Bericht (unter Rückfragen), und setz nichts nach Vermutung um — Zeff bietet dem Nutzer an, ihn einzurichten.",
  ].join("\n");
}
