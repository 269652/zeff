import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "@/db/schema";
import { accountDbPath, accountDir, BASE_DIR, currentAccountId, DEFAULT_ACCOUNT } from "@/kernel/storage/accounts";
import { configuredEngine, engineMismatch, writeMarker } from "@/kernel/storage/engine/config";
import { withSetupLock, type PgDatabase } from "@/kernel/storage/engine/database";
import { connectPostgres, openPostgres } from "@/kernel/storage/engine/open";
import { setAside } from "@/kernel/storage/engine/transfer";

export type Db = BetterSQLite3Database<typeof schema>;

/**
 * Tables a layer above keeps itself (the Workspace's: plugins/workspace/ddl.ts), outside the migrations: each registers how it makes
 * them sure, and every database that opens gets them — one already open too, when the registration comes after it (the kernel knows
 * no plugin). The old path @/db registers the Workspace's, so all that open the database through it have them as before.
 */
type EnsureTables = (sqlite: Database.Database) => void;
type Connection = { db: Db; sqlite: Database.Database };
type Kept = { __zeffTableOwners?: Map<string, EnsureTables>; __zeffDbs?: Map<string, Connection> };

// (Functions, not constants: a module above may register while this one is still loading — an import cycle through the old path
// @/db —, and a function declaration is there from the start, where a const would not be yet.)
function tableOwners(): Map<string, EnsureTables> {
  return ((globalThis as Kept).__zeffTableOwners ??= new Map());
}

/** One connection per account, kept across Next.js hot reloads in development. */
function openConnections(): Map<string, Connection> {
  return ((globalThis as Kept).__zeffDbs ??= new Map());
}

export function registerTables(owner: string, ensure: EnsureTables): void {
  const owners = tableOwners();
  const known = owners.has(owner);
  owners.set(owner, ensure);
  if (known) return; // (a hot reload evaluates the module again: those open have them)
  for (const [id, { sqlite }] of openConnections()) {
    try {
      ensure(sqlite);
    } catch (e) {
      console.error(`[db] the tables of ${owner} in ${id}:`, e);
    }
  }
}

function ensureTables(sqlite: Database.Database): void {
  for (const ensure of tableOwners().values()) ensure(sqlite);
}

const MIGRATIONS_DIR = path.join(process.cwd(), "drizzle");

/** The database file of a restore that waits (Settings → Backups, data/restore-pending with a ".ready" mark) — null: none does. */
function pendingRestore(dbPath: string): string | null {
  const pending = path.join(path.dirname(dbPath), "restore-pending");
  if (!fs.existsSync(path.join(pending, ".ready"))) return null;
  const db = path.join(pending, path.basename(dbPath));
  return fs.existsSync(db) ? db : null;
}

/**
 * A restore waiting: put in place before the database opens — the database file (its old WAL gone with it; in PostgreSQL its rows are
 * in already) and the data files beside it. The state before was backed up when the restore was staged.
 */
function applyPendingRestore(dbPath: string, opts: { database: boolean } = { database: true }): void {
  const dir = path.dirname(dbPath);
  const pending = path.join(dir, "restore-pending");
  const db = pendingRestore(dbPath);
  if (!db) return;
  if (opts.database) {
    for (const f of [`${dbPath}-wal`, `${dbPath}-shm`]) fs.rmSync(f, { force: true });
    fs.copyFileSync(db, dbPath);
  }
  const walk = (from: string) => {
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, e.name);
      const rel = path.relative(pending, src);
      if (e.isDirectory()) walk(src);
      // (which database the data are in is this Zeff's, not the backup's; in PostgreSQL the database file's -wal and -shm aren't either)
      else if (e.name !== ".ready" && e.name !== "database.json" && src !== db && (opts.database || !src.startsWith(`${db}-`))) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.copyFileSync(src, path.join(dir, rel));
      }
    }
  };
  walk(pending);
  fs.rmSync(pending, { recursive: true, force: true });
  console.log(`[zeff] Backup wiederhergestellt (${path.basename(db)} und Dateien aus ${pending}).`);
}

/**
 * The migrations applied. Several processes may open the same new database at once (`next build`
 * collects the pages with parallel workers; a deploy starts servers next to each other), and with a
 * new migration they all try to apply it: the later ones fail with "already exists" — although the
 * first one has applied it. Drizzle runs a migration in a transaction (a failed one leaves nothing
 * behind), so trying again finds it applied and does nothing.
 */
function migrateOnce(db: Db): void {
  for (let attempt = 0; ; attempt++) {
    try {
      migrate(db, { migrationsFolder: MIGRATIONS_DIR });
      return;
    } catch (e) {
      const cause = (e as { cause?: { message?: string } })?.cause?.message ?? (e as Error)?.message ?? String(e);
      if (attempt >= 5 || !/already exists|duplicate column|database is locked|SQLITE_BUSY/i.test(cause)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150 * (attempt + 1)); // a short pause, then look again
    }
  }
}

/** The account's database, on the engine Zeff is set to (ZEFF_DB, src/kernel/storage/engine). */
function createDb(id: string): { db: Db; sqlite: Database.Database } {
  const wrong = engineMismatch(BASE_DIR, accountDbPath(DEFAULT_ACCOUNT));
  if (wrong) throw new Error(wrong);
  return configuredEngine() === "postgres" ? createPostgres(id) : createSqlite(accountDbPath(id));
}

/** A new account's database, in memory: where its tables in PostgreSQL come from. */
export function emptyDatabase(): Database.Database {
  const sqlite = new Database(":memory:");
  migrateOnce(drizzle(sqlite, { schema }));
  ensureTables(sqlite);
  return sqlite;
}

/** In PostgreSQL: used as the SQLite one is (PgDatabase has better-sqlite3's methods, and understands SQLite's SQL). */
function createPostgres(id: string): { db: Db; sqlite: Database.Database } {
  const dbPath = accountDbPath(id);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const pg: PgDatabase = openPostgres(id, BASE_DIR, {
    empty: emptyDatabase,
    restore: () => pendingRestore(dbPath),
    restored: () => applyPendingRestore(dbPath, { database: false }),
  });
  const sqlite = pg as unknown as Database.Database;
  const db = drizzle(sqlite, { schema });
  try {
    withSetupLock(pg, () => migrateOnce(db));
    ensureTables(sqlite);
    if (id === DEFAULT_ACCOUNT) writeMarker(BASE_DIR, "postgres");
  } catch (e) {
    pg.close();
    throw e;
  }
  return { db, sqlite };
}

function createSqlite(dbPath: string): { db: Db; sqlite: Database.Database } {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  applyPendingRestore(dbPath);
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  // With WAL, NORMAL is safe against corruption (a power cut may lose only the last moments) and
  // makes each write — syncs write thousands — far cheaper than FULL's fsync per commit.
  sqlite.pragma("synchronous = NORMAL");
  // Another process on the same file (a backup, a script) waits a little instead of failing at once.
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("temp_store = MEMORY");
  sqlite.pragma("cache_size = -32000"); // 32 MB of pages
  const db = drizzle(sqlite, { schema });
  // Apply the SQL migrations in ./drizzle on first use so the app is
  // zero-setup: `npm run dev` creates data/zeff.db with the current schema.
  migrateOnce(db);
  // The tables the layers above keep (the Workspace's: many readers query them directly — a fresh account, the demo, has none yet).
  ensureTables(sqlite);
  return { db, sqlite };
}

/** The database of the account this runs for (the active one, or the one `withAccount` set). */
function connection(): Connection {
  const id = currentAccountId();
  const open = openConnections();
  let hit = open.get(id);
  if (!hit) {
    hit = createDb(id);
    open.set(id, hit);
  }
  return hit;
}

export const getDb = (): Db => connection().db;

/** The same, as SQLite itself (for SQL over whole tables: the config export). */
export const getSqlite = (): Database.Database => connection().sqlite;

/**
 * A statement prepared once per open database and kept (a connection opened anew — an account restored — prepares it again): for the
 * reads done for every row of a page, where building the query each time cost more than the read. Only for get / all / run, not iterate
 * (a statement iterating is busy until done).
 */
const statements = new WeakMap<object, Map<string, Database.Statement>>();
export function cachedStatement(sql: string): Database.Statement {
  const d = getSqlite();
  let m = statements.get(d);
  if (!m) statements.set(d, (m = new Map()));
  let s = m.get(sql);
  if (!s) m.set(sql, (s = d.prepare(sql)));
  return s;
}

/**
 * A query built with drizzle, built and prepared once per open database (the same rule): `key` names it, `build` makes it from the database
 * (with sql.placeholder for what changes). Its rows come as drizzle maps them — what the query built anew each time gave.
 */
const queries = new WeakMap<object, Map<string, unknown>>();
export function cachedQuery<T>(key: string, build: (db: Db) => T): T {
  const d = getDb();
  let m = queries.get(d);
  if (!m) queries.set(d, (m = new Map()));
  let q = m.get(key) as T | undefined;
  if (q === undefined) m.set(key, (q = build(d)));
  return q;
}

/** The data folder of the account this runs for (beside its database: work logs, context files). */
export const dataDir = () => accountDir(currentAccountId());

/** An account's SQLite file opened once, so that its tables are as this Zeff has them (before a move to PostgreSQL — scripts/db.mts). */
export function prepareSqlite(id: string): void {
  createSqlite(accountDbPath(id)).sqlite.close();
}

/**
 * The account's database as it is now, into a SQLite file (a backup's). From PostgreSQL in a process of its own: it reads everything, and
 * this one goes on answering meanwhile.
 */
export async function exportDatabase(file: string): Promise<void> {
  const id = currentAccountId();
  if (configuredEngine() !== "postgres") {
    const src = new Database(accountDbPath(id), { readonly: true, fileMustExist: true });
    try {
      await src.backup(file); // (its WAL included)
    } finally {
      src.close();
    }
    return;
  }
  const { execFile } = await import("node:child_process");
  const script = path.join(/*turbopackIgnore: true*/ process.cwd(), "scripts", "db.mts");
  await new Promise<void>((done, failed) => {
    execFile(process.execPath, ["--import", "tsx", script, "export", "--account", id, "--file", file], { cwd: process.cwd(), windowsHide: true, maxBuffer: 1 << 24 }, (e, out, err) => (e ? failed(new Error(String(err || out || e.message).trim())) : done()));
  });
}

/** A removed account's data in PostgreSQL set aside (a SQLite account's go with its folder). */
export function setAsideAccountDb(id: string): void {
  if (configuredEngine() !== "postgres") return;
  const pg = connectPostgres(id, BASE_DIR);
  try {
    setAside(pg, "deleted");
  } finally {
    pg.close();
  }
}

/** An account's connection closed (before its folder is moved away). */
export function closeAccountDb(id: string): void {
  const open = openConnections();
  const hit = open.get(id);
  if (!hit) return;
  open.delete(id);
  hit.sqlite.close();
}

export { schema };
