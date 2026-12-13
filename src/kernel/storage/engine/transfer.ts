import crypto from "node:crypto";
import fs from "node:fs";
import Database from "better-sqlite3";
import { entriesOf, indexSql, pgType, tableDef, triggerSql, type SchemaEntry, type TableDef } from "@/kernel/storage/engine/ddl";
import { ensureCompat, SCHEMA_TABLE, sqliteError, type PgDatabase } from "@/kernel/storage/engine/database";
import { quoted, ROWID, translate } from "@/kernel/storage/engine/dialect";
import { rowTexts } from "@/kernel/storage/engine/wire";

/**
 * An account's database moved from SQLite to PostgreSQL, and back. The one it comes from is only read. What arrives is read again and
 * compared with what left, row by row (every value is in a checksum); a difference, or any error, and nothing was moved: in PostgreSQL the
 * whole move is one transaction, in SQLite a new file that isn't used.
 */

export type MoveReport = { tables: { name: string; rows: number }[]; rows: number; notes: string[]; seconds: number };
export type MoveOptions = { progress?: (line: string) => void };

type ColType = TableDef["columns"][number]["type"];

/** What a table holds, as a number that doesn't depend on the order of its rows. */
class Checksum {
  rows = 0;
  private a = 0;
  private b = 0;
  add(values: (string | null)[]): void {
    let s = "";
    for (const v of values) s += v === null ? "\u0001" : `\u0002${v}`;
    const h = crypto.createHash("md5").update(s).digest();
    this.a = (this.a + h.readUInt32LE(0)) >>> 0;
    this.b = (this.b + h.readUInt32LE(4)) >>> 0;
    this.rows++;
  }
  get value(): string {
    return `${this.rows}:${this.a}:${this.b}`;
  }
}

/** A value as text, the same for what SQLite and what PostgreSQL gives. */
function canonical(v: unknown, type: ColType): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Uint8Array) return type === "bytea" ? `\\x${Buffer.from(v).toString("hex")}` : Buffer.from(v).toString("utf8").replaceAll("\0", "");
  if (type === "double precision") return plain(Number(v));
  if (typeof v === "string") return v.includes("\0") ? v.replaceAll("\0", "") : v;
  if (typeof v === "number") return plain(v);
  return String(v);
}
const plain = (n: number): string => (Object.is(n, -0) ? "0" : String(n));

/** A value in PostgreSQL's COPY format. */
const copied = (s: string | null): string => (s === null ? "\\N" : /[\\\n\r\t]/.test(s) ? s.replace(/[\\\n\r\t]/g, (c) => (c === "\\" ? "\\\\" : c === "\n" ? "\\n" : c === "\r" ? "\\r" : "\\t")) : s);

const number = (n: number) => n.toLocaleString("en-US");

/** What is really in a table's columns: SQLite takes a text into a whole-number column, PostgreSQL doesn't — such a column becomes a wider one. */
function widened(d: Database.Database, def: TableDef, notes: string[]): TableDef {
  const checks = def.columns.flatMap((c, i) => {
    if (def.fts || c.name === def.rowid) return [];
    const q = quoted(c.name);
    if (c.type === "bigint") return [`max(typeof(${q}) in ('text', 'blob')) as t${i}`, `max(typeof(${q}) = 'real') as r${i}`];
    if (c.type === "double precision") return [`max(typeof(${q}) in ('text', 'blob')) as t${i}`];
    if (c.type === "bytea") return [`max(typeof(${q}) not in ('blob', 'null')) as t${i}`];
    return [];
  });
  if (!checks.length) return def;
  const found = d.prepare(`select ${checks.join(", ")} from ${quoted(def.name)}`).get() as Record<string, number | null>;
  const change = new Map<string, ColType>();
  def.columns.forEach((c, i) => {
    if (found[`t${i}`]) change.set(c.name, "text");
    else if (found[`r${i}`]) change.set(c.name, "double precision");
  });
  if (!change.size) return def;
  let create = def.create;
  for (const [name, type] of change) {
    const was = def.columns.find((c) => c.name === name)!.type;
    create = create.replace(`${quoted(name)} ${was}`, `${quoted(name)} ${type}`);
    notes.push(`${def.name}.${name}: holds values that aren't ${was === "bigint" ? "whole numbers" : was === "bytea" ? "bytes" : "numbers"} — kept, in a column of type ${type}`);
  }
  return { ...def, create, columns: def.columns.map((c) => ({ ...c, type: change.get(c.name) ?? c.type })) };
}

const hasRowid = (d: Database.Database, table: string): boolean => !(d.pragma(`table_list(${quoted(table)})`) as { wr: number }[])[0]?.wr;

/** PostgreSQL's answer, or its error thrown. */
function ask(to: PgDatabase, sql: string): (string | null)[][] {
  const r = to.conn.simple(sql);
  if (r.error) throw sqliteError(r.error);
  return r.rows.map((row) => rowTexts(row));
}

const BATCH_BYTES = 4 * 1024 * 1024;

/** The account's schema made in PostgreSQL from a SQLite database — tables, rows, indexes, references, triggers. Nothing may be there yet. */
export function sqliteToPostgres(from: Database.Database, to: PgDatabase, opts: MoveOptions = {}): MoveReport {
  const started = Date.now();
  const notes: string[] = [];
  const report: MoveReport = { tables: [], rows: 0, notes, seconds: 0 };
  const entries = entriesOf(from);
  const of = (type: SchemaEntry["type"]) => entries.filter((e) => e.type === type);
  const schema = quoted(to.schema);
  ensureCompat(to);
  ask(to, "BEGIN");
  try {
    ask(to, "SET LOCAL statement_timeout TO 0; SET LOCAL lock_timeout TO 0; SET LOCAL idle_in_transaction_session_timeout TO 0; SET LOCAL maintenance_work_mem TO '256MB'; SET LOCAL synchronous_commit TO on");
    ask(to, `CREATE SCHEMA IF NOT EXISTS ${schema}; CREATE TABLE ${schema}.${SCHEMA_TABLE} (n bigint GENERATED BY DEFAULT AS IDENTITY, type text NOT NULL, name text PRIMARY KEY, tbl text NOT NULL, sql text NOT NULL)`);
    const defs = of("table").map((e) => widened(from, tableDef(from, e), notes));
    ask(to, defs.map((d) => d.create).join(";\n"));
    from.exec("begin"); // (one moment's state, whatever else goes on)
    try {
      for (const def of defs) {
        const { rows, expected } = copyIn(from, to, def);
        report.tables.push({ name: def.name, rows });
        report.rows += rows;
        if (!rows) continue;
        const got = checksumPg(to, def, columnsCopied(from, def));
        if (got !== expected) throw new Error(`The table “${def.name}” didn't arrive as it was (${expected} → ${got}) — nothing was moved.`);
        if (rows >= 1000) opts.progress?.(`${def.name}: ${number(rows)} rows`);
      }
    } finally {
      from.exec("commit");
    }
    ask(to, defs.flatMap((d) => [...d.keys, ...(d.rowid === ROWID ? [`CREATE UNIQUE INDEX ON ${quoted(d.name)} (${quoted(ROWID)})`] : [])]).join(";\n"));
    const last = entries.length && from.prepare("select 1 from sqlite_master where name = 'sqlite_sequence'").get() ? new Map((from.prepare("select name, seq from sqlite_sequence").all() as { name: string; seq: number }[]).map((x) => [x.name, x.seq])) : new Map<string, number>();
    ask(
      to,
      defs
        .map((d) => `SELECT setval(pg_get_serial_sequence('${schema.replaceAll("'", "''")}.${quoted(d.name).replaceAll("'", "''")}', '${d.rowid.replaceAll("'", "''")}'), greatest(m, 1), m > 0) FROM (SELECT greatest(coalesce(max(${quoted(d.rowid)}), 0), ${last.get(d.name) ?? 0}) AS m FROM ${quoted(d.name)}) x`)
        .join(";\n"),
    );
    const index = of("index").map((e) => indexSql(from, e));
    if (index.length) ask(to, index.join(";\n"));
    for (const d of defs) {
      for (const fk of d.references) {
        if (to.attempt(fk)) continue;
        notes.push(`${d.name}: a reference holds for new rows only (some rows here point to ones that are gone)`);
        if (!to.attempt(`${fk} NOT VALID`)) notes.push(`${d.name}: a reference was left out (${fk.replace(/^.*FOREIGN KEY/, "").trim()})`);
      }
    }
    for (const e of of("view")) ask(to, translate(e.sql, { table: () => undefined }).sql);
    for (const e of of("trigger")) for (const s of triggerSql(e)) ask(to, s);
    for (const e of entries) to.keepEntry(e);
    ask(to, "COMMIT");
  } catch (e) {
    if (to.inTransaction) to.rollback();
    to.forgetTables();
    throw e;
  }
  to.forgetTables();
  // (PostgreSQL's idea of what is in them, for its plans; small ones it looks at by itself)
  const big = report.tables.filter((t) => t.rows >= 200);
  if (big.length) ask(to, `ANALYZE ${big.map((t) => quoted(t.name)).join(", ")}`);
  report.seconds = (Date.now() - started) / 1000;
  return report;
}

/** The columns that are copied: a table's own, and SQLite's rowid where it isn't one of them. */
function columnsCopied(from: Database.Database, def: TableDef): TableDef["columns"] {
  const own = def.fts ? def.columns : def.columns;
  const extra = def.fts || (def.rowid === ROWID && hasRowid(from, def.name));
  return extra ? [{ name: def.rowid, type: "bigint" }, ...own] : own;
}

/** A table's rows into PostgreSQL. */
function copyIn(from: Database.Database, to: PgDatabase, def: TableDef): { rows: number; expected: string } {
  const cols = columnsCopied(from, def);
  const list = cols.map((c) => quoted(c.name)).join(", ");
  const read = from.prepare(`select ${cols.map((c) => (c.name === ROWID ? "rowid" : quoted(c.name))).join(", ")} from ${quoted(def.name)}`).raw().safeIntegers();
  const sum = new Checksum();
  let lines: string[] = [];
  let size = 0;
  const send = () => {
    if (!lines.length) return;
    const r = to.conn.copyIn(`COPY ${quoted(def.name)} (${list}) FROM STDIN`, Buffer.from(lines.join("")));
    if (r.error) throw sqliteError(r.error);
    lines = [];
    size = 0;
  };
  for (const row of read.iterate() as Iterable<unknown[]>) {
    const values = row.map((v, i) => canonical(v, cols[i].type));
    sum.add(values);
    const line = `${values.map(copied).join("\t")}\n`;
    lines.push(line);
    size += line.length;
    if (size >= BATCH_BYTES) send();
  }
  send();
  return { rows: sum.rows, expected: sum.value };
}

/** A table's rows in PostgreSQL, a few at a time. */
function* readPg(pg: PgDatabase, table: string, cols: TableDef["columns"], order: string | null): Generator<(string | null)[]> {
  ask(pg, `DECLARE zeff_c NO SCROLL CURSOR FOR SELECT ${cols.map((c) => quoted(c.name)).join(", ")} FROM ${quoted(table)}${order ? ` ORDER BY ${quoted(order)}` : ""}`);
  let n = 200;
  for (;;) {
    const r = pg.conn.simple(`FETCH FORWARD ${n} FROM zeff_c`);
    if (r.error) throw sqliteError(r.error);
    let bytes = 0;
    for (const row of r.rows) {
      bytes += row.length;
      yield rowTexts(row);
    }
    if (r.rows.length < n) break;
    n = Math.max(10, Math.min(20_000, Math.round((BATCH_BYTES / Math.max(1, bytes / r.rows.length)))));
  }
  ask(pg, "CLOSE zeff_c");
}

const fromPg = (v: string | null, type: ColType): string | null => (v === null || type !== "double precision" ? v : plain(Number(v)));

function checksumPg(pg: PgDatabase, def: { name: string }, cols: TableDef["columns"]): string {
  const sum = new Checksum();
  for (const row of readPg(pg, def.name, cols, null)) sum.add(row.map((v, i) => fromPg(v, cols[i].type)));
  return sum.value;
}

/** A SQLite file made from an account in PostgreSQL (`file` must not be there yet). */
export function postgresToSqlite(from: PgDatabase, file: string, opts: MoveOptions = {}): MoveReport {
  if (fs.existsSync(file)) throw new Error(`${file} exists.`);
  const started = Date.now();
  const notes: string[] = [];
  const report: MoveReport = { tables: [], rows: 0, notes, seconds: 0 };
  ask(from, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout TO 0; SET LOCAL idle_in_transaction_session_timeout TO 0");
  let to: Database.Database | null = null;
  try {
    const entries = from.entries();
    const sqlite = (to = new Database(file));
    sqlite.pragma("journal_mode = OFF");
    sqlite.pragma("synchronous = OFF");
    sqlite.pragma("foreign_keys = OFF");
    sqlite.pragma("cache_size = -64000");
    const of = (type: SchemaEntry["type"]) => entries.filter((e) => e.type === type);
    for (const e of of("table")) {
      sqlite.exec(e.sql);
      const def = tableDef(sqlite, e);
      const types = from.columnTypes(e.name);
      const missing = def.columns.filter((c) => !types.has(c.name)).map((c) => c.name);
      if (missing.length) throw new Error(`The table “${e.name}” has no ${missing.join(", ")} in PostgreSQL — nothing was moved.`);
      const own = def.columns.map((c) => ({ name: c.name, type: pgTypeOf(types.get(c.name)!) }));
      const cols = def.fts || (def.rowid === ROWID && hasRowid(sqlite, e.name)) ? [{ name: def.rowid, type: "bigint" as ColType }, ...own] : own;
      const names = cols.map((c) => (c.name === ROWID ? "rowid" : quoted(c.name))).join(", ");
      const put = sqlite.prepare(`insert into ${quoted(e.name)} (${names}) values (${cols.map(() => "?").join(", ")})`);
      const sum = new Checksum();
      sqlite.transaction(() => {
        for (const row of readPg(from, e.name, cols, def.rowid)) {
          put.run(row.map((v, i) => sqliteValue(v, cols[i].type)));
          sum.add(row.map((v, i) => fromPg(v, cols[i].type)));
        }
      })();
      report.tables.push({ name: e.name, rows: sum.rows });
      report.rows += sum.rows;
      if (sum.rows) {
        const back = new Checksum();
        const read = sqlite.prepare(`select ${names} from ${quoted(e.name)}`).raw().safeIntegers();
        for (const row of read.iterate() as Iterable<unknown[]>) back.add(row.map((v, i) => canonical(v, cols[i].type)));
        if (back.value !== sum.value) throw new Error(`The table “${e.name}” didn't arrive as it was (${sum.value} → ${back.value}) — nothing was moved.`);
      }
      if (/\bautoincrement\b/i.test(e.sql) && !def.fts) {
        const seq = Number(ask(from, `SELECT coalesce(pg_sequence_last_value(pg_get_serial_sequence('${quoted(from.schema)}.${quoted(e.name)}', '${def.rowid}')::regclass), 0)`)[0]?.[0] ?? 0);
        sqlite.prepare("delete from sqlite_sequence where name = ?").run(e.name);
        if (seq) sqlite.prepare("insert into sqlite_sequence (name, seq) values (?, ?)").run(e.name, seq);
      }
      if (sum.rows >= 1000) opts.progress?.(`${e.name}: ${number(sum.rows)} rows`);
    }
    for (const type of ["view", "index", "trigger"] as const) {
      for (const e of of(type)) sqlite.exec(e.sql);
    }
    const broken = (sqlite.pragma("foreign_key_check") as unknown[]).length;
    if (broken) notes.push(`${number(broken)} rows point to ones that are gone`);
    const ok = sqlite.pragma("quick_check", { simple: true });
    if (ok !== "ok") throw new Error(`The new SQLite file is damaged (${String(ok)}) — nothing was moved.`);
    sqlite.pragma("journal_mode = WAL");
    sqlite.close();
    to = null;
    ask(from, "COMMIT");
  } catch (e) {
    to?.close();
    for (const f of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) fs.rmSync(f, { force: true });
    if (from.inTransaction) from.rollback();
    throw e;
  }
  report.seconds = (Date.now() - started) / 1000;
  return report;
}

const pgTypeOf = (t: string): ColType => (t === "bigint" || t === "double precision" || t === "bytea" ? t : "text");
function sqliteValue(v: string | null, type: ColType): string | number | bigint | Buffer | null {
  if (v === null) return null;
  if (type === "bigint") return BigInt(v);
  if (type === "double precision") return Number(v);
  if (type === "bytea") return Buffer.from(v.slice(2), "hex");
  return v;
}

/** An account's schema put aside under another name (its data as they were) — older ones put aside the same way are removed. */
export function setAside(pg: PgDatabase, why: "old" | "deleted"): string | null {
  const there = ask(pg, `SELECT 1 FROM pg_namespace WHERE nspname = '${pg.schema}'`).length > 0;
  if (!there) return null;
  const to = `${pg.schema}_${why}_${new Date().toISOString().slice(0, 19).replace(/\D/g, "")}`;
  if (why === "old") for (const [name] of ask(pg, `SELECT nspname FROM pg_namespace WHERE nspname ~ '^${pg.schema}_old_[0-9]{14}$'`)) ask(pg, `DROP SCHEMA ${quoted(name!)} CASCADE`);
  ask(pg, `ALTER SCHEMA ${quoted(pg.schema)} RENAME TO ${quoted(to)}`);
  pg.forgetTables();
  return to;
}

export { pgType };
