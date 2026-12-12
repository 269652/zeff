/**
 * Zeff's database: SQLite (a file per account) or PostgreSQL (a schema per account) — which one, ZEFF_DB says (src/lib/kernel/db/config.ts).
 *
 *   npm run db -- status                       which one Zeff is set to, where the data are, how much there is
 *   npm run db -- move --to postgres           the data of every account moved from SQLite to PostgreSQL
 *   npm run db -- move --to sqlite             … and back
 *   npm run db -- export --account <id> --file <f>   an account's data as a SQLite file (what a backup holds, on either database)
 *   npm run db -- start                        what Docker does before Zeff starts: the data moved if ZEFF_DB was changed
 *
 * Zeff has to be stopped for a move. Nothing is removed by it: what the data were moved from stays where it was, set aside (a SQLite file
 * "zeff.before-….db", a PostgreSQL schema "…_old_…"). Every row is compared after the move; a difference and nothing has changed.
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import nextEnv from "@next/env";
import Database from "better-sqlite3";

nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
const { accountDbPath, BASE_DIR, DEFAULT_ACCOUNT, listAccounts } = await import("../src/db/accounts");
const { closeAccountDb, prepareSqlite } = await import("../src/db");
const { configuredEngine, pgConfig, readMarker, schemaOf, writeMarker } = await import("../src/lib/kernel/db/config");
const { hasSchema, withSetupLock } = await import("../src/lib/kernel/db/database");
const { checkOwner, connectPostgres, own } = await import("../src/lib/kernel/db/open");
const { postgresToSqlite, setAside, sqliteToPostgres } = await import("../src/lib/kernel/db/transfer");
type Engine = ReturnType<typeof configuredEngine>;

const NAME: Record<Engine, string> = { sqlite: "SQLite", postgres: "PostgreSQL" };
const args = process.argv.slice(2);
const option = (name: string): string | undefined => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const say = (line: string) => console.log(`[db] ${line}`);
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
const accounts = (): string[] => [...new Set([DEFAULT_ACCOUNT, ...listAccounts().map((a) => a.id)])];
const megabytes = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
const size = (f: string) => (fs.existsSync(f) ? fs.statSync(f).size : 0);

/** Where the data are now (null: nowhere yet, a new Zeff). */
const where = (): Engine | null => readMarker(BASE_DIR)?.engine ?? (accounts().some((a) => fs.existsSync(accountDbPath(a))) ? "sqlite" : null);

const listening = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const s = net.connect({ host: "127.0.0.1", port, timeout: 500 });
    const end = (yes: boolean) => (s.destroy(), done(yes));
    s.on("connect", () => end(true)).on("error", () => end(false)).on("timeout", () => end(false));
  });

function report(account: string, r: { rows: number; tables: unknown[]; notes: string[]; seconds: number }) {
  say(`${account}: ${r.rows.toLocaleString("en-US")} rows in ${r.tables.length} tables, every one compared — ${r.seconds.toFixed(0)} s`);
  for (const n of r.notes) say(`   note: ${n}`);
}

function toPostgres(): void {
  const list = accounts().filter((a) => fs.existsSync(accountDbPath(a)));
  const moved: string[] = [];
  for (const a of list) {
    say(`${a}: ${megabytes(size(accountDbPath(a)) + size(`${accountDbPath(a)}-wal`))} from SQLite to PostgreSQL …`);
    prepareSqlite(a); // (its tables as this Zeff has them)
    const from = new Database(accountDbPath(a), { readonly: true });
    const to = connectPostgres(a, BASE_DIR);
    try {
      report(
        a,
        withSetupLock(to, () => {
          checkOwner(to, BASE_DIR); // (another Zeff's data are never put aside)
          const old = setAside(to, "old");
          if (old) say(`   what PostgreSQL had of it from before is kept as the schema ${old}`);
          const r = sqliteToPostgres(from, to, { progress: (l) => say(`   ${l}`) });
          moved.push(a);
          return r;
        }),
      );
    } finally {
      from.close();
      to.close();
    }
  }
  writeMarker(BASE_DIR, "postgres");
  for (const a of moved) {
    const pg = connectPostgres(a, BASE_DIR);
    own(pg, BASE_DIR);
    pg.close();
  }
  for (const a of list) {
    const file = accountDbPath(a);
    const kept = path.join(path.dirname(file), `zeff.before-postgres-${stamp()}.db`);
    try {
      const d = new Database(file);
      d.pragma("wal_checkpoint(TRUNCATE)");
      d.close();
      fs.renameSync(file, kept);
      for (const x of ["-wal", "-shm"]) fs.rmSync(file + x, { force: true });
      say(`${a}: the SQLite file is kept as ${kept}`);
    } catch {
      say(`${a}: the SQLite file stays as ${file} (it isn't used any more)`);
    }
  }
}

function toSqlite(): void {
  const made: { file: string; fresh: string }[] = [];
  for (const a of accounts()) {
    const from = connectPostgres(a, BASE_DIR);
    try {
      if (!hasSchema(from)) continue;
      checkOwner(from, BASE_DIR);
      const file = accountDbPath(a);
      const fresh = `${file}.new`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      for (const x of ["", "-wal", "-shm", "-journal"]) fs.rmSync(fresh + x, { force: true }); // (left by a move that was broken off)
      say(`${a}: from PostgreSQL to SQLite …`);
      report(a, postgresToSqlite(from, fresh, { progress: (l) => say(`   ${l}`) }));
      made.push({ file, fresh });
    } finally {
      from.close();
    }
  }
  if (!made.length) throw new Error("PostgreSQL has none of Zeff's data.");
  for (const { file, fresh } of made) {
    if (fs.existsSync(file)) {
      const kept = path.join(path.dirname(file), `zeff.before-sqlite-${stamp()}.db`);
      fs.renameSync(file, kept);
      say(`the SQLite file that was there is kept as ${kept}`);
    }
    for (const x of ["-wal", "-shm"]) fs.rmSync(file + x, { force: true });
    fs.renameSync(fresh, file);
  }
  writeMarker(BASE_DIR, "sqlite");
  say("what PostgreSQL has of it stays there.");
}

async function move(to: Engine): Promise<void> {
  const have = where();
  if (!have) return say("There are no data yet — nothing to move.");
  if (have === to) return say(`The data are in ${NAME[to]} already.`);
  const began = Date.now();
  if (to === "postgres") toPostgres();
  else toSqlite();
  say(`Moved to ${NAME[to]} in ${Math.round((Date.now() - began) / 1000)} s.`);
}

function status(): void {
  const have = where();
  const want = configuredEngine();
  say(`Zeff is set to ${NAME[want]} (ZEFF_DB); its data are ${have ? `in ${NAME[have]}` : "not there yet (a new Zeff)"}.`);
  if (have && have !== want) say(`They have to be moved: npm run db -- move --to ${want}`);
  for (const a of accounts()) {
    const file = accountDbPath(a);
    if (fs.existsSync(file)) say(`  ${a}: SQLite ${file}, ${megabytes(size(file) + size(`${file}-wal`))}`);
  }
  if (want !== "postgres" && have !== "postgres") return;
  const c = pgConfig();
  say(`PostgreSQL: ${c.user}@${c.host}:${c.port}/${c.database}`);
  for (const a of accounts()) {
    const pg = connectPostgres(a, BASE_DIR);
    try {
      const r = pg.conn.simple(`SELECT coalesce(sum(pg_total_relation_size(c.oid)), 0), count(*) FROM pg_class c WHERE c.relnamespace = to_regnamespace('"${schemaOf(a, BASE_DIR)}"') AND c.relkind = 'r'`);
      if (r.error) throw r.error;
      const [bytes, tables] = pg.texts(r.rows[0]).map(Number);
      say(`  ${a}: ${tables ? `${tables} tables, ${megabytes(bytes)} (schema ${schemaOf(a, BASE_DIR)})` : "nothing there"}`);
    } finally {
      pg.close();
    }
  }
}

try {
  switch (args[0]) {
    case "status":
      status();
      break;
    case "move": {
      const to = option("to");
      if (to !== "postgres" && to !== "sqlite") throw new Error("Where to? npm run db -- move --to postgres | sqlite");
      for (const port of [Number(process.env.ZEFF_PORT) || 9333, 9334, 9336]) if (!args.includes("--force") && (await listening(port))) throw new Error(`Zeff is running (port ${port}) — stop it first: what it writes during the move would be lost.`);
      await move(to);
      if (configuredEngine() !== to) say(`Now set ZEFF_DB=${to} — Zeff doesn't start before.`);
      break;
    }
    case "start": {
      const want = configuredEngine();
      const have = where();
      if (have && have !== want) {
        say(`ZEFF_DB is now ${want}: moving Zeff's data from ${NAME[have]} to ${NAME[want]}.`);
        await move(want);
      }
      if (want === "postgres") {
        // (until it answers; the thread that connects tries for a minute)
        const pg = connectPostgres(DEFAULT_ACCOUNT, BASE_DIR);
        const r = pg.conn.simple("SELECT split_part(version(), ' ', 2)");
        if (r.error) throw r.error;
        say(`PostgreSQL ${pg.texts(r.rows[0])[0]} is there.`);
        pg.close();
      }
      break;
    }
    case "export": {
      const account = option("account") ?? DEFAULT_ACCOUNT;
      const file = option("file");
      if (!file) throw new Error("Into which file? --file <path>");
      const pg = connectPostgres(account, BASE_DIR);
      try {
        report(account, postgresToSqlite(pg, file));
      } finally {
        pg.close();
      }
      break;
    }
    default:
      console.error("usage: npm run db -- status | move --to postgres|sqlite | export --account <id> --file <path> | start");
      process.exitCode = 2;
  }
} catch (e) {
  console.error(`[db] ${e instanceof Error ? e.message : String(e)}`);
  if (process.env.ZEFF_DB_DEBUG) console.error(e);
  process.exitCode = 1;
}
for (const a of accounts()) closeAccountDb(a);
process.exit();
