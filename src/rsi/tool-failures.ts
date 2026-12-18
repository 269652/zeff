import fs from "node:fs";
import { partWentWell, recordProblem } from "@/lib/problems";
import { logPath } from "@/lib/work/log";

/**
 * A plugin's tool that keeps failing in an agent's run (a browser click that times out, a CMS call that is refused) is a problem Zeff
 * records — with the tool, what it was given and what it answered — so it is offered for repair like any other part (🩹, the Problems
 * page) instead of the agent working around it again and again. Only the tools of plugins' MCP servers ("mcp__ext-<plugin>-<server>__<tool>"):
 * Zeff's own and the CLI's are Zeff's code. A tool that went well all through a run is well again. Server only.
 */

/** Failures of one tool in one run that make it a problem. */
export const FAILS_TO_RECORD = 2;

export type ToolUse = {
  /** The tool's full name (mcp__ext-…__browser_click). */
  name: string;
  /** The plugin's MCP server as the worker knows it (ext-browser-mcp-browser) and the tool's own name (browser_click). */
  server: string;
  tool: string;
  calls: number;
  fails: number;
  /** The last failures: what it was given and what came back. */
  failures: { input: string; error: string }[];
};

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text?: unknown }).text ?? "") : "")).join("") : "";

/** The plugin tools a run's log (Claude's stream-json) called — how often, how often in vain, and the last failures. */
export function pluginToolUses(raw: string): ToolUse[] {
  const calls = new Map<string, { name: string; input: string }>();
  const uses = new Map<string, ToolUse>();
  for (const line of raw.split("\n")) {
    if (!line.includes("mcp__ext-")) continue;
    let e: { type?: string; message?: { content?: unknown } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const blocks = Array.isArray(e.message?.content) ? (e.message.content as Record<string, unknown>[]) : [];
    for (const b of blocks) {
      if (e.type === "assistant" && b.type === "tool_use" && typeof b.name === "string" && typeof b.id === "string") {
        const m = /^mcp__(ext-.+?)__(.+)$/.exec(b.name);
        if (!m) continue;
        calls.set(b.id, { name: b.name, input: cut(JSON.stringify(b.input ?? {}), 300) });
        const u = uses.get(b.name) ?? { name: b.name, server: m[1], tool: m[2], calls: 0, fails: 0, failures: [] };
        u.calls++;
        uses.set(b.name, u);
      }
    }
  }
  // (the answers come in lines of their own, after the calls — a second pass reads them with every call known)
  for (const line of raw.split("\n")) {
    if (!line.includes("tool_result") || !line.includes('"is_error":true')) continue;
    let e: { type?: string; message?: { content?: unknown } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type !== "user" || !Array.isArray(e.message?.content)) continue;
    for (const b of e.message.content as Record<string, unknown>[]) {
      if (b.type !== "tool_result" || b.is_error !== true) continue;
      const call = calls.get(String(b.tool_use_id ?? ""));
      const u = call && uses.get(call.name);
      if (!call || !u) continue;
      u.fails++;
      u.failures = [...u.failures, { input: call.input, error: cut(textOf(b.content).trim() || "(no message)", 500) }].slice(-5);
    }
  }
  return [...uses.values()];
}

/** The plugin a worker's server key belongs to (ext-<plugin>-<server>), by the plugins there are — null when none fits. */
function pluginOf(server: string, plugins: string[]): string | null {
  return plugins.filter((p) => server.startsWith(`ext-${p}-`)).sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * Looks at a finished run's plugin tools: one that failed FAILS_TO_RECORD times or more is recorded as a problem (kind "tool"; the same
 * tool failing in later runs counts up the same problem); one called more than once that never failed is well again. Never throws.
 */
export async function noteToolFailures(runId: number, raw?: string): Promise<number[]> {
  try {
    const text = raw ?? (fs.existsSync(/*turbopackIgnore: true*/ logPath(runId)) ? fs.readFileSync(/*turbopackIgnore: true*/ logPath(runId), "utf8") : "");
    if (!text.includes("mcp__ext-")) return [];
    const { scanPlugins } = await import("@/lib/ext/registry");
    const plugins = scanPlugins().plugins.map((p) => ({ id: p.id, version: p.manifest.version }));
    const ids: number[] = [];
    for (const u of pluginToolUses(text)) {
      const plugin = pluginOf(u.server, plugins.map((p) => p.id));
      const server = plugin ? u.server.slice(`ext-${plugin}-`.length) : u.server;
      const ref = `${plugin ?? "?"}:${server}/${u.tool}`;
      if (u.fails < FAILS_TO_RECORD) {
        if (!u.fails && u.calls > 1) partWentWell("tool", ref);
        continue;
      }
      const id = recordProblem({
        kind: "tool",
        ref,
        title: `The tool ${u.tool} (${plugin ?? u.server}) keeps failing for the agents`,
        href: `/work?run=${runId}`,
        // (the same words each time: the same tool failing in the next run counts up this problem — what it answered is in the log lines)
        error: `${u.tool} failed again and again when an agent called it.`,
        detail: {
          runId,
          input: u.failures.at(-1)?.input,
          logs: u.failures.map((f) => `${u.tool}(${f.input}) → ${f.error}`),
          // (each failed call: what it was given and what it answered — the test reproduces one of them)
          situation: { tool: u.name, plugin: plugin ?? null, server, run: runId, calls: u.calls, failures: u.failures.map((f) => ({ input: f.input, error: f.error })) as never },
          note: `${u.fails} of ${u.calls} calls failed in run ${runId}. Its last answer: ${u.failures.at(-1)?.error ?? "?"} — the full name the agents call it by: ${u.name}.`,
        },
        owner: { layer: "app", ...(plugin ? { plugin, version: plugins.find((p) => p.id === plugin)?.version } : {}), part: `tool ${server}/${u.tool}` },
      });
      if (id) ids.push(id);
    }
    return ids;
  } catch {
    return [];
  }
}
