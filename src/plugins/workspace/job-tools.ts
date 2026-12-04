import { getPage } from "./store";
import type { ToolLight } from "@/plugins/work/mcp-tools";

/**
 * The preconditions of a job's work, as lights: the MCP servers its worker needs (the project's, the links on its ticket — Figma …) with
 * the program it runs in, and Zeff's own Jira connection (the ticket read, the report written). Red ones can be fixed by a code session
 * (fix-session.ts kind "tools"). Server only.
 */

const runOf = (v: unknown): number | null => Number(/^W-(\d+)$/.exec(String(v ?? ""))?.[1]) || null;

/** The lights for a job — null: it has no run yet (no program, no project to look at). */
export async function jobToolLights(rowId: number, check = false): Promise<{ provider: string; repo: string; ticket: string | null; lights: ToolLight[] } | null> {
  const { JOB, linkedTicket } = await import("./jobs");
  const row = getPage(rowId);
  if (!row) return null;
  const id = runOf(row.props[JOB.implRun]) ?? runOf(row.props[JOB.run]);
  const run = id ? (await import("@/lib/work/store")).getRun(id) : undefined;
  if (!run?.repo) return null;
  const ticket = (await linkedTicket(rowId)).key || null;
  const lights = await (await import("@/plugins/work/mcp-tools")).toolLights({ repo: run.repo, ticket, provider: run.provider, check });
  if (ticket) {
    // (Zeff's Jira connection: the ticket and its comments come through it, the report goes through it)
    const { sourceHealth } = await import("@/lib/sync/source-health");
    // (its sync step: the built-in's "jira", or the plugin's flow)
    const all = await sourceHealth({ stale: true });
    const jira = all.find((h) => h.key === "jira") ?? all.find((h) => h.key === "flow:jira.sync");
    if (jira)
      lights.push({
        name: "Jira",
        light: jira.state === "ok" ? "green" : jira.state === "stale" || jira.state === "silent" ? "yellow" : "red",
        note: jira.state === "ok" ? "Zeff's Jira sync works" : `Zeff's Jira sync: ${jira.state}${jira.since ? ` since ${jira.since.slice(0, 16).replace("T", " ")}` : ""}`,
      });
  }
  return { provider: run.provider, repo: run.repo, ticket, lights };
}
