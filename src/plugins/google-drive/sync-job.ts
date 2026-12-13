import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { stepMinutes } from "@/lib/sync/intervals";
import { lastSyncOf, startSync } from "@/lib/sync/registry";

/**
 * Google Drive (the extensions for Backups and Documents): through the sync menu's step — no Chrome needed — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("google-drive", [
  { name: "drivebackup", order: 80, settings: () => ({ syncMinutes: stepMinutes("drivebackup"), lastSyncAt: lastSyncOf("drivebackup") }), run: async () => startSync("drivebackup") },
  { name: "drivedocs", order: 90, settings: () => ({ syncMinutes: stepMinutes("drivedocs"), lastSyncAt: lastSyncOf("drivedocs") }), run: async () => startSync("drivedocs") },
]);
