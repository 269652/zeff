import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { stepMinutes } from "@/lib/sync/intervals";
import { lastSyncOf, startSync } from "@/lib/sync/registry";
import { whileChromeRuns } from "@/lib/sync/while-running";

/**
 * Google Calendar: as set on the Sync settings page — through its API, else while the automation Chrome runs — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("google-calendar", [
  { name: "gcalendar", order: 70, settings: () => ({ syncMinutes: stepMinutes("gcalendar"), lastSyncAt: lastSyncOf("gcalendar") }), run: async () => ((await import("@/lib/connectors/store")).driverOf("gcalendar") === "api" ? startSync("gcalendar") : whileChromeRuns("gcalendar")()) },
]);
