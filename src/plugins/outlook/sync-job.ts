import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { stepMinutes } from "@/lib/sync/intervals";
import { lastSyncOf, startSync } from "@/lib/sync/registry";
import { whileChromeRuns } from "@/lib/sync/while-running";

/**
 * Outlook's calendar: as set on the Sync settings page — through Chrome only while the automation Chrome runs — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("outlook", [
  { name: "calendar", order: 20, settings: () => ({ syncMinutes: stepMinutes("calendar"), lastSyncAt: lastSyncOf("calendar") }), run: async () => ((await import("@/lib/connectors/store")).driverOf("outlook-calendar") !== "cdp" ? startSync("calendar") : whileChromeRuns("calendar")()) },
]);
