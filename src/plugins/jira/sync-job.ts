import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { stepMinutes } from "@/lib/sync/intervals";
import { jiraLastSyncAt, startSync } from "@/lib/sync/registry";
import { onlyThroughPort } from "@/plugins/state";

/**
 * Jira: every 15 minutes, through the sync menu's step (so the menu shows it and keeps how it went) — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("jira", [
  { name: "jira", order: 10, settings: () => (onlyThroughPort("jira") ? { syncMinutes: 0, lastSyncAt: null } : { syncMinutes: stepMinutes("jira"), lastSyncAt: jiraLastSyncAt() }), run: async () => startSync("jira") },
]);
