import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { stepMinutes } from "@/lib/sync/intervals";
import { lastSyncOf, startSync } from "@/lib/sync/registry";

/** Signal's step — only while Signal Desktop runs (nothing is started for it). */
const whileSignalRuns = async () => {
  const { signalRunning, signalUp } = await import("./endpoint");
  return (await signalUp()) || (await signalRunning()) ? startSync("signal") : { ok: true, message: "Signal Desktop isn't running — later" };
};

/**
 * Signal: while Signal Desktop runs — without its debug port the sync fails, so the menu tells you — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("signal", [{ name: "signal", order: 40, settings: () => ({ syncMinutes: stepMinutes("signal"), lastSyncAt: lastSyncOf("signal") }), run: whileSignalRuns }]);
