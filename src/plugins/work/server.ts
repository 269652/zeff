import { apiPoint } from "@/lib/plugins/api-point";
import { scheduledTasks } from "@/lib/plugin-kit/scheduled-tasks";
import { workspaceWidgets } from "@/plugins/workspace/widget-point";
import { WORK_API } from "./api";
import { WORK_WIDGETS } from "./widgets";
import { workspaceSources } from "@/plugins/workspace/source-point";
import { RUNS_SOURCE } from "./workspace-source";

/** What Work registers for other plugins (loaded through plugins/contributions). */
apiPoint.contribute("work", WORK_API);
workspaceWidgets.contribute("work", WORK_WIDGETS);
// … and its runs as something the Workspace's databases can join (by ticket).
workspaceSources.contribute("work", [RUNS_SOURCE]);
import "./flow-actions"; // (work.session-list … for lambdas and flows)

// The plugin chats that go on by themselves (their autopilot, lib/work/chat-autopilot.ts): every minute, and soon after a session's change — its turn over.
scheduledTasks.contribute("work", [{ id: "chat autopilots", safeModeOff: true, after: ["work"], run: async () => void (await (await import("@/lib/work/chat-autopilot")).runAutopilots()) }]);
