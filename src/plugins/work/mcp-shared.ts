/** The MCP popover's shapes and the servers it offers to add (client-safe). */

export type McpStatus = "connected" | "needs-auth" | "failed" | "pending" | "disabled" | "unchecked";

/** One server as a program has it — never its command line, headers or keys. */
export type McpEntry = {
  name: string;
  /** http, sse, stdio, or a claude.ai connector. */
  kind: string;
  /** Where it is set: user, project, local, builtin, claude.ai … */
  scope: string | null;
  status: McpStatus;
  /** What the program said, when it is not plainly well. */
  note?: string | null;
  can: { login?: boolean; logout?: boolean; remove?: boolean; enable?: boolean; disable?: boolean };
};

export type McpHostView = { id: string; name: string; available: boolean; signInNote: string | null; servers: McpEntry[]; error: string | null; /** It can add a server from here. */ canAdd?: boolean };

export type McpSpec = { name: string; transport: "http" | "sse" | "stdio"; url?: string; command?: string; args?: string[]; scope: "user" | "project" | "local" };

/** A server a project needs for its tickets — and what a worker is told to do with it, when a link of its kind is on the ticket. */
export type McpNeed = { name: string; hint: string; links: string | null };

/** The popover's whole answer for a project (null: none — the user's own). */
export type McpOverview = { repo: { id: number; name: string; path: string } | null; repos: { id: number; name: string }[]; hosts: McpHostView[]; needs: McpNeed[]; checkedAt: string };

/**
 * Servers people commonly need for tickets — added in one click, with what a worker does with them. `links`: a pattern for the links on a
 * ticket this server reads (a regular expression's source, case-insensitive).
 */
export const MCP_PRESETS: { id: string; label: string; spec: Omit<McpSpec, "scope">; hint: string; links: string | null }[] = [
  {
    id: "figma",
    label: "Figma (remote)",
    spec: { name: "figma", transport: "http", url: "https://mcp.figma.com/mcp" },
    hint: "Figma-Links im Ticket oder in Kommentaren sind das Design: hol dir mit dem figma-Server zu jedem Link den Design-Kontext (get_design_context mit fileKey und nodeId aus der URL, node-id 4918-51697 → 4918:51697) und einen Screenshot (get_screenshot), bevor du umsetzt — und setz das Design danach um, nicht nach Gefühl.",
    links: "figma\\.com/(?:design|file|proto|board|make)/",
  },
  {
    id: "figma-desktop",
    label: "Figma (desktop app)",
    spec: { name: "figma-desktop", transport: "http", url: "http://127.0.0.1:3845/mcp" },
    hint: "Figma-Links im Ticket oder in Kommentaren: hol dir mit dem figma-desktop-Server den Design-Kontext der verlinkten Frames (die Figma-App muss mit der Datei offen sein).",
    links: "figma\\.com/(?:design|file|proto|board|make)/",
  },
  {
    id: "atlassian",
    label: "Atlassian (Jira, Confluence)",
    spec: { name: "atlassian", transport: "http", url: "https://mcp.atlassian.com/v1/mcp" },
    hint: "Verlinkte Confluence-Seiten und Jira-Tickets: lies sie mit dem atlassian-Server, bevor du anfängst.",
    links: "atlassian\\.net/wiki/|/confluence/",
  },
  {
    id: "linear",
    label: "Linear",
    spec: { name: "linear", transport: "http", url: "https://mcp.linear.app/mcp" },
    hint: "Linear-Issues im Ticket: lies sie mit dem linear-Server (Beschreibung, Kommentare, verknüpfte Issues).",
    links: "linear\\.app/",
  },
  {
    id: "sentry",
    label: "Sentry",
    spec: { name: "sentry", transport: "http", url: "https://mcp.sentry.dev/mcp" },
    hint: "Sentry-Links im Ticket: hol dir mit dem sentry-Server den Fehler, seinen Stacktrace und wie oft er auftritt.",
    links: "sentry\\.io/",
  },
];

/** A need's hint and link pattern when you name a server the presets know (by its name). */
export const presetFor = (name: string) => MCP_PRESETS.find((p) => p.spec.name === name || p.id === name) ?? null;
