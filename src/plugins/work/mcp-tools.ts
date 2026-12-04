import { getSqlite } from "@/db";
import { errorMessage } from "@/lib/errors";
import { listRepos, type RepoView } from "@/lib/repos";
import { mcpHostsPoint, ticketTextsPoint, type McpHost, type TicketText } from "./mcp-point";
import { presetFor, type McpEntry, type McpHostView, type McpNeed, type McpOverview } from "./mcp-shared";

/**
 * The MCP servers a project's workers work with: what each worker program (its plugin's host) has, how each stands, which ones a project
 * needs for its tickets — and what a worker is told: the servers it has for this project, and the links on its ticket each one reads
 * (a Figma design in a comment, say). Nothing here knows a tracker or a program: the hosts and the ticket texts are contributed. Server only.
 */

async function hosts(): Promise<McpHost[]> {
  await import("@/plugins/contributions");
  return mcpHostsPoint.list().map((c) => c.impl);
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

async function viewOf(h: McpHost, folder: string | null, check: boolean): Promise<McpHostView> {
  const base = { id: h.id, name: h.name, signInNote: h.signInNote ?? null };
  if (!h.available()) return { ...base, available: false, servers: [], error: null };
  try {
    const servers = await within(h.list(folder, check), check ? 150000 : 20000);
    if (check) checked.set(keyOf(h.id, folder), { at: Date.now(), servers });
    return { ...base, available: true, servers: check ? servers : withLastCheck(servers, checked.get(keyOf(h.id, folder))?.servers), error: null };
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
  return {
    repo: repo ? repoView(repo) : null,
    repos: repos.map((r) => ({ id: r.id, name: r.name })),
    hosts: await Promise.all(all.map((h) => viewOf(h, repo?.path ?? null, check))),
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

/** The links on a ticket (its description and comments, from its tracker's plugin) matching a pattern — each once, where it was. */
export async function ticketLinks(ticket: string, pattern: string): Promise<{ url: string; where: TicketText }[]> {
  await import("@/plugins/contributions");
  let re: RegExp;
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
export type TicketTool = McpNeed & { needed: boolean; there: boolean; status: McpEntry["status"] | null; /** The links of its kind on the ticket, each with where it is. */ found: { url: string; where: TicketText }[] };

async function ticketTools(v: { repo: string; ticket: string | null; provider: string }): Promise<TicketTool[]> {
  const repo = listRepos().find((r) => r.path === v.repo);
  const needs = repo ? mcpNeeds(repo.id) : [];
  const host = (await hosts()).find((h) => h.id === v.provider);
  let has: McpEntry[] = [];
  if (host?.available()) has = await within(host.list(v.repo, false), 20000).catch(() => []);
  const last = host ? checked.get(keyOf(host.id, v.repo))?.servers : undefined;
  const statusOf = (name: string) => last?.find((s) => s.name === name)?.status ?? has.find((s) => s.name === name)?.status ?? null;
  // Needed ones, then those it has that the presets know a kind of link for.
  const items: (McpNeed & { needed: boolean })[] = [...needs.map((n) => ({ ...n, needed: true }))];
  for (const s of has) {
    const p = presetFor(s.name);
    if (p && !items.some((i) => i.name === s.name)) items.push({ name: s.name, hint: p.hint, links: p.links, needed: false });
  }
  const out: TicketTool[] = [];
  for (const i of items) {
    const links = v.ticket && i.links ? await ticketLinks(v.ticket, i.links) : [];
    // (one it merely has, with nothing on the ticket for it: not needed here)
    if (!i.needed && !links.length) continue;
    out.push({ ...i, found: links, there: has.some((s) => s.name === i.name), status: statusOf(i.name) });
  }
  return out;
}

/** A precondition of a ticket's work at a glance: green (ready), yellow (not known yet), red (in the way) — and why. */
export type ToolLight = { name: string; light: "green" | "yellow" | "red"; note: string };

/** The lights for the tools a ticket's worker (`provider`) needs in `repo` — from what was last checked (the MCP menu checks anew). */
export async function toolLights(v: { repo: string; ticket: string | null; provider: string }): Promise<ToolLight[]> {
  const host = (await hosts()).find((h) => h.id === v.provider);
  const who = host?.name ?? v.provider;
  return (await ticketTools(v)).map((i) => {
    const why = i.needed ? "the project needs it" : `the ticket links to it (${i.found.length})`;
    if (!i.there) return { name: i.name, light: "red", note: `not set up for ${who} — ${why}` };
    if (i.status === "connected") return { name: i.name, light: "green", note: `connected (${who})` };
    if (i.status === "needs-auth") return { name: i.name, light: "red", note: `not signed in (${who}) — ${why}` };
    if (i.status === "failed") return { name: i.name, light: "red", note: `not reachable at the last check (${who})` };
    if (i.status === "disabled") return { name: i.name, light: "red", note: `turned off (${who})` };
    return { name: i.name, light: "yellow", note: `set up, not checked yet (${who}) — the MCP menu checks it` };
  });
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
    "Ist ein Server nicht erreichbar oder nicht angemeldet: schreib das in deinen Bericht (unter Rückfragen) und setz nichts nach Vermutung um.",
  ].join("\n");
}
