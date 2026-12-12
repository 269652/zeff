import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setupTempData } from "./helpers";

/**
 * Zeff's database in PostgreSQL (src/lib/kernel/db): used as SQLite is, moved there and back. Runs only where there is one:
 *   ZEFF_DB=postgres ZEFF_PG_HOST=… ZEFF_PG_PASSWORD=… ZEFF_PG_PREFIX=t{data} node --import tsx --test tests/db-postgres.test.ts
 * (a throwaway one: the tests make schemas of their own in it). The whole suite runs on PostgreSQL the same way.
 */
const skip = process.env.ZEFF_DB !== "postgres" && "needs a PostgreSQL (ZEFF_DB=postgres, ZEFF_PG_…)";
const dir = setupTempData();
type Of<M> = M extends Promise<infer X> ? X : never;
const load = async () => ({
  ...(await import("../src/db")),
  ...(await import("../src/lib/kernel/db/database")),
  ...(await import("../src/lib/kernel/db/open")),
  ...(await import("../src/lib/kernel/db/transfer")),
});
type Loaded = Of<ReturnType<typeof load>>;
let getSqlite: Loaded["getSqlite"], asPostgres: Loaded["asPostgres"], connectPostgres: Loaded["connectPostgres"], own: Loaded["own"];
let postgresToSqlite: Loaded["postgresToSqlite"], setAside: Loaded["setAside"], sqliteToPostgres: Loaded["sqliteToPostgres"];
before(async () => {
  ({ getSqlite, asPostgres, connectPostgres, own, postgresToSqlite, setAside, sqliteToPostgres } = await load());
});

after(() => {
  if (skip) return;
  for (const a of ["default", "moved", "guarded"]) {
    const pg = connectPostgres(a, dir);
    pg.conn.simple(`DROP SCHEMA IF EXISTS "${pg.schema}" CASCADE`);
    pg.close();
  }
});

test("a new account: its tables there, rows written and read as in SQLite", { skip }, () => {
  const db = getSqlite();
  assert.ok(asPostgres(db));
  const r = db.prepare("insert into jobs (number, name) values (?, ?)").run("A-1", "Ünïcode 😀");
  assert.equal(r.changes, 1);
  assert.deepEqual(db.prepare("select id, name, active from jobs where id = ?").get(r.lastInsertRowid), { id: 1, name: "Ünïcode 😀", active: 1 });
  assert.equal(db.prepare("select name from jobs where number like 'a-%'").pluck().get(), "Ünïcode 😀");
  assert.throws(() => db.prepare("insert into jobs (number, name) values ('A-1', 'again')").run(), (e: { code?: string; message: string }) => e.code === "SQLITE_CONSTRAINT_UNIQUE" && e.message === "UNIQUE constraint failed: jobs.number");
  assert.throws(() => db.prepare("select * from nowhere").all(), /no such table: nowhere/);
  assert.throws(() => db.prepare("select 1 where 1 = ?").all(), RangeError);
});

test("an id given by hand: the next one comes after it", { skip }, () => {
  const db = getSqlite();
  db.prepare("insert into jobs (id, number, name) values (500, 'B', 'b')").run();
  assert.equal(db.prepare("insert into jobs (number, name) values ('C', 'c')").run().lastInsertRowid, 501);
});

test("an error in a transaction ends the statement, not the transaction; a thrown one undoes all of it", { skip }, () => {
  const db = getSqlite();
  db.transaction(() => {
    db.prepare("insert into prefs (key, value) values ('a', '1')").run();
    assert.throws(() => db.prepare("insert into prefs (key, value) values ('a', '2')").run(), /UNIQUE/);
    assert.throws(() => db.prepare("select nonsense from").all());
    db.prepare("insert into prefs (key, value) values ('b', '1')").run();
  })();
  assert.throws(() =>
    db.transaction(() => {
      db.prepare("insert into prefs (key, value) values ('c', '1')").run();
      db.transaction(() => db.prepare("insert into prefs (key, value) values ('d', '1')").run())();
      throw new Error("no");
    })(),
  );
  assert.deepEqual(db.prepare("select key from prefs where key in ('a', 'b', 'c', 'd') order by key").pluck().all(), ["a", "b"]);
  assert.equal(db.inTransaction, false);
});

test("what was read a moment ago is never read again after a write", { skip }, () => {
  const db = getSqlite();
  const read = db.prepare("select value from prefs where key = 'a'").pluck();
  assert.equal(read.get(), "1");
  db.prepare("update prefs set value = '2' where key = 'a'").run();
  assert.equal(read.get(), "2");
});

test("tables made and changed while Zeff runs, as the stores do it", { skip }, () => {
  const db = getSqlite();
  for (let i = 0; i < 2; i++) db.exec("create table if not exists zz (id integer primary key, a text); create index if not exists zz_a on zz (a)");
  db.prepare("insert into zz (a) values ('x')").run();
  db.exec("alter table zz add column b integer not null default 7");
  assert.deepEqual(db.prepare("select * from zz").all(), [{ id: 1, a: "x", b: 7 }]);
  assert.deepEqual((db.prepare("pragma table_info(zz)").all() as { name: string }[]).map((c) => c.name), ["id", "a", "b"]);
  db.exec("drop table zz");
  assert.throws(() => db.prepare("select * from zz").all(), /no such table/);
});

test("a search: words by their beginnings, accents and case aside, the best first", { skip }, () => {
  const db = getSqlite();
  db.exec("create virtual table if not exists zz_fts using fts5(title, body)");
  db.prepare("insert into zz_fts (rowid, title, body) values (7, 'Anderes', 'die Größe der Blätter')").run();
  db.prepare("insert into zz_fts (rowid, title, body) values (8, 'Blätter', 'rauschen im Wald')").run();
  const hits = db.prepare("select rowid, snippet(zz_fts, 1, '[', ']', '…', 8) as s from zz_fts where zz_fts match ? order by bm25(zz_fts, 5.0, 1.0)").all('"blatt"*') as { rowid: number; s: string }[];
  assert.deepEqual(hits.map((h) => h.rowid), [8, 7]);
  assert.match(hits[1].s, /\[Blätter\]/);
});

test("somebody else's SQL reaches its own tables only, however it is asked", { skip }, () => {
  const pg = asPostgres(getSqlite())!;
  pg.exec("create table if not exists ext_mine (id integer primary key, a text); create table if not exists secrets_of_zeff (a text)");
  pg.prepare("insert into secrets_of_zeff values ('hidden')").run();
  const run = (sql: string, write: string[] = []) => pg.guest({ read: ["ext_mine"], write }, [sql], () => (pg.prepare(sql).reader ? pg.prepare(sql).all() : pg.prepare(sql).run()));
  run("insert into ext_mine (id, a) values (5, 'x')", ["ext_mine"]);
  assert.deepEqual(run("select * from ext_mine"), [{ id: 5, a: "x" }]);
  for (const bad of ["select * from secrets_of_zeff", "select * from ext_mine, secrets_of_zeff", "select (select a from secrets_of_zeff) from ext_mine", "insert into ext_mine (a) values ('no')", "with x as (delete from ext_mine returning *) select * from x", "select pg_read_file('/etc/passwd')", "select set_config('role', 'none', true)"])
    assert.throws(() => run(bad), bad);
  assert.equal(pg.inTransaction, false);
  assert.equal(pg.prepare("select a from secrets_of_zeff").pluck().get(), "hidden"); // (Zeff itself again)
});

test("somebody else's SQL works again when its role is gone — in a transaction too", { skip }, () => {
  const pg = asPostgres(getSqlite())!;
  const roles = (pg as unknown as { guests: Set<string> }).guests;
  const ask = () => pg.guest({ read: ["ext_mine"] }, ["select a from ext_mine"], () => pg.prepare("select a from ext_mine").pluck().all());
  ask();
  const drop = () => {
    for (const r of roles) if (!pg.conn.simple(`DROP OWNED BY ${r}`).error) pg.conn.simple(`DROP ROLE ${r}`);
  };
  drop();
  assert.deepEqual(ask(), ["x"]);
  drop();
  assert.deepEqual(pg.transaction(ask)(), ["x"]);
  assert.equal(pg.inTransaction, false);
});

test("a transaction whose connection is lost is undone as a whole, and the next one works", { skip }, async () => {
  const pg = asPostgres(getSqlite())!;
  const put = (k: string) => pg.prepare("insert into prefs (key, value) values (?, '1')").run(k);
  const other = connectPostgres("default", dir);
  const quietly = (fn: () => void) => {
    try {
      fn();
    } catch {
      // (what Zeff does in many places: a step that may fail)
    }
  };
  assert.throws(() =>
    pg.transaction(() => {
      put("lost-1");
      const pid = pg.texts(pg.conn.simple("SELECT pg_backend_pid()").rows[0])[0];
      other.conn.simple(`SELECT pg_terminate_backend(${pid})`);
      quietly(() => put("lost-2"));
      quietly(() => put("lost-3"));
      quietly(() => pg.transaction(() => put("lost-4"))());
    })(),
  );
  assert.equal(pg.inTransaction, false);
  pg.transaction(() => put("kept"))();
  assert.deepEqual(pg.prepare("select key from prefs where key like 'lost-%' or key = 'kept'").pluck().all(), ["kept"]);
  // between two statements: nobody notices
  other.conn.simple(`SELECT pg_terminate_backend(${pg.texts(pg.conn.simple("SELECT pg_backend_pid()").rows[0])[0]})`);
  assert.equal(pg.prepare("select value from prefs where key = 'kept'").pluck().get(), "1");
  // … a write and a transaction neither, some time later (PostgreSQL was restarted)
  for (const write of [() => put("later-1"), () => pg.transaction(() => put("later-2"))()]) {
    other.conn.simple(`SELECT pg_terminate_backend(${pg.texts(pg.conn.simple("SELECT pg_backend_pid()").rows[0])[0]})`);
    await new Promise((r) => setTimeout(r, 700));
    write();
  }
  assert.deepEqual(pg.prepare("select key from prefs where key like 'later-%' order by key").pluck().all(), ["later-1", "later-2"]);
  other.close();
});

test("a transaction that can't begin (another one takes too long) leaves nothing half begun", { skip }, () => {
  const pg = asPostgres(getSqlite())!;
  const other = connectPostgres("default", dir);
  other.begin();
  pg.simple("SET lock_timeout TO '200ms'");
  assert.throws(() => pg.transaction(() => {})(), (e: { code?: string }) => e.code === "SQLITE_BUSY");
  assert.equal(pg.inTransaction, false);
  other.rollback();
  pg.transaction(() => pg.prepare("insert into prefs (key, value) values ('after', '1')").run())();
  pg.simple("SET lock_timeout TO '30s'");
  other.close();
});

test("moved from SQLite to PostgreSQL and back: every value, every table, as it was", { skip }, () => {
  const src = new Database(path.join(dir, "src.db"));
  src.exec(`create table a (id integer primary key autoincrement, t text, r real, b blob, odd integer);
    create table k (key text primary key, n integer) without rowid;
    create table c (id integer primary key, a integer references a(id) on delete cascade);
    create index a_t on a (t);
    create virtual table f using fts5(body);
    create trigger a_new after insert on a begin insert into k (key, n) values ('from-trigger-' || new.id, 1); end`);
  const put = src.prepare("insert into a (t, r, b, odd) values (?, ?, ?, ?)");
  put.run("tab\tnew\nline \\ \\N ' \" 😀", -0.1, Buffer.from([0, 1, 255]), "not a number");
  put.run("", 1e300, null, 9007199254740993n);
  put.run(null, null, null, 2.5);
  for (let i = 0; i < 3000; i++) src.prepare("insert into k values (?, ?)").run(`k${i}`, i);
  src.prepare("insert into f (rowid, body) values (42, 'Bücher')").run();
  src.prepare("insert into c (a) values (1), (2)").run();
  src.prepare("delete from a where id = 3").run();
  const pg = connectPostgres("moved", dir);
  const there = sqliteToPostgres(src, pg);
  assert.equal(there.tables.find((t) => t.name === "k")!.rows, 3003);
  assert.deepEqual(pg.prepare("select body from f where f match 'bucher'").pluck().all(), ["Bücher"]);
  assert.equal(pg.prepare("insert into a (t) values ('next')").run().lastInsertRowid, 4); // (3 was given once already)
  assert.equal(pg.prepare("select n from k where key = 'from-trigger-4'").pluck().get(), 1);
  pg.prepare("delete from a where id = 4").run();
  pg.prepare("delete from k where key = 'from-trigger-4'").run();

  const file = path.join(dir, "back.db");
  postgresToSqlite(pg, file);
  const back = new Database(file);
  for (const t of ["a", "k", "c", "f"]) assert.deepEqual(back.prepare(`select * from ${t}`).safeIntegers().all(), src.prepare(`select * from ${t}`).safeIntegers().all(), t);
  const schema = "select type, name, sql from sqlite_master where sql is not null order by name";
  assert.deepEqual(back.prepare(schema).all(), src.prepare(schema).all());
  assert.equal(back.prepare("insert into a (t) values ('x')").run().lastInsertRowid, 5);
  back.close();
  assert.throws(() => postgresToSqlite(pg, file), /exists/); // (nothing is ever written over)
  const kept = setAside(pg, "old")!;
  pg.conn.simple(`DROP SCHEMA "${kept}" CASCADE`);
  pg.close();
  src.close();
});

test("a move that fails leaves nothing behind", { skip }, () => {
  const src = new Database(path.join(dir, "broken.db"));
  src.exec("create table a (id integer primary key, t text); insert into a (t) values ('x'); create index a_i on a (zeff_unknown_function(t))".replace("zeff_unknown_function(t)", "unicode(t) || typeof(t)"));
  const pg = connectPostgres("moved", dir);
  assert.throws(() => sqliteToPostgres(src, pg));
  assert.equal(pg.texts(pg.conn.simple(`SELECT count(*) FROM pg_namespace WHERE nspname = '${pg.schema}'`).rows[0])[0], "0");
  assert.equal(src.prepare("select t from a").pluck().get(), "x");
  pg.close();
  src.close();
});

test("another Zeff's data are never opened", { skip }, async () => {
  const { openPostgres } = await import("../src/lib/kernel/db/open");
  const { pgTarget } = await import("../src/lib/kernel/db/config");
  const other = fs.mkdtempSync(path.join(dir, "other-"));
  const first = connectPostgres("guarded", dir);
  sqliteToPostgres(new Database(":memory:"), first);
  own(first, dir);
  const prefix = process.env.ZEFF_PG_PREFIX;
  process.env.ZEFF_PG_PREFIX = pgTarget("x", dir).schema.replace(/_x$/, ""); // (the same schemas, from another data folder)
  try {
    assert.throws(() => openPostgres("guarded", other, { empty: () => new Database(":memory:") }), /another Zeff/);
  } finally {
    process.env.ZEFF_PG_PREFIX = prefix;
    first.close();
  }
});
