import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getPref, setPref } from "@/lib/prefs";
import type { McpEntry, McpHost } from "@/plugins/work/mcp-point";
import { openCliWindow, runCli } from "@/plugins/work/mcp-cli";
import { findCopilotCli } from "./cli";

/**
 * GitHub Copilot CLI's MCP servers, as its workers get them: `copilot mcp list --json` (yours, the folder's .mcp.json / .github/mcp.json,
 * its plugins', its built-in ones) — names, kinds and whether each is on; its headers and keys stay masked. It connects only when a
 * session uses them, so they are not checked here. Server only.
 */

type Listed = { type?: string; source?: string; enabled?: boolean; command?: unknown };

/** How a server stood the last time Copilot said (its logs): signed in and connected, or wanting a sign-in — and when. */
export type CopilotMcpState = { status: "connected" | "needs-auth"; at: string };

const newest = (a?: CopilotMcpState, b?: CopilotMcpState) => (!a ? b : !b ? a : b.at > a.at ? b : a);
/** The newest answer of a server whose own name begins with this one's ("figma" → "Figma MCP Server"; not "figma-desktop"). */
function answered(states: ReadonlyMap<string, CopilotMcpState>, name: string): CopilotMcpState | undefined {
  const n = name.toLowerCase();
  let best: CopilotMcpState | undefined;
  for (const [k, v] of states) if (k.startsWith("impl:") && (k.slice(5) === n || k.slice(5).startsWith(`${n} `))) best = newest(best, v);
  return best;
}

export function parseCopilotList(json: string, states: ReadonlyMap<string, CopilotMcpState> = new Map()): McpEntry[] {
  let servers: Record<string, Listed> = {};
  try {
    servers = (JSON.parse(json) as { mcpServers?: Record<string, Listed> }).mcpServers ?? {};
  } catch {
    return [];
  }
  return Object.entries(servers).map(([name, s]) => {
    const scope = s.source ?? null;
    const own = scope === "user";
    const kind = s.type ?? (s.command ? "stdio" : "http");
    const remote = kind === "http" || kind === "sse";
    const said = s.enabled !== false && remote ? newest(states.get(name), answered(states, name)) : undefined;
    const when = said ? said.at.slice(0, 16).replace("T", " ") : "";
    return {
      name,
      kind,
      scope,
      status: s.enabled === false ? "disabled" : (said?.status ?? "unchecked"),
      ...(said?.status === "needs-auth" ? { note: `Copilot's sessions couldn't use it (${when}): it wants you to sign in (in the browser, once).` } : said ? { note: `working — last answered ${when} UTC` } : {}),
      can: { remove: own, enable: s.enabled === false, disable: s.enabled !== false, login: remote && s.enabled !== false },
    };
  });
}

/** When you last started a sign-in to a server from here: a "wants a sign-in" Copilot logged before it is old news. */
const signedInAt = (name: string): string => getPref<string>(`copilot-mcp-signin:${name}`, "");

/**
 * How Copilot's servers stood lately, by its own logs (the last 3 days): "Successfully authenticated with <name>" — connected; "reporting
 * the server as needing auth" — wants a sign-in (unless you started one since). The newest word counts. Only the server's name and the time
 * are read from a line.
 */
export function copilotMcpStates(logDir = path.join(os.homedir(), ".copilot", "logs"), now = Date.now()): Map<string, CopilotMcpState> {
  const out = new Map<string, CopilotMcpState>();
  let files: { f: string; at: number }[] = [];
  try {
    files = fs
      .readdirSync(logDir)
      .filter((f) => f.endsWith(".log"))
      .map((f) => ({ f, at: fs.statSync(path.join(logDir, f)).mtimeMs }))
      .filter((x) => now - x.at < 3 * 864e5)
      .sort((a, b) => b.at - a.at)
      .slice(0, 30);
  } catch {
    return out;
  }
  const note = (name: string, v: CopilotMcpState) => {
    const was = out.get(name);
    if (!was || v.at > was.at) out.set(name, v);
  };
  for (const { f } of files) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(logDir, f), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const at = line.slice(0, 24);
      if (line.includes("reporting the server as needing auth")) {
        const name = /"server":"([^"]+)"/.exec(line)?.[1];
        if (name && at > signedInAt(name)) note(name, { status: "needs-auth", at });
      } else {
        const ok = /Successfully authenticated with (\S+)/.exec(line)?.[1];
        if (ok) note(ok, { status: "connected", at });
        // A session's server answered (it named itself — "Figma MCP Server"): connected. Kept by that name; parseCopilotList matches it.
        const impl = /Implementation \{ name: \\?"([^"\\]+)\\?"/.exec(line)?.[1];
        if (impl) note(`impl:${impl.toLowerCase()}`, { status: "connected", at });
      }
    }
  }
  return out;
}

/** The servers that want a sign-in, by Copilot's logs (see copilotMcpStates). */
export const copilotNeedsAuth = (logDir?: string, now?: number): Set<string> =>
  new Set([...copilotMcpStates(logDir, now)].filter(([, v]) => v.status === "needs-auth").map(([k]) => k));

const cli = () => {
  const c = findCopilotCli();
  if (!c) throw new Error("The Copilot CLI wasn't found (npm install -g @github/copilot, or set COPILOT_CLI).");
  return c;
};
const run = (args: string[], folder: string | null, timeoutMs?: number) => {
  const c = cli();
  return runCli(c.command, [...c.args, ...args], folder ?? os.homedir(), timeoutMs);
};

export const COPILOT_MCP_HOST: McpHost = {
  id: "copilot",
  name: "GitHub Copilot CLI",
  available: () => !!findCopilotCli(),
  signInNote: "A server that wants a sign-in (Figma …): “Sign in” opens a Copilot window that asks for it — confirm in the browser, then close the window.",
  async list(folder) {
    return parseCopilotList(await run(["mcp", "list", "--json"], folder), copilotMcpStates());
  },
  async login(name, folder) {
    // (Copilot signs in to a server only in its interactive session: `/mcp auth <name>` there, the browser asks you)
    const c = cli();
    openCliWindow(c.command, [...c.args, "-i", `/mcp auth ${name}`], folder ?? os.homedir(), `Copilot: sign in to ${name}`);
    setPref(`copilot-mcp-signin:${name}`, new Date().toISOString());
    return `A Copilot window opens and asks to sign in to ${name}: confirm in the browser, then close the window.`;
  },
  async add(spec, folder) {
    // (Copilot keeps the ones you add in your own settings — every project's workers get them)
    const target = spec.transport === "stdio" ? ["--", spec.command ?? "", ...(spec.args ?? [])] : ["--transport", spec.transport, spec.name, spec.url ?? ""];
    await run(["mcp", "add", ...(spec.transport === "stdio" ? [spec.name, ...target] : target)], folder);
  },
  async remove(name, folder) {
    await run(["mcp", "remove", name], folder);
  },
  async setEnabled(name, on, folder) {
    await run(["mcp", on ? "enable" : "disable", name], folder);
  },
};
