import os from "node:os";
import type { McpEntry, McpHost } from "@/plugins/work/mcp-point";
import { runCli } from "@/plugins/work/mcp-cli";
import { findCopilotCli } from "./cli";

/**
 * GitHub Copilot CLI's MCP servers, as its workers get them: `copilot mcp list --json` (yours, the folder's .mcp.json / .github/mcp.json,
 * its plugins', its built-in ones) — names, kinds and whether each is on; its headers and keys stay masked. It connects only when a
 * session uses them, so they are not checked here. Server only.
 */

type Listed = { type?: string; source?: string; enabled?: boolean; command?: unknown };

export function parseCopilotList(json: string): McpEntry[] {
  let servers: Record<string, Listed> = {};
  try {
    servers = (JSON.parse(json) as { mcpServers?: Record<string, Listed> }).mcpServers ?? {};
  } catch {
    return [];
  }
  return Object.entries(servers).map(([name, s]) => {
    const scope = s.source ?? null;
    const own = scope === "user";
    return {
      name,
      kind: s.type ?? (s.command ? "stdio" : "http"),
      scope,
      status: s.enabled === false ? "disabled" : "unchecked",
      can: { remove: own, enable: s.enabled === false, disable: s.enabled !== false },
    };
  });
}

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
  signInNote: "Copilot signs in to a server the first time a session of it uses that server: start an interactive Copilot session once (Code tab) and confirm the sign-in there.",
  async list(folder) {
    return parseCopilotList(await run(["mcp", "list", "--json"], folder));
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
