import { getDb, getSqlite, schema } from "@/kernel/storage/db";

/**
 * The two statements a preference needs, prepared once per open database (a connection closed and opened again — an account restored —
 * prepares them anew). Preferences are read on nearly every request, many times: one query built each time cost more than the read.
 */
type Prepared = { get: ReturnType<ReturnType<typeof getSqlite>["prepare"]>; set: ReturnType<ReturnType<typeof getSqlite>["prepare"]> };
const prepared = new WeakMap<object, Prepared>();
function statements(): Prepared {
  const d = getSqlite();
  let p = prepared.get(d);
  if (!p) {
    p = {
      get: d.prepare("select value from prefs where key = ?"),
      set: d.prepare("insert into prefs (key, value) values (?, ?) on conflict (key) do update set value = excluded.value"),
    };
    prepared.set(d, p);
  }
  return p;
}

/** A preference (JSON) — the fallback when it isn't set or can't be read. */
export function getPref<T>(key: string, fallback: T): T {
  const r = statements().get.get(key) as { value: string } | undefined;
  if (!r) return fallback;
  try {
    return JSON.parse(r.value) as T;
  } catch {
    return fallback;
  }
}

export function setPref(key: string, value: unknown): void {
  statements().set.run(key, JSON.stringify(value));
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
