import { eq, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/db";

const { syncState } = schema;

/** The steps without settings of their own: how often they run by itself unless set otherwise (minutes). */
export const DEFAULT_MINUTES = { jira: 15, calendar: 15, chrono: 240, punch: 1440, whatsapp: 15, signal: 15, keep: 60, gcalendar: 60, drivebackup: 60, drivedocs: 15, localdocs: 15, news: 60 } as const;
export type OwnIntervalKey = keyof typeof DEFAULT_MINUTES;

/** How often a step runs by itself (minutes, 0: only by hand) — as set on the Sync settings page, else its default. */
export function stepMinutes(key: OwnIntervalKey): number {
  const r = getDb().select({ m: syncState.everyMinutes }).from(syncState).where(eq(syncState.key, key)).get();
  return r?.m ?? DEFAULT_MINUTES[key];
}

export const setStepMinutes = (key: OwnIntervalKey, minutes: number): void => setSyncInterval(key, minutes);

/** How often a sync runs by itself, by its key (minutes, 0: only by hand; at most a week). */
export function setSyncInterval(key: string, minutes: number): void {
  const everyMinutes = Math.max(0, Math.min(10080, Math.round(minutes)));
  getDb().insert(syncState).values({ key, everyMinutes }).onConflictDoUpdate({ target: syncState.key, set: { everyMinutes } }).run();
}

/** Every sync whose interval is set, with it — what an account copy or a setup template takes over. */
export const syncIntervals = (): { key: string; everyMinutes: number }[] =>
  getDb()
    .select({ key: syncState.key, everyMinutes: syncState.everyMinutes })
    .from(syncState)
    .where(isNotNull(syncState.everyMinutes))
    .all()
    .map((r) => ({ key: r.key, everyMinutes: r.everyMinutes ?? 0 }));

