import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { stepMinutes } from "@/lib/sync/intervals";
import { lastSyncOf } from "@/lib/sync/registry";
import { whileChromeRuns } from "@/lib/sync/while-running";

/**
 * WhatsApp (read only): as set on the Sync settings page — while the automation Chrome runs — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("whatsapp", [{ name: "whatsapp", order: 30, settings: () => ({ syncMinutes: stepMinutes("whatsapp"), lastSyncAt: lastSyncOf("whatsapp") }), run: whileChromeRuns("whatsapp") }]);
