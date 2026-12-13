import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { stepMinutes } from "@/lib/sync/intervals";
import { lastSyncOf } from "@/lib/sync/registry";
import { whileChromeRuns } from "@/lib/sync/while-running";
import { onlyThroughPort } from "@/plugins/state";

/**
 * Google Keep: as set on the Sync settings page — while the automation Chrome runs; through its port, the port's flow does it — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("keep", [
  { name: "keep", order: 50, settings: () => (onlyThroughPort("keep") ? { syncMinutes: 0, lastSyncAt: null } : { syncMinutes: stepMinutes("keep"), lastSyncAt: lastSyncOf("keep") }), run: whileChromeRuns("keep") },
]);
