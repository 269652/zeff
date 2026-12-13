import "./sync-job"; // (its sync job: lib/plugin-kit/sync-jobs.ts)
import { apiPoint } from "@/lib/plugins/api-point";
import { reviewSources } from "@/lib/review/point";
import { workspaceSources } from "@/plugins/workspace/source-point";
import { workspaceWidgets } from "@/plugins/workspace/widget-point";
import { TODOS_API } from "./api";
import { TODOS_REVIEW } from "./review";
import { TODOS_SOURCE } from "./workspace-source";
import { TODOS_WIDGETS } from "./widgets";
import "./flow-actions"; // (todos.open, todos.sources … for lambdas and flows)
import { refCardProviders } from "@/lib/refs/point";
import { TODO_REF_CARD } from "./ref-card";
import { notificationItems } from "@/lib/plugin-kit/notification-items";

/** What Todos registers for other plugins (loaded through plugins/contributions). */
apiPoint.contribute("todos", TODOS_API);
/** … and its todos as something the Workspace's databases can join (by ticket). */
workspaceSources.contribute("todos", [TODOS_SOURCE]);
/** … and what it has you confirm (done or not, the actions proposed), for the review queue. */
reviewSources.contribute("todos", TODOS_REVIEW);
/** … and what you got done, as a widget (the weekly review). */
workspaceWidgets.contribute("todos", TODOS_WIDGETS);
// … and "T-37" named in a text: that todo's hover card.
refCardProviders.contribute("todos", [TODO_REF_CARD]);
// … and your todos due today or overdue as a desktop notification (one per todo and day).
notificationItems.contribute("todos", async () => {
  const { listTodos } = await import("@/lib/todos/store");
  const { isoDay } = await import("@/lib/text");
  const { t } = await import("@/lib/i18n/server");
  const now = new Date();
  const today = isoDay(now);
  return listTodos({ status: "open" }).flatMap((todo) =>
    todo.owner !== "me" || !todo.due || todo.due > today
      ? []
      : [
          {
            id: `due:${todo.id}:${today}`,
            title: todo.due < today ? t("{ref} is overdue", { ref: todo.ref }) : t("{ref} is due today", { ref: todo.ref }),
            body: todo.text.slice(0, 200),
            href: `/t/${todo.id}`,
            at: now.toISOString(),
          },
        ],
  );
});
