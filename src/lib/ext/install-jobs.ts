import { errorMessage } from "@/lib/errors";
import type { InstallReport } from "./sources";

/**
 * A plugin installed or updated in the background: a click starts it and is answered at once, the pages ask how it goes
 * (installJobsAction). Several run side by side — their downloads at once, what they write one after another (sources.ts inTurn) — and
 * a page left and come back to still finds one running. (A Server Action that waits for the update held every other one of the page
 * back: the client sends them one at a time.)
 */
export type InstallJob = {
  /** The plugin's id ("mod:<id>": a patch to Zeff itself). */
  pluginId: string;
  sourceId: string;
  startedAt: number;
  endedAt?: number;
  report?: InstallReport;
  /** A patch's: what it became. */
  mod?: { id: string; from: string | null; to: string; problems: string[] };
  error?: string;
  /** Its app is new or changed: the pages' menus follow (said once). */
  appChanged?: boolean;
  /** Its end told to the pages once (their caches renewed then). */
  told?: boolean;
};

/** How long an ended one is still told (the page that started it hears how it went). */
const KEEP_MS = 10 * 60_000;
const jobs = (): Map<string, InstallJob> => ((globalThis as { __zeffInstallJobs?: Map<string, InstallJob> }).__zeffInstallJobs ??= new Map());

/** The install or update of a plugin started, or the one already running for it. */
export function startInstall(sourceId: string, pluginId: string): InstallJob {
  const running = jobs().get(pluginId);
  if (running && !running.endedAt) return running;
  const job: InstallJob = { pluginId, sourceId, startedAt: Date.now() };
  jobs().set(pluginId, job);
  void (async () => {
    try {
      if (pluginId.startsWith("mod:")) {
        job.mod = await (await import("./sources")).installModFromSource(sourceId, pluginId.slice(4));
        await (await import("./packages-sync")).checkForUpdates().catch(() => {});
        return;
      }
      const r = await (await import("./sources")).installFromSource(sourceId, pluginId);
      job.report = r;
      job.appChanged = !!r.app;
      const sync = await import("./packages-sync");
      // (packages.json says what this Zeff has: the plugin and where it came from)
      if (!r.conflicts.length) sync.rememberInPackages(r.id);
      // (its note goes at once — storedUpdates leaves out an update made; the check of every source follows behind)
      sync.checkForUpdatesSoon();
    } catch (e) {
      job.error = errorMessage(e);
    } finally {
      job.endedAt = Date.now();
    }
  })();
  return job;
}

/** The running ones, and those ended in the last minutes. */
export function installJobs(): InstallJob[] {
  const now = Date.now();
  for (const [id, j] of jobs()) if (j.endedAt && now - j.endedAt > KEEP_MS) jobs().delete(id);
  return [...jobs().values()];
}
