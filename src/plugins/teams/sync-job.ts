import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { getTeamsSettings } from "@/lib/teams/store";
import { onlyThroughPort } from "@/plugins/state";

/**
 * Teams: as set on its settings — run here (direct), not through the registry's step; through its port, the port's sync flow runs it — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("teams", [
  { name: "teams", order: 110, direct: true, settings: () => (onlyThroughPort("teams") ? { syncMinutes: 0, lastSyncAt: null } : getTeamsSettings()), run: async () => (await import("@/lib/teams/sync")).syncTeams({ background: true }) },
]);
