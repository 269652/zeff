/**
 * The assistant's tools for problems (lib/problems): what went wrong in Zeff, read whole — the part, the error, its stack and log, what
 * was repaired before — and a problem handed to the developer when only Zeff's own code can repair it. Server only.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { guarded, type Helpers } from "./mcp";

export function registerProblemTools(server: McpServer, h: Helpers): void {
  server.registerTool(
    "workspace_kit_gap",
    {
      title: "Report a missing kit capability",
      description: "When the kit cannot express a requested app or connector, report the smallest missing generic capability instead of changing Zeff itself. Use a minimal made-up reproduction, never personal data or credentials.",
      inputSchema: z.object({
        tried: z.string().trim().min(1).max(1500),
        missing: z.string().trim().min(1).max(180),
        suggestion: z.string().trim().min(1).max(1000),
      }),
    },
    (a) =>
      guarded(h, async () => {
        const { getProblem, markForDeveloper, recordProblem, redact } = await import("@/lib/problems");
        const missing = redact(a.missing);
        const id = recordProblem({
          kind: "other", ref: "kit-gap", title: `Kit gap: ${missing}`, error: missing,
          owner: { layer: "os", part: "kit" },
        });
        if (!id) return h.fail("Could not record this kit gap.");
        if (getProblem(id)?.status === "dismissed") return h.ok(`Kit gap ${id} remains dismissed.`);
        markForDeveloper(id, { analysis: redact(a.tried), suggestion: redact(a.suggestion) });
        return h.ok(`Kit gap ${id} recorded for the developer.`);
      }),
  );

  server.registerTool(
    "workspace_problems",
    {
      title: "Problems in Zeff",
      description:
        "What went wrong in Zeff and still needs someone: failed flows, functions (lambdas), views, widgets, syncs, pages and server calls — each with its number, kind, the part (ref), how often and when. With id: that one whole (error, stack, log, the step, what was repaired before, what the AI found for the developer). all: true lists the ones that are over too.",
      inputSchema: z.object({ id: z.number().int().optional(), all: z.boolean().optional() }),
      annotations: { readOnlyHint: true },
    },
    (a) =>
      guarded(h, async () => {
        const { developerReport, getProblem, listProblems } = await import("@/lib/problems");
        if (a.id) {
          const p = getProblem(a.id);
          if (!p) return h.fail(`There is no problem ${a.id}.`);
          return h.ok([`Status: ${p.status}${p.returned ? " (came back after a repair)" : ""}`, ...(p.fix?.reply ? [`Last repair said: ${p.fix.reply}`] : []), "", developerReport(p)].join("\n"));
        }
        const list = listProblems({ all: a.all === true, limit: 60 });
        if (!list.length) return h.ok(a.all ? "No problems kept." : "No open problems.");
        return h.ok(list.map((p) => `#${p.id} [${p.status}] ${p.kind}${p.ref ? ` ${p.ref}` : ""} — ${p.title} — ${p.count}×, last ${p.lastAt.slice(0, 16).replace("T", " ")}: ${p.error.slice(0, 160)}`).join("\n"));
      }),
  );

  server.registerTool(
    "workspace_problem_for_developer",
    {
      title: "A problem only Zeff's own code can repair",
      description:
        "Hands a problem to Zeff's developer: what you found (analysis), where in Zeff's code (file, function — as far as you can tell from the stack), and the change you suggest. Use it instead of a mod or a workaround when the cause is in Zeff's own TypeScript, not in what was built in it. The Problems page shows it under “For the developer”, with a report to copy.",
      inputSchema: z.object({ problem: z.number().int(), analysis: z.string().min(10), where: z.string().optional(), suggestion: z.string().optional() }),
    },
    (a) =>
      guarded(h, async () => {
        const { markForDeveloper } = await import("@/lib/problems");
        markForDeveloper(a.problem, { analysis: a.analysis, ...(a.where ? { where: a.where } : {}), ...(a.suggestion ? { suggestion: a.suggestion } : {}) });
        // (not an end: with several problems to look at — Fix all — the others come next; the reply names it with the rest)
        return h.ok(`Problem ${a.problem} is with the developer now. Go on with any other problem you were given; in your reply, say in a sentence that this one waits for the developer.`);
      }),
  );
}
