import { extensionPoint } from "./extension-point";

/**
 * The periodic syncs (Menu → Sync settings): what the clock looks at once a minute in every account and runs when it is due
 * (os/scheduler.ts). Each plugin brings its own from its server.ts (its sync-job.ts) — the scheduler knows none of them. A job runs
 * while its step is available (plugins/state.ts stepAvailable: its plugin there, no port took it over), `settings().syncMinutes` after
 * its last sync (0: only by hand), not in the quiet hours (19:00–08:00) unless `quietToo`, through the Sync menu's registry
 * (runStoppable: it shows there and can be stopped) — the lower `order` first, one after the other.
 */
export type SyncJob = {
  /** Its sync step's key ("jira"). */
  name: string;
  order: number;
  settings: () => { syncMinutes: number; lastSyncAt: string | null };
  run: () => Promise<{ ok: boolean; message: string }>;
  /** It goes on in the quiet hours too (public feeds, no load on anything). */
  quietToo?: boolean;
  /** Run here, not through the registry's step (which keeps how it went itself): the scheduler keeps how it went (sync health, problems). */
  direct?: boolean;
};

export const syncJobs = extensionPoint<SyncJob[]>("core.syncJobs");
