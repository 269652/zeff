import Database from "better-sqlite3";
import { dataId, pgTarget, readMarker } from "@/kernel/storage/engine/config";
import { ensureCompat, hasSchema, PgDatabase, withSetupLock } from "@/kernel/storage/engine/database";
import { quoted } from "@/kernel/storage/engine/dialect";
import { setAside, sqliteToPostgres } from "@/kernel/storage/engine/transfer";

/** An account's connection to PostgreSQL, nothing made or looked at yet. */
export const connectPostgres = (account: string, dataDir: string): PgDatabase => new PgDatabase(pgTarget(account, dataDir));

const markOf = (dataDir: string): string => `zeff ${dataId(dataDir)}`;

/** The account's schema marked as this data folder's. */
export function own(db: PgDatabase, dataDir: string): void {
  db.simple(`COMMENT ON SCHEMA ${quoted(db.schema)} IS '${markOf(dataDir)}'`);
}

/**
 * Whether the schema is this data folder's. Another's is never opened: a second Zeff (a test server, a copy) set to the same database
 * would otherwise write into the first one's data.
 */
function owned(db: PgDatabase, dataDir: string): true {
  if (checkOwner(db, dataDir)) return true;
  own(db, dataDir);
  return true;
}

/** Whether the schema carries this data folder's mark (false: none yet, or it isn't there). Another's: an error. */
export function checkOwner(db: PgDatabase, dataDir: string): boolean {
  const mark = db.texts(db.simple(`SELECT obj_description(to_regnamespace('${quoted(db.schema)}'), 'pg_namespace')`).rows[0])[0];
  const id = readMarker(dataDir)?.id; // (not dataId: asking makes none)
  if (mark && id && mark === `zeff ${id}`) return true;
  if (mark && process.env.ZEFF_PG_ADOPT !== "1") throw new Error(`The PostgreSQL database holds the data of another Zeff (schema ${db.schema}; this one's data folder: ${dataDir}). Set ZEFF_PG_PREFIX to keep the two apart — or, if its data folder was lost and this one takes its place, ZEFF_PG_ADOPT=1.`);
  return false;
}

/**
 * An account's database in PostgreSQL, ready to use. New: its tables are made as a new SQLite database has them (`empty` brings one, in
 * memory). `restore`: a backup's database file that takes the place of what is there (which is put aside).
 */
export function openPostgres(account: string, dataDir: string, o: { empty: () => Database.Database; restore?: () => string | null; restored?: () => void }): PgDatabase {
  const db = connectPostgres(account, dataDir);
  try {
    ensureCompat(db);
    if (hasSchema(db) && !o.restore?.() && owned(db, dataDir)) return db;
    withSetupLock(db, () => {
      const file = o.restore?.() ?? null;
      if (hasSchema(db)) owned(db, dataDir);
      if (!file && hasSchema(db)) return; // (another process was quicker)
      const from = file ? new Database(file, { readonly: true }) : o.empty();
      try {
        if (file) setAside(db, "old");
        sqliteToPostgres(from, db);
        own(db, dataDir);
      } finally {
        from.close();
      }
      if (file) o.restored?.();
    });
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

