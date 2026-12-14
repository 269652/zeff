import type Database from "better-sqlite3";
import { getSqlite } from "@/kernel/storage/db";
import { configuredEngine } from "@/kernel/storage/engine/config";

/**
 * A value worked out from the database, kept until the database changes: any write — by this process (its connection's count of
 * changes) or by another one (a script, the sync host: SQLite's data_version) — and the next ask works it out again. For what is
 * read many times in a request and between writes (the page tree, the catalog of series …): asking whether anything changed costs
 * microseconds, working it out again milliseconds. Per account (each its own connection).
 *
 * What it returns is shared by every caller until the next write: never change it — copy it first. In PostgreSQL there is no such
 * stamp: nothing is kept there, `fn` runs every time.
 */
type Kept = { stamp: string; value: unknown };
type PerConnection = { stamp: () => string; values: Map<string, Kept> };
const kept = new WeakMap<Database.Database, PerConnection>();

function forConnection(sqlite: Database.Database): PerConnection {
  let c = kept.get(sqlite);
  if (!c) {
    const own = sqlite.prepare("select total_changes()").pluck();
    const others = sqlite.prepare("pragma data_version").pluck();
    c = { stamp: () => `${own.get()}:${others.get()}`, values: new Map() };
    kept.set(sqlite, c);
  }
  return c;
}

export function dbMemo<T>(key: string, fn: () => T): T {
  if (configuredEngine() !== "sqlite") return fn();
  const c = forConnection(getSqlite());
  const stamp = c.stamp();
  const hit = c.values.get(key);
  if (hit && hit.stamp === stamp) return hit.value as T;
  const value = fn();
  // (stamped as it was before: a write made while working it out — by fn itself — is a change the next ask sees)
  c.values.set(key, { stamp, value });
  return value;
}
