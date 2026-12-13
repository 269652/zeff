import { eq } from "drizzle-orm";
import { getDb, schema } from "@/kernel/storage/db";

/** A preference (JSON) — the fallback when it isn't set or can't be read. */
export function getPref<T>(key: string, fallback: T): T {
  const prefs = schema.prefs;
  const r = getDb().select({ value: prefs.value }).from(prefs).where(eq(prefs.key, key)).get();
  if (!r) return fallback;
  try {
    return JSON.parse(r.value) as T;
  } catch {
    return fallback;
  }
}

export function setPref(key: string, value: unknown): void {
  const prefs = schema.prefs;
  const json = JSON.stringify(value);
  getDb().insert(prefs).values({ key, value: json }).onConflictDoUpdate({ target: prefs.key, set: { value: json } }).run();
}

/** Preferences that are configuration (not state): the menu, the layout, what the AI reads, the plugins' settings. */
export const isConfigPref = (key: string): boolean => /^(menu|layout|auswerten|plugin:.+)$/.test(key);

/** The preferences that are configuration, as stored (their values JSON) — what an account copy or a setup template takes over. */
export const configPrefRows = () =>
  getDb()
    .select()
    .from(schema.prefs)
    .all()
    .filter((p) => isConfigPref(p.key));
