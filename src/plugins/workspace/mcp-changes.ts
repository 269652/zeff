/**
 * The assistant's tools for what it may read but only propose to change: the prompt pages (System → Prompts — how every AI step and
 * agent works, the agents board's rules among them) and a jobs board's agents (its team, the planning step, the stages after the
 * merge). A proposal waits under Review until a person applies it (change-proposals.ts). Server only.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { findPage, guarded, type Helpers } from "./mcp";

export function registerChangeTools(server: McpServer, h: Helpers): void {
  server.registerTool(
    "workspace_prompts",
    {
      title: "Zeff's prompts",
      description:
        "The prompts Zeff's AI steps and agents work by (System → Prompts) — each with its key, group and what uses it; “changed” when its page differs from the built-in text. With key: that prompt's text as the code uses it now, and its placeholders ({{row}} …, filled in by the code). The group “Agents board” holds how a jobs board's agents work (the implementer, a round from the chat, planning, the checkers, the test guide, the steps on the test system, the Jira draft). Change one with workspace_propose_change — never by writing its page.",
      inputSchema: z.object({ key: z.string().optional(), group: z.string().optional().describe("Only this group (\"Agents board\", \"Workspace\" …).") }),
      annotations: { readOnlyHint: true },
    },
    (a) =>
      guarded(h, async () => {
        const p = await import("@/lib/prompts");
        await p.ensureSystemPrompts();
        const list = await p.systemPrompts();
        if (a.key) {
          const e = p.PROMPTS.find((x) => x.key === a.key);
          const page = list.find((x) => x.key === a.key);
          if (!e || !page) return h.fail(`There is no prompt “${a.key}” (or its plugin is off) — workspace_prompts lists them.`);
          const text = p.promptText(e.key, await e.builtIn());
          return h.ok([`${e.key} — ${e.group} / ${e.title}${page.modified ? " (changed)" : ""}${page.pageId ? `, page ${page.pageId}` : ""}`, `Used by: ${e.uses}`, ...(e.vars?.length ? [`Placeholders: ${e.vars.map((v) => `{{${v}}}`).join(", ")}`] : []), "", text || "(empty)"].join("\n"));
        }
        const shown = list.filter((x) => !a.group || x.group.toLowerCase() === a.group.toLowerCase());
        if (!shown.length) return h.ok("No prompts there.");
        return h.ok(shown.map((x) => `${x.key} — ${x.group} / ${x.title}${x.modified ? " (changed)" : ""}: ${x.uses.slice(0, 110)}`).join("\n"));
      }),
  );

  server.registerTool(
    "workspace_board_agents",
    {
      title: "A jobs board's agents",
      description:
        "A jobs board's agent settings as kept: auto (takes Ready cards by itself), parallel, perDay, defaultInstruction, planning, autopilot, team (the implementer first, then each checker with its column name and instruction), workers (QA testers for the stages after the merge), after (those stages and their steps: reachable, agent, jira-draft, manual, handoff, feedback — each with its instruction; a step with if: “<step id> failed” or “<step id> passed” is for that situation only — it runs then, also when the stage stops at the failed step, never holds the stage up, and goes when that step runs again; a jira-draft with if “…failed” and no instruction drafts the failed step's findings, the card offers whom to ping), jira (a Jira status per column), jiraAuto, plan (the planning step's AI and model) and work (the work's on a board without a team). Each step may run on its own AI and model — provider (copilot | claude | codex) and model (one that AI has: gpt-6-luna, mai-code-2 for Copilot; opus for Claude) on plan, work, each team agent and worker, each agent step; a model chosen on a job's card goes first, one the AI doesn't have is passed over. Change them with workspace_propose_change. database: the board's id or title.",
      inputSchema: z.object({ database: z.union([z.number().int(), z.string()]) }),
      annotations: { readOnlyHint: true },
    },
    (a) =>
      guarded(h, async () => {
        const p = findPage(a.database);
        if (!p || p.kind !== "database") return h.fail(`No database "${a.database}".`);
        const { getDatabase } = await import("./store");
        const d = getDatabase(p.id)!;
        if (!d.schema.jobs) return h.fail(`“${p.title}” is no jobs board.`);
        return h.ok([`Jobs board “${p.title}” (${p.id}) — its agents:`, JSON.stringify(d.schema.agents ?? {}, null, 1), "", "How each of them works besides what is here: the prompts of the group “Agents board” (workspace_prompts)."].join("\n"));
      }),
  );

  server.registerTool(
    "workspace_propose_change",
    {
      title: "Propose a change to a prompt or a board's agents",
      description:
        "Proposes what you may not change yourself: a prompt's new text (prompt: {key, text} — the whole text, its placeholders kept; workspace_prompts reads it now) or a jobs board's agent settings (board: {database, agents} — only the settings given change; a list given, team or after, is the whole new list as workspace_board_agents shows it). It waits under Review until a person applies it — say so, in a sentence, with what it changes. why: one or two sentences a person decides by. problem: the problem it repairs (it is repaired when the change is applied).",
      inputSchema: z.object({
        prompt: z.object({ key: z.string(), text: z.string().min(1).max(40000) }).optional(),
        board: z.object({ database: z.union([z.number().int(), z.string()]), agents: z.record(z.string(), z.unknown()) }).optional(),
        why: z.string().min(5).max(1000),
        problem: z.number().int().optional(),
      }),
    },
    (a) =>
      guarded(h, async () => {
        if (!!a.prompt === !!a.board) return h.fail("Give either prompt or board.");
        const evidence = a.problem ? [`problem:${a.problem}`] : [];
        const c = await import("./change-proposals");
        let r: { id: number; created: boolean };
        if (a.prompt) r = await c.proposePromptChange(a.prompt.key, a.prompt.text, a.why, evidence);
        else {
          const p = findPage(a.board!.database);
          if (!p || p.kind !== "database") return h.fail(`No database "${a.board!.database}".`);
          r = await c.proposeBoardChange(p.id, a.board!.agents, a.why, evidence);
        }
        if (a.problem) (await import("@/lib/problems")).noteProposal(a.problem, r.id);
        return h.ok(`${r.created ? "Proposed" : "Already proposed"} (#${r.id}) — it waits under Review (/review) until a person applies it. Tell the person, in a sentence, what it changes and that it needs their OK.`);
      }),
  );
}
