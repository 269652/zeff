import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { stepMinutes } from "@/lib/sync/intervals";
import { lastSyncOf, startSync } from "@/lib/sync/registry";

/**
 * Local folders (Documents): what's new or changed in them read in — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("documents", [{ name: "localdocs", order: 100, settings: () => ({ syncMinutes: stepMinutes("localdocs"), lastSyncAt: lastSyncOf("localdocs") }), run: async () => startSync("localdocs") }]);
