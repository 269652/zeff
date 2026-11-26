import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getTodo } from "@/lib/todos/store";
import { parseTodoRef } from "@/lib/todos/shared";
import { run, ok, fail } from "./kit";

/** Registers create_reminder, list_reminders, cancel_reminder. */
export function registerReminderTools(server: McpServer): void {
  server.registerTool(
    "create_reminder",
    {
      title: "Remind the user at a time (optionally about a todo)",
      description:
        "Creates a reminder: at the time it is due the user gets a browser (and desktop) notification, and it shows in Zeff's 'Reminders' calendar. Use it for a follow-up like 'check on the test at 14:30'. Tie it to a todo (todo: 'T-12') so the notification opens that todo and the todo shows a bell.",
      inputSchema: z.object({
        when: z.string().min(1).describe("Local time: 'YYYY-MM-DDTHH:MM', or just 'HH:MM' for today (it must not be in the past). A bare date means 09:00."),
        text: z.string().optional().describe("What to be reminded of, e.g. 'Check on the test'. Optional when a todo is given (its text is used)."),
        todo: z.string().optional().describe("The todo it is about, e.g. 'T-12'."),
        agent: z.string().optional().describe("Who you are (e.g. 'W-12 · Copilot'), shown as the creator."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) =>
      run(async () => {
        let todoId: number | null = null;
        if (args.todo) {
          todoId = parseTodoRef(args.todo);
          if (todoId === null || !getTodo(todoId)) return fail(`"${args.todo}" isn't a todo — use its ref, e.g. 'T-12'.`);
        }
        const { createReminder } = await import("@/lib/reminders");
        const r = createReminder({ at: args.when, text: args.text, todoId, by: args.agent ?? "agent" });
        return ok(`Reminder ${r.ref} set for ${r.at.replace("T", " ")}${todoId != null ? ` on T-${todoId}` : ""}: ${r.text}`);
      }),
  );

  server.registerTool(
    "list_reminders",
    {
      title: "List open reminders",
      description: "The reminders not yet seen (soonest first), optionally of one todo.",
      inputSchema: z.object({ todo: z.string().optional().describe("Only this todo's, e.g. 'T-12'.") }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) =>
      run(async () => {
        const todoId = args.todo ? parseTodoRef(args.todo) : undefined;
        if (args.todo && todoId === null) return fail(`"${args.todo}" isn't a todo ref.`);
        const { listReminders } = await import("@/lib/reminders");
        const list = listReminders({ todoId: todoId ?? undefined });
        return ok(list.length ? list.map((r) => `${r.ref} · ${r.at.replace("T", " ")}${r.todoId != null ? ` · T-${r.todoId}` : ""} · ${r.text}`).join("\n") : "No open reminders.");
      }),
  );

  server.registerTool(
    "cancel_reminder",
    {
      title: "Cancel a reminder",
      description: "Removes a reminder made by mistake or no longer needed (R-<id>).",
      inputSchema: z.object({ reminder: z.string().min(1).describe("The reminder, e.g. 'R-5'.") }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (args) =>
      run(async () => {
        const id = Number(/^R?-?(\d+)$/i.exec(args.reminder.trim())?.[1]);
        if (!id) return fail(`"${args.reminder}" isn't a reminder ref (R-5).`);
        const { deleteReminder } = await import("@/lib/reminders");
        deleteReminder(id);
        return ok(`R-${id} removed.`);
      }),
  );
}
