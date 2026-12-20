import type { McpServer } from "@modelcontextprotocol/server";
import { allows, sourceLabel, refusal, TOOL_SOURCES, withClearance, type Clearance } from "@/lib/boundaries";
import { toolsAllowed } from "@/plugins/workspace/agent-tools";
import { getRoutine, routineOfWorkRun } from "@/plugins/workspace/routines";
import { callerRunId } from "./caller";
import { getRun } from "@/lib/work/store";
import { getTodo } from "@/lib/todos/store";
import { isChatTodo } from "@/lib/chat";
import { noted } from "@/lib/usage";

/** Whether a Zeff run is a chat's (its todo is a chat's). */
function chatRun(runId: number): boolean {
  try {
    const r = getRun(runId);
    return !!r && isChatTodo(getTodo(r.todoId));
  } catch {
    return false;
  }
}

/**
 * Wraps the server's tools: the worker of an agent routine may use a tool only when its permissions allow the tool's group
 * (see plugins/workspace/agent-tools.ts); a plugin's chat that has only its own tools (manifest `only`) only those, and the functions of its
 * own plugin only (lib/work/ext-chat.ts toolRefusal). Everyone else — you, other agents, a session of your own — is let through.
 *
 * And the data boundaries (lib/boundaries): every request runs with a clearance — personal for a caller with no Zeff run
 * (you, a session of your own), personal for an agent routine's worker whose permissions allow personal data, open for any
 * other worker. A tool that reads one source only (Gmail, the time entries …) is refused when that source's label is beyond
 * it; secret is beyond every clearance. The tools that read several (search_context, the Workspace's) filter by it.
 */
/** The tools that make a page somewhere (their input's `parent`). */
const PLACED = new Set(["workspace_create_database", "workspace_create_page", "workspace_save_flow"]);

export function guardTools(server: McpServer): void {
  const register = server.registerTool.bind(server) as (name: string, def: unknown, handler: (...a: unknown[]) => unknown) => unknown;
  (server as unknown as { registerTool: typeof register }).registerTool = (name, def, handler) =>
    register(name, def, async (...args: unknown[]) => {
      const run = callerRunId();
      // (what a plugin's chat makes without naming a place goes to the chat's home — its app's page, not the top of the Workspace)
      if (run && PLACED.has(name) && args[0] && typeof args[0] === "object" && (args[0] as { parent?: unknown }).parent == null) {
        const home = (await import("@/plugins/workspace/chat-conversation")).homeOf(run);
        if (home) args = [{ ...(args[0] as object), parent: home }, ...args.slice(1)];
      }
      // (a plugin's chat that keeps what the tools show — conversation.shown: each call counted, what it showed kept when it is through)
      const shown = run ? (await import("@/plugins/workspace/chat-conversation")).shownBegin(run, name) : null;
      if (shown === null) return guarded(run, name, handler, args);
      let result: unknown;
      try {
        return (result = await guarded(run, name, handler, args));
      } finally {
        const { embedsOf } = await import("@/plugins/workspace/chat-embed");
        (await import("@/plugins/workspace/chat-conversation")).shownEnd(run!, name, shown, embedsOf(result));
      }
    });
}

/** One call through the guard: the routine's permissions, a chat's own tools, the data boundaries — then the tool, noted. */
async function guarded(run: number | null | undefined, name: string, handler: (...a: unknown[]) => unknown, args: unknown[]): Promise<unknown> {
  const pageId = run ? routineOfWorkRun(run) : null;
  const routine = pageId ? getRoutine(pageId) : null;
  if (routine && routine.kind === "agent" && !toolsAllowed(routine.permissions, name)) {
    return { content: [{ type: "text", text: `This agent may not use ${name}: its permissions (the Permissions tab of its page) don't allow it.` }], isError: true };
  }
  // (a plugin's chat that has only its own tools — an agent reading the web: nothing else, and only its own plugin's functions)
  const refused = run ? (await import("@/lib/work/ext-chat")).toolRefusal(run, name, args[0]) : null;
  if (refused) return { content: [{ type: "text", text: refused }], isError: true };
  // (A chat — /chat, src/lib/chat.ts — is you talking to Zeff: your clearance, like a session of your own.)
  const clearance: Clearance = !run || (routine?.kind === "agent" && routine.permissions.personal === true) || chatRun(run) ? "personal" : "open";
  const source = TOOL_SOURCES[name];
  const label = source ? sourceLabel(source) : "open";
  if (!allows(clearance, label)) return { content: [{ type: "text", text: refusal(label, `What ${name} reads`) }], isError: true };
  // That the tool was called is noted (lib/usage: its name, how long, whether it failed — never what it was given or answered).
  return noted({ kind: "tool", name, via: run ? "agent" : "session" }, () => withClearance(clearance, () => handler(...args)), (r) => (r as { isError?: boolean } | null)?.isError === true);
}
