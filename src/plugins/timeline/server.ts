import { apiPoint } from "@/lib/plugins/api-point";
import { questionViews } from "@/plugins/workspace/data-views/view-point";
import { scheduledTasks } from "@/lib/plugin-kit/scheduled-tasks";
import { TIMELINE_API } from "./api";
import { TIMELINE_VIEW } from "./question-view";

/**
 * What the Timeline plugin registers for other plugins (loaded through plugins/contributions): its read methods of the plugin
 * API, and its view for structured questions ("Wann zuletzt mit Y gesprochen?").
 */
apiPoint.contribute("timeline", TIMELINE_API);
questionViews.contribute("timeline", [TIMELINE_VIEW]);
// Its index by the clock: what came in since the last minute (todos, rows, entries made in Zeff itself too), and the backfill a bit further — by rule, no AI.
scheduledTasks.contribute("timeline", [
  {
    id: "timeline",
    run: async () => {
      const r = await (await import("./indexer")).indexTimeline();
      if (!r.ok && r.error !== "already running") console.warn(`[timeline] ${r.error}`);
    },
  },
]);
