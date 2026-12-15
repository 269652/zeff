import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpEntry, McpHost, McpSpec, McpStatus } from "@/plugins/work/mcp-point";
import { runCli, startCli } from "@/plugins/work/mcp-cli";
import { findClaudeCli } from "./cli";

/**
 * Claude Code's MCP servers, as its workers get them: the user's and this project's (~/.claude.json — names and kinds read, nothing else),
 * the folder's .mcp.json, and the claude.ai connectors — how each stands, from `claude mcp list` (it connects to each). Server only.
 */

type Conf = Record<string, { type?: string }>;
const readJson = (file: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};
const slash = (p: string) => p.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();

/** The configured servers by scope (no connectors: those only `claude mcp list` knows). */
function configured(folder: string | null): McpEntry[] {
  const home = readJson(path.join(os.homedir(), ".claude.json")) ?? {};
  const out: McpEntry[] = [];
  const put = (servers: Conf | undefined, scope: string) => {
    for (const [name, s] of Object.entries(servers ?? {})) if (!out.some((e) => e.name === name)) out.push({ name, kind: s?.type ?? "stdio", scope, status: "unchecked", can: { remove: true, login: s?.type === "http" || s?.type === "sse", logout: s?.type === "http" || s?.type === "sse" } });
  };
  if (folder) {
    const projects = (home.projects ?? {}) as Record<string, { mcpServers?: Conf }>;
    // (one folder can be there under several spellings — C:\… and C:/… and c:/… — each with its own servers)
    for (const key of Object.keys(projects).filter((k) => slash(k) === slash(folder))) put(projects[key]?.mcpServers, "local");
    put((readJson(path.join(folder, ".mcp.json"))?.mcpServers ?? undefined) as Conf | undefined, "project");
  }
  put(home.mcpServers as Conf | undefined, "user");
  return out;
}

type ProjectConf = { mcpServers?: Record<string, unknown>; enabledMcpjsonServers?: string[]; disabledMcpjsonServers?: string[]; enableAllProjectMcpServers?: boolean; disabledMcpServers?: string[] };

/**
 * The servers Claude Code keeps for exactly this folder, whole: its local ones (~/.claude.json, by the folder's path — under each spelling of
 * it), then the folder's .mcp.json ones you approved there. Not the ones you turned off for it. For a worker in a worktree of the folder:
 * Claude keeps them by the path, so it wouldn't give them there (and would ask anew about the .mcp.json ones, which nobody answers).
 */
export function claudeFolderServers(folder: string, home = os.homedir()): Record<string, unknown> {
  const projects = ((readJson(path.join(home, ".claude.json")) ?? {}).projects ?? {}) as Record<string, ProjectConf>;
  const mine = Object.keys(projects)
    .filter((k) => slash(k) === slash(folder))
    .map((k) => projects[k] ?? {});
  const off = new Set(mine.flatMap((p) => p.disabledMcpServers ?? []));
  const out: Record<string, unknown> = {};
  for (const p of mine) for (const [name, s] of Object.entries(p.mcpServers ?? {})) if (!(name in out) && !off.has(name)) out[name] = s;
  const approved = (name: string) => mine.some((p) => p.enableAllProjectMcpServers === true || p.enabledMcpjsonServers?.includes(name)) && !mine.some((p) => p.disabledMcpjsonServers?.includes(name));
  const shared = (readJson(path.join(folder, ".mcp.json"))?.mcpServers ?? {}) as Record<string, unknown>;
  for (const [name, s] of Object.entries(shared)) if (!(name in out) && !off.has(name) && approved(name)) out[name] = s;
  return out;
}

/** "✔ Connected", "! Needs authentication", "✗ Failed to connect", "⏸ Pending approval" → how it stands. */
function statusOf(said: string): McpStatus {
  if (/connected/i.test(said) && !/fail|not/i.test(said)) return "connected";
  if (/auth/i.test(said)) return "needs-auth";
  if (/pending|approv/i.test(said)) return "pending";
  if (/disabled/i.test(said)) return "disabled";
  return "failed";
}

/** `claude mcp list`'s lines ("name: target - ✔ Connected") — the target (a command, a URL with a key in it) is left out. */
export function parseClaudeList(out: string): { name: string; kind: string; status: McpStatus; said: string }[] {
  return out.split(/\r?\n/).flatMap((line) => {
    const i = line.indexOf(": ");
    const j = line.lastIndexOf(" - ");
    if (i <= 0 || j <= i) return [];
    const name = line.slice(0, i).trim();
    const target = line.slice(i + 2, j);
    const said = line.slice(j + 3).trim();
    const kind = name.startsWith("claude.ai ") ? "connector" : /\((HTTP|SSE)\)\s*$/i.exec(target)?.[1].toLowerCase() ?? (/^https?:/.test(target) ? "http" : "stdio");
    return [{ name, kind, status: statusOf(said), said }];
  });
}

const cli = () => {
  const c = findClaudeCli();
  if (!c) throw new Error("The Claude CLI wasn't found — install Claude Code, or set CLAUDE_CLI.");
  return c;
};
const cwdOf = (folder: string | null) => folder ?? os.homedir();

export const CLAUDE_MCP_HOST: McpHost = {
  id: "claude",
  name: "Claude Code",
  available: () => !!findClaudeCli(),
  async list(folder, check) {
    const known = configured(folder);
    if (!check) return known;
    const said = parseClaudeList(await runCli(cli(), ["mcp", "list"], cwdOf(folder), 120000));
    const out = said.map((s): McpEntry => {
      const conf = known.find((k) => k.name === s.name);
      const remote = s.kind !== "stdio";
      return { name: s.name, kind: s.kind, scope: conf?.scope ?? (s.kind === "connector" ? "claude.ai" : null), status: s.status, note: s.status === "connected" ? null : s.said, can: { login: remote, logout: remote && s.status === "connected", remove: !!conf } };
    });
    // (one it has in its settings but didn't list — left out of a folder it doesn't trust yet, say)
    return [...out, ...known.filter((k) => !out.some((o) => o.name === k.name))];
  },
  async add(spec: McpSpec, folder) {
    const scope = folder ? spec.scope : "user";
    const target = spec.transport === "stdio" ? ["--", spec.command ?? "", ...(spec.args ?? [])] : [spec.url ?? ""];
    await runCli(cli(), ["mcp", "add", "--transport", spec.transport, "--scope", scope, spec.name, ...target], cwdOf(folder));
  },
  async remove(name, folder) {
    await runCli(cli(), ["mcp", "remove", name], cwdOf(folder));
  },
  async login(name, folder) {
    startCli(cli(), ["mcp", "login", name], cwdOf(folder));
    return `The browser opens for ${name} — sign in there, then check again.`;
  },
  async logout(name, folder) {
    await runCli(cli(), ["mcp", "logout", name], cwdOf(folder));
  },
  folderServers: (folder) => claudeFolderServers(folder),
};
