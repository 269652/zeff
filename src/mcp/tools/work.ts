import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { run, fail, ok } from "./kit";

const runIdOf = (s: string | number): number => Number(String(s).replace(/^W-/i, "")) || 0;

/** Registers worker_runs, worker_activity, worker_message: an assistant outside Zeff watches the workers and steers one. */
export function registerWorkerTools(server: McpServer): void {
  server.registerTool(
    "worker_runs",
    {
      title: "Which agent workers are at work",
      description: "The agent worker sessions of Zeff that run or wait in the queue: W-number, ticket, todo, AI, folder, since when. Then look with worker_activity and steer with worker_message.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () =>
      run(async () => {
        const { runsByStatus } = await import("@/lib/work/store");
        const { getTodo } = await import("@/lib/todos/store");
        const list = runsByStatus(["running", "queued"]);
        if (!list.length) return ok("No worker is running or queued.");
        return ok(
          list
            .map((r) => `W-${r.id} · ${r.status} · ${r.ticket} · ${r.provider}${r.model ? ` ${r.model}` : ""} · ${getTodo(r.todoId)?.text.slice(0, 120) ?? ""}\n  folder: ${r.cwd ?? r.repo ?? "-"} · since ${(r.startedAt ?? r.queuedAt ?? "").slice(0, 16)}`)
            .join("\n"),
        );
      }),
  );

  server.registerTool(
    "worker_activity",
    {
      title: "What a worker is doing",
      description: "A worker session's last steps (commands with their code, files read and edited, thoughts, what it said). withPrompt: also the order it was given.",
      inputSchema: z.object({
        run: z.string().describe("W-249 or 249."),
        steps: z.number().int().min(1).max(100).optional(),
        withPrompt: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) =>
      run(async () => {
        const { getRun } = await import("@/lib/work/store");
        const r = getRun(runIdOf(args.run));
        if (!r) return fail(`${args.run} not found.`);
        const { recentActivity } = await import("@/plugins/workspace/jobs");
        const { stepLines } = await import("@/plugins/workspace/worker-activity");
        const steps = stepLines(await recentActivity(r.id, args.steps ?? 30));
        return ok([`W-${r.id} · ${r.status} · ${r.ticket} · folder ${r.cwd ?? "-"}`, steps || "(no steps yet)", args.withPrompt ? `\n--- Its order ---\n${r.prompt}` : ""].filter(Boolean).join("\n"));
      }),
  );

  server.registerTool(
    "worker_message",
    {
      title: "Steer a running worker",
      description:
        "A message into a RUNNING worker session, as from the user: a hint, the command that works, the file to change, 'stop trying that'. Be precise and short. " +
        "It takes it in at its next step; now: true stops what it does for it (a Copilot session — it keeps all it knows).",
      inputSchema: z.object({
        run: z.string().describe("W-249 or 249."),
        message: z.string().min(1),
        now: z.boolean().optional(),
      }),
    },
    async (args) =>
      run(async () => {
        const { messageRunningSession } = await import("@/lib/work/runner");
        await messageRunningSession(runIdOf(args.run), args.message, { now: args.now });
        return ok(`Sent to W-${runIdOf(args.run)}.`);
      }),
  );
}
