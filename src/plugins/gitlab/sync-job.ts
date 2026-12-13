import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { getGitlabSettings } from "@/lib/gitlab/store";
import { onlyThroughPort } from "@/plugins/state";

/**
 * GitLab: as set on its settings — run here (direct); through its port, the port's flow does it — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("gitlab", [
  { name: "gitlab", order: 130, direct: true, settings: () => (onlyThroughPort("gitlab") ? { syncMinutes: 0, lastSyncAt: null } : getGitlabSettings()), run: async () => (await import("@/lib/gitlab/sync")).syncGitlab({ background: true }) },
]);
