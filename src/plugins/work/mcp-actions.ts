"use server";

import { errorMessage } from "@/lib/errors";
import type { McpNeed, McpOverview, McpSpec } from "./mcp-shared";

/** The MCP popover's server actions: each answers { ok, … } or { error } — nothing throws to the page. */

type Done = { ok: true; message?: string } | { ok: false; error: string };

export async function mcpOverviewAction(repoId: number | null, check: boolean): Promise<{ ok: true; overview: McpOverview } | { ok: false; error: string }> {
  try {
    const { mcpOverview } = await import("./mcp-tools");
    return { ok: true, overview: await mcpOverview(repoId, check) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

export async function mcpDoAction(host: string, op: "login" | "logout" | "remove" | "enable" | "disable", name: string, repoId: number | null): Promise<Done> {
  try {
    const { mcpDo } = await import("./mcp-tools");
    return { ok: true, message: await mcpDo(host, op, name, repoId) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** A server added to a program — and, for a project, kept as one it needs (`need`: its hint and link pattern). */
export async function mcpAddAction(host: string, spec: McpSpec, repoId: number | null, need?: { hint?: string; links?: string | null } | null): Promise<Done> {
  try {
    const { mcpAdd, setMcpNeed } = await import("./mcp-tools");
    await mcpAdd(host, spec, repoId);
    if (repoId != null && need) setMcpNeed(repoId, spec.name, need);
    return { ok: true, message: `${spec.name} added.` };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** A server a project needs for its tickets — set, changed, or (need null) no longer needed. */
export async function mcpNeedAction(repoId: number, name: string, need: Pick<McpNeed, "hint" | "links"> | null): Promise<Done> {
  try {
    const { setMcpNeed } = await import("./mcp-tools");
    setMcpNeed(repoId, name, need);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}
