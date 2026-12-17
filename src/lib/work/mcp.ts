import { extWorkerMcpServers } from "@/lib/ext/work";
import { accountToken } from "@/lib/account-tokens";
import { todoEnv } from "./todo-env";

/** What a plugin's MCP server is told of its run besides: where the test system and the signed-in QA browser are — addresses only, never a login. */
const RUN_ADDRESSES = ["ZEFF_BROWSER_CDP", "ZEFF_CMS_URL", "ZEFF_BACKEND_URL", "ZEFF_TEST_URL"];

/**
 * The MCP servers a Claude worker gets for its run (--mcp-config). Zeff's own is the one of the
 * account the run belongs to (/api/mcp/<account>, with that account's token — and only that one: a
 * private worker can't reach work's endpoint). A server given on the
 * command line wins over the project's and the user's of the same name. External plugins' servers
 * ("ext-<plugin>-<name>", see src/lib/ext) come along; Zeff's own can't be replaced by them.
 */
export function workerMcpServers(account: string, extra: Record<string, unknown> = {}, runId?: number, run: { todoId?: number | null } = {}): { mcpServers: Record<string, unknown> } {
  const base = (process.env.ZEFF_URL || `http://127.0.0.1:${process.env.PORT || 9333}`).replace(/\/$/, "");
  // (The run's id rides along: start_todo in a session without a ticket then moves that very session under the todo's ticket.)
  const headers = { Authorization: `Bearer ${accountToken("mcp", account)}`, ...(runId ? { "X-Zeff-Run": String(runId) } : {}) };
  // (a plugin's program server gets its run's addresses in its own environment — whether the agent's program passes its own on is its affair)
  const ext = extWorkerMcpServers();
  const known = run.todoId ? todoEnv(account, run.todoId) : {};
  const add = Object.fromEntries(RUN_ADDRESSES.flatMap((k) => (known[k] ? [[k, known[k]]] : [])));
  if (Object.keys(add).length)
    for (const [name, s] of Object.entries(ext)) {
      const server = s as { type?: string; env?: Record<string, string> };
      if (server.type === "stdio") ext[name] = { ...server, env: { ...(server.env ?? {}), ...add } };
    }
  return {
    mcpServers: {
      ...ext,
      zeff: { type: "http", url: `${base}/api/mcp/${encodeURIComponent(account)}`, headers },
      ...extra,
    },
  };
}
