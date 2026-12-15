import { extensionPoint } from "@/lib/plugin-kit/extension-point";

/**
 * The MCP servers the workers' programs (Claude Code, Copilot CLI, …) can use: each program's plugin contributes a host — how it lists
 * its servers (with how each stands), adds, removes, signs in. Work reads them for the MCP popover and for what a worker is told it
 * has. Server only (the shapes are client-safe: mcp-shared.ts).
 */

export type { McpEntry, McpHostView, McpSpec, McpStatus } from "./mcp-shared";
import type { McpEntry, McpSpec } from "./mcp-shared";

export type McpHost = {
  /** The program ("claude", "copilot") — the provider id workers run with. */
  id: string;
  name: string;
  /** Installed here (its program found). */
  available(): boolean;
  /** Its servers as they stand for a folder (null: the user's own, no project) — `check`: asked to connect to each (slower). */
  list(folder: string | null, check: boolean): Promise<McpEntry[]>;
  add?(spec: McpSpec, folder: string | null): Promise<void>;
  remove?(name: string, folder: string | null): Promise<void>;
  /** Sign in (a browser opens on this computer): what to tell you. */
  login?(name: string, folder: string | null): Promise<string>;
  logout?(name: string, folder: string | null): Promise<void>;
  setEnabled?(name: string, on: boolean, folder: string | null): Promise<void>;
  /**
   * The servers it keeps for exactly this folder, whole (Claude Code's for a project, kept by the folder's path): a worker working in a copy
   * of the folder elsewhere (a worktree) is handed them in its run's config — the program itself wouldn't give them there. Run config's
   * shape: name → { type, url | command, … }. Server only; never shown.
   */
  folderServers?(folder: string): Record<string, unknown>;
  /** How it signs in where it has no login of its own (shown in the popover). */
  signInNote?: string;
};

export const mcpHostsPoint = extensionPoint<McpHost>("work.mcpHosts");

/**
 * What is written on a ticket where the ticket lives (its tracker's plugin: Jira, GitLab issues, Linear …): its description and comments,
 * for the links in them a worker should follow with an MCP server (a Figma design, say).
 */
export type TicketText = { what: string; by?: string | null; at?: string | null; text: string; /** A comment's own ref ("jira-comment:<id>") — marked done or not with it. */ ref?: string; /** Marked done (resolved) in Zeff. */ resolved?: boolean };
export const ticketTextsPoint = extensionPoint<(ticket: string) => TicketText[]>("work.ticketTexts");
