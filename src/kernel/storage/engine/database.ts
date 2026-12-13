import crypto from "node:crypto";
import SQLite from "better-sqlite3";
import { COMPAT_SQL, COMPAT_VERSION } from "@/kernel/storage/engine/compat-sql";
import { changeOf, shadowOf, type SchemaEntry } from "@/kernel/storage/engine/ddl";
import { guestProblem, quoted, ROWID, splitStatements, SQL_SCHEMA, tokenize, translate, type Catalog, type TableInfo, type Translated } from "@/kernel/storage/engine/dialect";
import { OID, PgError, rowTexts, rowValues, SyncConnection, type Field, type Param, type PgConfig, type Reply } from "@/kernel/storage/engine/wire";

/**
 * An account's database in PostgreSQL, used just as one in SQLite is: the same methods as better-sqlite3's `Database` (prepare, exec,
 * transaction, pragma …), synchronous as it is, with SQLite's SQL (dialect.ts translates it). So Zeff, its plugins and everything kept in
 * people's accounts run on either without knowing which. Each account is a schema of its own in the one database.
 *
 * Two things keep it quick although every question goes to another process:
 *  - `create table if not exists …` (the stores say it before every read) asks nothing where the table is known to be there;
 *  - the same question asked again before this process does anything else (one tick) is answered from the last answer, unless something was
 *    written in between: the stores ask for the same settings dozens of times while a page is drawn.
 */

export type PgTarget = PgConfig & { /** The account's schema. */ schema: string };

/** Tables of its own, in each account's schema (SQLite's catalog, for the way back). */
export const SCHEMA_TABLE = "_zeff_schema";
/** Advisory locks: which kind (the schema's hash is the other half). */
const LOCK_WRITE = 0x7a0001;
const LOCK_SETUP = 0x7a0002;
const CACHED_BYTES = 4 * 1024 * 1024;
const CACHED_MS = 500;

const literal = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** What a connection starts with. */
export function sessionSql(schema: string): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return [
    `SET search_path TO ${quoted(schema)}, ${SQL_SCHEMA}, public`,
    "SET client_min_messages TO warning",
    // As Zeff's SQLite (synchronous = NORMAL): after a power cut the last moments may be missing — never anything broken. Each write
    // would otherwise wait for the disk, with the whole server waiting behind it.
    `SET synchronous_commit TO ${process.env.ZEFF_PG_SYNC_COMMIT === "on" ? "on" : "off"}`,
    `SET TimeZone TO ${literal(zone)}`,
    "SET lock_timeout TO '30s'",
    "SET statement_timeout TO '5min'",
    "SET idle_in_transaction_session_timeout TO '15min'",
    "SET work_mem TO '32MB'",
    "SET jit TO off",
    "SET application_name TO 'zeff'",
  ].join("; ");
}

type Cached = { rows: Buffer[]; fields: Field[] };

export class PgDatabase {
  readonly name: string;
  readonly open = true;
  readonly memory = false;
  readonly readonly = false;
  readonly conn: SyncConnection;
  readonly schema: string;
  /** What was inserted last (its rowid). */
  lastRowid = 0;
  private tablesByName: Map<string, PgTable> | null = null;
  private indexes = new Set<string>();
  private loadedAt = 0;
  private translated = new Map<string, Translated>();
  private ticks: Map<string, Cached> | null = null;
  private ticksSince = 0;
  /** Statements that make tables which are there: nothing to do. */
  private satisfied = new Set<string>();
  private outerSavepoint: string | null = null;
  private savepoints = 0;

  constructor(target: PgTarget) {
    this.schema = target.schema;
    this.name = `postgres:${target.host}:${target.port}/${target.database}/${target.schema}`;
    this.conn = new SyncConnection(target, sessionSql(target.schema));
  }

  // ── better-sqlite3's methods ─────────────────────────────────────────────────────────────────────────────────────────────────

  get inTransaction(): boolean {
    return this.conn.inTransaction;
  }

  prepare(sql: string): PgStatement {
    return new PgStatement(this, sql);
  }

  exec(sql: string): this {
    if (this.satisfied.has(sql)) return this;
    const all = splitStatements(sql);
    if (all.length === 1) return void this.command(sql), this;
    for (const s of all) this.command(s);
    if (all.every((s) => this.satisfied.has(s))) this.satisfied.add(sql);
    return this;
  }

  /** The pragmas Zeff asks for; a setting of SQLite's is nothing to PostgreSQL. */
  pragma(sql: string, opts: { simple?: boolean } = {}): unknown {
    const rows = this.pragmaRows(sql);
    return opts.simple ? (rows[0] ? Object.values(rows[0])[0] : undefined) : rows;
  }

  transaction<F extends (...args: never[]) => unknown>(fn: F): F & Record<"default" | "deferred" | "immediate" | "exclusive", F> {
    const run = (self: unknown, args: never[]): unknown => {
      if (this.inTransaction) {
        const name = `zeff_t${++this.savepoints}`;
        this.simple(`SAVEPOINT ${name}`);
        try {
          const r = fn.apply(self, args);
          this.simple(`RELEASE SAVEPOINT ${name}`);
          return r;
        } catch (e) {
          if (this.inTransaction) this.simple(`ROLLBACK TO SAVEPOINT ${name}; RELEASE SAVEPOINT ${name}`);
          throw e;
        }
      }
      this.begin();
      try {
        const r = fn.apply(self, args);
        if (r && typeof (r as { then?: unknown }).then === "function") throw new TypeError("Transaction function cannot return a promise");
        this.commit();
        return r;
      } catch (e) {
        if (this.inTransaction) this.rollback();
        throw e;
      }
    };
    const wrapped = function (this: unknown, ...args: never[]) {
      return run(this, args);
    } as unknown as F & Record<"default" | "deferred" | "immediate" | "exclusive", F>;
    for (const k of ["default", "deferred", "immediate", "exclusive"] as const) wrapped[k] = wrapped;
    return wrapped;
  }

  close(): this {
    this.conn.close();
    return this;
  }

  /** A row as texts. */
  texts(row: Buffer): (string | null)[] {
    return rowTexts(row);
  }

  // ── statements ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  translate(sql: string): Translated {
    let t = this.translated.get(sql);
    if (!t) {
      t = translate(sql, this.catalog);
      if (this.translated.size > 3000) this.translated.clear();
      this.translated.set(sql, t);
    }
    return t;
  }

  /** A statement run with its values: its rows, and what it did. */
  query(sql: string, t: Translated, params: readonly Param[], maxRows = 0): { rows: Buffer[]; fields: Field[]; tags: string[] } {
    const read = t.kind === "read";
    const key = read && !/\b(random|nextval|setval|pg_\w+)\s*\(/i.test(t.sql) ? this.tickKey(t.sql, params, maxRows) : null;
    if (this.ticks && Date.now() - this.ticksSince > CACHED_MS) this.ticks = null;
    const hit = key ? this.ticks?.get(key) : undefined;
    if (hit) return { ...hit, tags: [] };
    if (!read) this.ticks = null;
    const r = this.runLoose(sql, t, params, maxRows);
    const out = { rows: r.reply.rows, fields: r.fields ?? [], tags: r.reply.tags };
    if (key && out.rows.length < 5000) this.keep(key, out);
    return out;
  }

  private tickKey(sql: string, params: readonly Param[], maxRows: number): string | null {
    let key = `${maxRows}|${sql}`;
    for (const p of params) {
      if (p instanceof Uint8Array) return null;
      key += `\u0001${typeof p === "string" ? `s${p}` : String(p)}`;
    }
    return key;
  }

  private keep(key: string, r: Cached): void {
    let bytes = 0;
    for (const b of r.rows) if ((bytes += b.length) > CACHED_BYTES) return;
    if (!this.ticks) {
      this.ticks = new Map();
      this.ticksSince = Date.now();
      const mine = this.ticks;
      setImmediate(() => {
        if (this.ticks === mine) this.ticks = null;
      });
    }
    this.ticks.set(key, r);
  }

  /** Run — and once more with what only SQLite lets pass written out (dialect.ts), where PostgreSQL refuses it. */
  private runLoose(sql: string, t: Translated, params: readonly Param[], maxRows: number): { reply: Reply; fields: Field[] | null } {
    try {
      return this.runTyped(t, params, maxRows);
    } catch (e) {
      if (!["42803", "42703", "42P10"].includes((e as { pgCode?: string }).pgCode ?? "") || t.ignoreConflicts) throw e;
      const loose = translate(sql, this.catalog, { loose: true });
      if (loose.sql === t.sql) throw e;
      let r: { reply: Reply; fields: Field[] | null };
      try {
        r = this.runTyped(loose, params, maxRows);
      } catch {
        throw e;
      }
      this.translated.set(sql, loose);
      return r;
    }
  }

  /** Run — and once more where PostgreSQL wants a value's type told, or knows the statement from before its tables changed. */
  private runTyped(t: Translated, params: readonly Param[], maxRows: number): { reply: Reply; fields: Field[] | null } {
    const read = t.kind === "read";
    const oids = typesOf(params);
    try {
      return this.conn.run(t.sql, params, oids, { maxRows, read });
    } catch (e) {
      if (!(e instanceof PgError)) throw e;
      if (e.sqlState === "0A000" || e.sqlState === "26000") {
        this.conn.forget(t.sql, oids);
        return this.mapped(() => this.conn.run(t.sql, params, oids, { maxRows, read }));
      }
      // (PostgreSQL ended the one of two that waited for each other; by itself it may simply be asked again)
      if (e.sqlState === "40P01" && !this.inTransaction) return this.mapped(() => this.conn.run(t.sql, params, oids, { maxRows, read }));
      const told = e.sqlState === "42P18" ? params.map(typeOf) : e.sqlState === "22P02" && t.kind !== "insert" ? params.map((p) => (typeof p === "string" && !/^\s*[+-]?\d+(\.\d+)?\s*$/.test(p) ? OID.text : 0)) : null;
      if (!told) throw sqliteError(e);
      try {
        return this.conn.run(t.sql, params, told, { maxRows, read });
      } catch {
        throw sqliteError(e);
      }
    }
  }

  private mapped<R>(fn: () => R): R {
    try {
      return fn();
    } catch (e) {
      throw e instanceof PgError ? sqliteError(e) : e;
    }
  }

  simple(sql: string): Reply {
    this.ticks = null;
    const r = this.mapped(() => this.conn.simple(sql));
    if (r.error) throw sqliteError(r.error);
    return r;
  }

  /** A statement without values: one that begins or ends a transaction, that changes tables, or any other. */
  command(sql: string): void {
    const t = this.translate(sql);
    if (t.kind === "tx") return this.control(t.sql);
    if (t.kind === "ddl") return this.ddl(sql);
    if (t.kind === "pragma") return;
    this.query(sql, t, []);
  }

  // ── transactions ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One transaction at a time per account, over all of Zeff's processes — SQLite knows no other, and Zeff's transactions read something and
   * then write what follows from it.
   */
  begin(): void {
    try {
      this.simple(`BEGIN; SELECT pg_advisory_xact_lock(${LOCK_WRITE}, hashtext(${literal(this.schema)}))`);
    } catch (e) {
      if (this.inTransaction) this.rollback(); // (the lock wasn't to be had in time: not half begun)
      throw e;
    }
  }
  commit(): void {
    if (this.conn.endLost()) {
      this.forgetTables();
      throw sqliteError(new PgError("The connection to PostgreSQL was lost in this transaction: it was rolled back.", "08006"));
    }
    this.simple("COMMIT");
  }
  rollback(): void {
    if (!this.conn.endLost()) this.simple("ROLLBACK");
    // (tables made in it are gone again)
    this.forgetTables();
  }

  private control(sql: string): void {
    const [, what, to, name] = /^\s*(begin|commit|rollback|savepoint|release)\b(?:\s+transaction\b)?(\s+to\b)?(?:\s*savepoint\b)?\s*(\S+)?/i.exec(sql) ?? [];
    switch (what?.toLowerCase()) {
      case "begin":
        return this.begin();
      case "commit":
        return this.commit();
      case "rollback":
        if (!to) return this.inTransaction ? this.rollback() : undefined;
        this.simple(`ROLLBACK TO SAVEPOINT ${name}`);
        return this.forgetTables();
      case "savepoint":
        // (outside of a transaction, SQLite's savepoint begins one)
        if (!this.inTransaction) {
          this.begin();
          this.outerSavepoint = name!;
        }
        return void this.simple(`SAVEPOINT ${name}`);
      case "release":
        this.simple(`RELEASE SAVEPOINT ${name}`);
        if (this.outerSavepoint === name) {
          this.outerSavepoint = null;
          this.commit();
        }
        return;
    }
  }

  // ── tables ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  readonly catalog: Catalog = {
    table: (name) => this.table(name),
  };

  /** A table by its name (lower case or as it is written); looked for again when it isn't known — another process may have made it. */
  table(name: string): PgTable | undefined {
    const known = this.tables();
    const hit = known.get(name) ?? known.get(name.toLowerCase());
    if (hit || Date.now() - this.loadedAt < 5000) return hit;
    const again = this.load();
    return again.get(name) ?? again.get(name.toLowerCase());
  }
  /** A table's columns and their types in PostgreSQL. */
  columnTypes(name: string): Map<string, string> {
    return new Map([...(this.table(name)?.types ?? [])].map(([c, x]) => [c, x.type]));
  }

  private tables(): Map<string, PgTable> {
    return this.tablesByName ?? this.load();
  }

  private load(): Map<string, PgTable> {
    const r = this.mapped(() =>
      this.conn.run(
        `SELECT c.relname, a.attname, a.attnotnull, coalesce(array_position(i.indkey::int[], a.attnum::int) + 1, 0), a.attidentity::text, format_type(a.atttypid, a.atttypmod), pg_get_expr(d.adbin, d.adrelid)
         FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         LEFT JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
         WHERE c.relnamespace = $1::regnamespace AND c.relkind = 'r' ORDER BY c.oid, a.attnum`,
        [quoted(this.schema)],
        [],
        { read: true },
      ),
    );
    const out = new Map<string, PgTable>();
    const pks = new Map<string, [number, string][]>();
    for (const row of r.reply.rows) {
      const [table, col, notNull, pk, identity, type, dflt] = rowValues(row, r.fields!) as [string, string, number, number, string, string, string | null];
      let t = out.get(table);
      if (!t) out.set(table, (t = { name: table, columns: new Map(), rowid: null, pk: [], fts: null, types: new Map() }));
      if (col === "_fts") {
        t.fts = [...t.columns.keys()].filter((c) => c !== "rowid");
        continue;
      }
      t.columns.set(col, { notNull: notNull === 1, int: type === "bigint" });
      t.types.set(col, { type, dflt });
      if (pk) pks.set(table, [...(pks.get(table) ?? []), [pk, col]]);
      if (identity) t.rowid = col;
    }
    for (const [table, cols] of pks) out.get(table)!.pk = cols.sort((a, b) => a[0] - b[0]).map((c) => c[1]);
    const idx = this.mapped(() => this.conn.run("SELECT relname FROM pg_class WHERE relnamespace = $1::regnamespace AND relkind = 'i' UNION ALL SELECT tgname FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid WHERE t.relnamespace = $1::regnamespace AND NOT tgisinternal", [quoted(this.schema)], [], { read: true }));
    this.indexes = new Set(idx.reply.rows.map((row) => rowValues(row, idx.fields!)[0] as string));
    this.loadedAt = Date.now();
    const same = this.tablesByName && JSON.stringify([...this.tablesByName].map(([n, t]) => [n, ...t.columns.keys()])) === JSON.stringify([...out].map(([n, t]) => [n, ...t.columns.keys()]));
    if (!same) this.forgetTables();
    this.tablesByName = out;
    return out;
  }

  forgetTables(): void {
    this.tablesByName = null;
    this.translated.clear();
    this.satisfied.clear();
    this.ticks = null;
  }

  /** `create …`, `alter …`, `drop …`: SQLite's statement, as a change of PostgreSQL's tables. */
  ddl(sql: string): void {
    if (this.satisfied.has(sql)) return;
    const k = tokenize(sql);
    const word = (i: number, w: string) => k[i]?.t === "word" && k[i].l === w;
    let i = 1;
    while (["unique", "virtual", "temp", "temporary"].some((w) => word(i, w))) i++;
    const what = k[i]?.l;
    const ifNot = word(0, "create") && word(i + 1, "if") && word(i + 2, "not") && word(i + 3, "exists");
    const ifThere = word(0, "drop") && word(i + 1, "if") && word(i + 2, "exists");
    const name = k[i + (ifNot ? 4 : ifThere ? 3 : 1)]?.l ?? "";
    const there = () => (what === "table" ? this.tables().has(name) : (this.tables(), this.indexes.has(name)));
    if (ifNot && there()) return void this.satisfied.add(sql);
    if (ifThere && !there()) return;
    if (word(0, "reindex")) return;
    const within = this.inTransaction;
    this.simple(within ? "SAVEPOINT zeff_d" : "BEGIN");
    const done = () => (within ? void this.simple("RELEASE SAVEPOINT zeff_d") : this.commit());
    try {
      this.simple(`SELECT pg_advisory_xact_lock(${LOCK_SETUP}, hashtext(${literal(this.schema)}))`);
      const before = this.entries();
      // (made by another process meanwhile, as it waited for the lock)
      if (!(ifNot && before.some((e) => e.name === name))) {
        const shadow = shadowOf(before);
        try {
          // (a column another process added since this one looked: Zeff's processes all start with a new version at once)
          const add = /^\s*alter\s+table\s+(["`[]?[\w$]+["`\]]?)\s+add\s+(?:column\s+)?(["`[]?[\w$]+["`\]]?)/i.exec(sql);
          if (add) {
            const [table, column] = add.slice(1).map((x) => x.replace(/^["`[]|["`\]]$/g, ""));
            const now = (shadow.pragma(`table_info(${quoted(table)})`) as { name: string }[]).some((c) => c.name === column);
            if (now && this.tablesByName?.get(table)?.columns.has(column) === false) {
              done();
              return this.forgetTables();
            }
          }
          const change = changeOf(shadow, before, sql);
          for (const s of change.statements) this.simple(s);
          for (const s of change.attempts) this.attempt(s);
          for (const n of change.removed) this.conn.run(`DELETE FROM ${SCHEMA_TABLE} WHERE name = $1`, [n], []);
          for (const e of change.added) this.keepEntry(e);
        } finally {
          shadow.close();
        }
      }
      done();
    } catch (e) {
      if (within) this.attempt("ROLLBACK TO SAVEPOINT zeff_d; RELEASE SAVEPOINT zeff_d", false);
      else if (this.inTransaction) this.rollback();
      this.forgetTables();
      throw e instanceof PgError ? sqliteError(e) : e;
    }
    this.forgetTables();
  }

  /** A statement that may fail, with nothing else undone. */
  attempt(sql: string, guarded = this.inTransaction): boolean {
    if (guarded) this.simple("SAVEPOINT zeff_a");
    try {
      this.simple(sql);
      if (guarded) this.simple("RELEASE SAVEPOINT zeff_a");
      return true;
    } catch {
      if (guarded) this.simple("ROLLBACK TO SAVEPOINT zeff_a; RELEASE SAVEPOINT zeff_a");
      return false;
    }
  }

  /** The account's tables as SQLite describes them. */
  entries(): SchemaEntry[] {
    const r = this.mapped(() => this.conn.run(`SELECT type, name, tbl, sql FROM ${quoted(this.schema)}.${SCHEMA_TABLE} ORDER BY n`, [], [], { read: true }));
    return r.reply.rows.map((row) => {
      const [type, name, tbl, sql] = rowValues(row, r.fields!) as string[];
      return { type: type as SchemaEntry["type"], name, tbl, sql };
    });
  }

  keepEntry(e: SchemaEntry): void {
    this.conn.run(`INSERT INTO ${SCHEMA_TABLE} (type, name, tbl, sql) VALUES ($1, $2, $3, $4) ON CONFLICT (name) DO UPDATE SET type = excluded.type, tbl = excluded.tbl, sql = excluded.sql`, [e.type, e.name, e.tbl, e.sql], []);
  }

  pragmaRows(sql: string): Record<string, unknown>[] {
    const m = /^\s*(?:pragma\s+)?(?:\w+\.)?(\w+)\s*(?:\(\s*["'`[]?([^"'`\])]*)["'`\]]?\s*\)|=\s*(.+))?/i.exec(sql);
    const name = m?.[1].toLowerCase();
    if (name === "table_info" || name === "table_xinfo") {
      const t = this.table(m![2].trim());
      if (!t) return [];
      return [...t.columns].filter(([c]) => c !== ROWID).map(([c, x], cid) => ({ cid, name: c, type: sqliteType(t.types.get(c)?.type), notnull: x.notNull && !t.pk.includes(c) ? 1 : 0, dflt_value: t.types.get(c)?.dflt ?? null, pk: t.pk.indexOf(c) + 1 }));
    }
    if (name === "quick_check" || name === "integrity_check") return [{ [name]: "ok" }];
    if (name === "journal_mode") return [{ journal_mode: "wal" }];
    if (name === "foreign_keys") return [{ foreign_keys: 1 }];
    return [];
  }

  // ── somebody else's SQL ──────────────────────────────────────────────────────────────────────────────────────────────────────

  private guests = new Set<string>();
  /** What has to wait until this connection is itself again. */
  private later: (() => void)[] | null = null;

  /**
   * SQL that isn't Zeff's own (a plugin's, a flow's): `fn` runs these statements as a role of the database that can read and write only these
   * tables — PostgreSQL itself refuses the rest, however it is asked for.
   */
  guest<R>(may: { read: string[]; write?: string[] }, statements: string[], fn: () => R): R {
    for (const sql of statements) {
      const problem = guestProblem(sql);
      if (problem) throw new Error(problem);
    }
    const write = [...new Set(may.write ?? [])].sort();
    const read = [...new Set(may.read)].filter((t) => !write.includes(t)).sort();
    const role = `zeff_g_${crypto.createHash("sha1").update(JSON.stringify([this.name, read, write])).digest("hex").slice(0, 20)}`;
    for (let attempt = 0; ; attempt++) {
      if (!this.guests.has(role)) this.makeGuest(role, read, write);
      try {
        return this.asRole(role, fn);
      } catch (e) {
        // (a table made since, the role gone with a transaction that was rolled back)
        if (attempt > 0 || !["42501", "22023", "42704"].includes((e as { pgCode?: string }).pgCode ?? "")) throw e;
        this.guests.delete(role);
      }
    }
  }

  private makeGuest(role: string, read: string[], write: string[]): void {
    const known = this.load();
    const list = (names: string[]) => names.filter((n) => known.has(n)).map((n) => `${quoted(this.schema)}.${quoted(n)}`).join(", ");
    const [r, w] = [list(read), list(write)];
    this.transaction(() => {
      this.simple(`SELECT pg_advisory_xact_lock(${LOCK_SETUP}, 1)`);
      const there = rowValues(this.simple(`SELECT count(*) FROM pg_roles WHERE rolname = '${role}'`).rows[0], [{ name: "n", oid: OID.int8 }])[0];
      if (!there) this.simple(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOINHERIT`);
      this.simple([`GRANT USAGE ON SCHEMA ${quoted(this.schema)}, ${SQL_SCHEMA} TO ${role}`, ...(r ? [`GRANT SELECT ON ${r} TO ${role}`] : []), ...(w ? [`GRANT SELECT, INSERT, UPDATE, DELETE ON ${w} TO ${role}`] : [])].join("; "));
    })();
    this.guests.add(role);
  }

  private asRole<R>(role: string, fn: () => R): R {
    const within = this.inTransaction;
    const later: (() => void)[] = [];
    this.simple(within ? "SAVEPOINT zeff_g" : "BEGIN");
    const before = this.later;
    try {
      this.simple(`SET LOCAL ROLE ${role}; SET LOCAL statement_timeout TO '60s'`);
      this.later = later;
      const r = fn();
      this.later = before;
      this.simple("SET LOCAL ROLE NONE; SET LOCAL statement_timeout TO '5min'");
      for (const f of later) f();
      if (within) this.simple("RELEASE SAVEPOINT zeff_g");
      else this.commit();
      return r;
    } catch (e) {
      this.later = before;
      if (within) this.attempt("ROLLBACK TO SAVEPOINT zeff_g; RELEASE SAVEPOINT zeff_g", false);
      else if (this.inTransaction) this.rollback();
      throw e;
    }
  }

  /** The counter of a table's ids put after one that was given by hand. */
  follow(table: string, column: string, id: number): void {
    if (this.later) return void this.later.push(() => this.followNow(table, column, id));
    this.followNow(table, column, id);
  }
  private followNow(table: string, column: string, id: number): void {
    this.conn.run(`SELECT ${SQL_SCHEMA}.follow($1, $2, $3::bigint)`, [`${quoted(this.schema)}.${quoted(table)}`, column, id], []);
  }
}

/** The account's database as PostgreSQL's — null where it is a SQLite file. (Not `instanceof`: the server's bundles each have this class.) */
export const asPostgres = (db: unknown): PgDatabase | null => (typeof (db as PgDatabase).guest === "function" ? (db as PgDatabase) : null);

type PgTable = TableInfo & { types: Map<string, { type: string; dflt: string | null }> };
const sqliteType = (t: string | undefined): string => (t === "bigint" ? "INTEGER" : t === "double precision" ? "REAL" : t === "bytea" ? "BLOB" : "TEXT");

/** The types a statement is told: only a number that is no whole one (PostgreSQL would take a value for a whole-number column's otherwise). */
function typesOf(params: readonly Param[]): number[] {
  let any = false;
  const out = params.map((p) => {
    const o = p instanceof Uint8Array ? OID.bytea : typeof p === "number" && !Number.isSafeInteger(p) ? OID.float8 : 0;
    if (o) any = true;
    return o;
  });
  return any ? out : [];
}
const typeOf = (p: Param): number => (p instanceof Uint8Array ? OID.bytea : typeof p === "number" ? (Number.isSafeInteger(p) ? OID.int8 : OID.float8) : typeof p === "bigint" ? OID.int8 : OID.text);

/** PostgreSQL's error as SQLite would have put it (code that looks at one knows those). */
export function sqliteError(e: PgError): Error {
  const make = (message: string, code: string): Error => Object.assign(new SQLite.SqliteError(message, code), { cause: e, pgCode: e.sqlState });
  const cols = /^Key \(([^)]*)\)/.exec(e.detail ?? "")?.[1].split(", ").map((c) => `${e.table}.${c.replaceAll('"', "")}`);
  switch (e.sqlState) {
    case "23505":
      return make(`UNIQUE constraint failed: ${cols?.join(", ") ?? e.constraint ?? ""}`, "SQLITE_CONSTRAINT_UNIQUE");
    case "23503":
      return make("FOREIGN KEY constraint failed", "SQLITE_CONSTRAINT_FOREIGNKEY");
    case "23502":
      return make(`NOT NULL constraint failed: ${e.table}.${e.column}`, "SQLITE_CONSTRAINT_NOTNULL");
    case "23514":
      return make(`CHECK constraint failed: ${e.constraint}`, "SQLITE_CONSTRAINT_CHECK");
    case "42P01":
      return make(`no such table: ${/"([^"]+)"/.exec(e.message)?.[1] ?? ""}`, "SQLITE_ERROR");
    case "42703":
      return make(`no such column: ${/column "?([^"\s]+)"?/.exec(e.message)?.[1] ?? ""}`, "SQLITE_ERROR");
    case "42501":
      return make(`This statement reads or writes something it may not: ${e.message}`, "SQLITE_PERM");
    case "42701":
      return make(`duplicate column name: ${/column "([^"]+)"/.exec(e.message)?.[1] ?? ""}`, "SQLITE_ERROR");
    case "55P03":
    case "57014":
    case "40P01":
    case "40001":
      return make(`database is locked (${e.message})`, "SQLITE_BUSY");
  }
  return make(e.message, e.sqlState.startsWith("08") ? "SQLITE_IOERR" : "SQLITE_ERROR");
}

/** A statement, as better-sqlite3 has it. */
export class PgStatement {
  private asArrays = false;
  private single = false;
  private bound: unknown[] | null = null;

  constructor(
    readonly database: PgDatabase,
    readonly source: string,
  ) {}

  private get t(): Translated {
    return this.database.translate(this.source);
  }
  /** Whether it gives rows. */
  get reader(): boolean {
    return this.t.rows;
  }
  get readonly(): boolean {
    return this.t.kind === "read" || this.t.kind === "pragma";
  }
  get busy(): boolean {
    return false;
  }

  raw(on = true): this {
    this.asArrays = on;
    return this;
  }
  pluck(on = true): this {
    this.single = on;
    return this;
  }
  expand(): this {
    return this;
  }
  safeIntegers(): this {
    return this;
  }
  bind(...args: unknown[]): this {
    this.bound = args;
    return this;
  }
  columns(): { name: string; column: string | null; table: string | null; database: string | null; type: string | null }[] {
    const { fields } = this.database.conn.describe(this.t.sql);
    return (fields ?? []).filter((f) => !this.hidden(f)).map((f) => ({ name: f.name, column: f.name, table: null, database: null, type: null }));
  }

  /** A column of ours that a `select *` brings along. */
  private hidden(f: Field): boolean {
    return f.name === "_fts" || (f.name === ROWID && this.source.includes("*"));
  }

  private params(args: unknown[]): Param[] {
    const t = this.t;
    const given = args.length ? args : (this.bound ?? []);
    const flat: Param[] = [];
    let named: Record<string, unknown> | null = null;
    for (const a of given) {
      if (Array.isArray(a)) for (const v of a) flat.push(value(v));
      else if (a !== null && typeof a === "object" && !(a instanceof Uint8Array)) named = a as Record<string, unknown>;
      else flat.push(value(a));
    }
    if (t.names) {
      return t.names.map((n) => {
        if (!named || !(n in named)) throw new RangeError(`Missing named parameter "${n}"`);
        return value(named[n]);
      });
    }
    if (named && !flat.length && t.params) throw new TypeError("SQLite3 can only bind numbers, strings, bigints, buffers, and null");
    if (flat.length < t.params) throw new RangeError("Too few parameter values were provided");
    if (flat.length > t.params) throw new RangeError("Too many parameter values were provided");
    return flat;
  }

  private rows(args: unknown[], maxRows = 0): unknown[] {
    const t = this.t;
    if (t.kind === "pragma") return this.shape(this.database.pragmaRows(this.source));
    if (!t.rows) throw new TypeError("This statement does not return data. Use run() instead");
    const { rows, fields } = this.database.query(this.source, t, this.params(args), maxRows);
    const keep = fields.flatMap((f, i) => (this.hidden(f) ? [] : [i]));
    const names = fields.map((f) => f.name);
    return rows.map((r) => {
      const v = rowValues(r, fields);
      if (this.single) return v[keep[0]];
      if (this.asArrays) return keep.length === v.length ? v : keep.map((i) => v[i]);
      const o: Record<string, unknown> = {};
      for (const i of keep) o[names[i]] = v[i];
      return o;
    });
  }
  private shape(rows: Record<string, unknown>[]): unknown[] {
    return this.asArrays ? rows.map((r) => Object.values(r)) : this.single ? rows.map((r) => Object.values(r)[0]) : rows;
  }

  all(...args: unknown[]): unknown[] {
    return this.rows(args);
  }
  get(...args: unknown[]): unknown {
    // (one that writes and gives back what it wrote runs to its end)
    return this.rows(args, this.t.kind === "read" ? 1 : 0)[0];
  }
  *iterate(...args: unknown[]): IterableIterator<unknown> {
    yield* this.rows(args);
  }

  run(...args: unknown[]): { changes: number; lastInsertRowid: number } {
    const db = this.database;
    const t = this.t;
    if (t.kind === "tx" || t.kind === "ddl" || t.kind === "pragma") {
      db.command(this.source);
      return { changes: 0, lastInsertRowid: db.lastRowid };
    }
    const params = this.params(args);
    if (t.ignoreConflicts) return { changes: this.rowByRow(t.ignoreConflicts, params), lastInsertRowid: db.lastRowid };
    const r = db.query(this.source, t, params);
    if (t.returnsRowid && r.rows.length) {
      db.lastRowid = rowValues(r.rows[r.rows.length - 1], r.fields)[0] as number;
      if (t.explicitRowid) db.follow(t.table!, r.fields[0].name, Math.max(...r.rows.map((row) => rowValues(row, r.fields)[0] as number)));
    }
    return { changes: Number(/(\d+)$/.exec(r.tags[r.tags.length - 1] ?? "")?.[1] ?? 0), lastInsertRowid: db.lastRowid };
  }

  /** `update or ignore`: each row for itself — one that can't be changed stays. */
  private rowByRow(x: NonNullable<Translated["ignoreConflicts"]>, params: Param[]): number {
    const db = this.database;
    let changes = 0;
    db.transaction(() => {
      const found = db.query(this.source, { sql: x.select, kind: "read", names: null, params: x.selectParams.length, rows: true }, x.selectParams.map((n) => params[n - 1]));
      const update: Translated = { sql: x.update, kind: "update", names: null, params: x.updateParams.length + 1, rows: false };
      for (const row of found.rows) {
        try {
          db.query(this.source, update, [...x.updateParams.map((n) => params[n - 1]), rowValues(row, found.fields)[0] as string]);
          changes++;
        } catch (e) {
          if (!/^SQLITE_CONSTRAINT/.test((e as { code?: string }).code ?? "")) throw e;
        }
      }
    })();
    return changes;
  }
}

/** A value as better-sqlite3 takes it. */
function value(v: unknown): Param {
  if (v === undefined) return null;
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "bigint" || v instanceof Uint8Array) return v;
  throw new TypeError("SQLite3 can only bind numbers, strings, bigints, buffers, and null");
}

// ── a database made ready ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Run something while no other process sets up this account's database (Zeff's processes all start at once). */
export function withSetupLock<R>(db: PgDatabase, fn: () => R): R {
  const lock = `${LOCK_SETUP}, hashtext(${literal(db.schema)})`;
  db.simple(`SET lock_timeout TO '15min'; SET statement_timeout TO '15min'; SELECT pg_advisory_lock(${lock}); RESET statement_timeout; RESET lock_timeout; ${sessionSql(db.schema)}`);
  db.forgetTables();
  try {
    return fn();
  } finally {
    if (db.inTransaction) db.rollback();
    db.simple(`SELECT pg_advisory_unlock(${lock})`);
  }
}

/** SQLite's functions in the database (compat-sql.ts) — made, or made anew when Zeff brings newer ones. */
export function ensureCompat(db: PgDatabase): void {
  const version = (): number => {
    const r = db.conn.simple(`SELECT version FROM ${SQL_SCHEMA}.compat`);
    if (r.error) return 0;
    return r.rows[0] ? (rowValues(r.rows[0], r.fields!)[0] as number) : 0;
  };
  if (version() === COMPAT_VERSION) return;
  // (the lock is the whole database's: every account uses the same functions)
  db.simple(`SELECT pg_advisory_lock(${LOCK_SETUP}, 0)`);
  try {
    if (version() !== COMPAT_VERSION) db.simple(`BEGIN; ${COMPAT_SQL}; COMMIT`);
  } catch (e) {
    if (db.inTransaction) db.rollback();
    throw e;
  } finally {
    db.simple(`SELECT pg_advisory_unlock(${LOCK_SETUP}, 0)`);
  }
}

/** Whether the account's schema is there, with tables in it. */
export function hasSchema(db: PgDatabase): boolean {
  const r = db.conn.run("SELECT to_regclass($1) IS NOT NULL", [`${quoted(db.schema)}.${SCHEMA_TABLE}`], [], { read: true });
  return rowValues(r.reply.rows[0], r.fields!)[0] === 1;
}
