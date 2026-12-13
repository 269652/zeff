/**
 * Zeff's SQL is SQLite's — Zeff's own, its plugins', and the statements people's flows keep. This makes PostgreSQL's out of it, statement by
 * statement: the few places where the two differ in writing (`?`, `insert or ignore`, `like`, `is`, quotes), and those where they differ in
 * what comes out (where empty values sort, rows without an order). The functions SQLite has and PostgreSQL doesn't are made in the database
 * (compat-sql.ts, the schema `zeff_sql`). Works on the statement's words, not on a full grammar: what it doesn't know is left as it is.
 * Pure — what it has to know of the tables comes in through `Catalog`.
 */

/** A table as PostgreSQL has it. */
export type TableInfo = {
  name: string;
  /** Its columns, in order. */
  columns: Map<string, { notNull: boolean; /** Whole numbers. */ int?: boolean }>;
  /** The column that is SQLite's rowid: an integer primary key, else the hidden one every other table has (ROWID). */
  rowid: string | null;
  /** The primary key's columns. */
  pk: string[];
  /** A full-text index (SQLite's FTS5): its text columns. */
  fts: string[] | null;
};
export type Catalog = { table(name: string): TableInfo | undefined };

/** The column that stands in for SQLite's rowid in a table without an integer primary key. */
export const ROWID = "_rowid_";
/** The schema with SQLite's functions. */
export const SQL_SCHEMA = "zeff_sql";

export type Translated = {
  sql: string;
  /** For `@name` parameters: their names in order of the numbers; null: `?`. */
  names: string[] | null;
  params: number;
  kind: "read" | "insert" | "update" | "delete" | "ddl" | "tx" | "pragma" | "other";
  /** The table an insert goes into; whether a `returning` of its rowid was added (for lastInsertRowid). */
  table?: string;
  returnsRowid?: boolean;
  /** The insert names the rowid's column itself: its counter has to follow. */
  explicitRowid?: boolean;
  /** `update or ignore`: run row by row — which rows it is about, and how one is changed. */
  ignoreConflicts?: { select: string; selectParams: number[]; update: string; updateParams: number[] };
  /** The statement gives rows (it reads, or has a `returning` of its own). */
  rows: boolean;
};

type T = {
  t: "word" | "qid" | "str" | "num" | "param" | "op" | "blob";
  v: string;
  /** A word in lower case; a quoted name without its quotes. */
  l: string;
  /** What stands before it: a blank, or nothing. */
  pre: string;
  /** Put in before and after it. */
  before: string;
  after: string;
  /** Where it stood. */
  from: number;
  to: number;
  gone?: true;
};

const KEYWORDS = new Set(
  (
    "abort add after all alter analyze and as asc attach autoincrement before begin between by cascade case cast check collate column commit conflict constraint create cross current " +
    "current_date current_time current_timestamp database default deferrable deferred delete desc detach distinct do drop each else end escape except exclude exclusive exists explain fail " +
    "filter first following for foreign from full generated glob group groups having if ignore immediate in index indexed initially inner insert instead intersect into is isnull join " +
    "last left like limit match materialized natural no not nothing notnull null nulls of offset on or order others outer over partition pragma preceding primary raise range " +
    "recursive references regexp reindex release rename replace restrict returning right rollback row rows savepoint select set table temp temporary then ties to transaction trigger " +
    "unbounded union unique update using vacuum values view virtual when where window with without true false"
  ).split(" "),
);
/** Fine as a name in SQLite, not in PostgreSQL. */
const QUOTE = new Set(
  (
    "user any array both leading trailing placing only some symmetric asymmetric analyse authorization binary concurrently freeze lateral localtime localtimestamp overlaps session_user " +
    "current_user current_role similar tablesample variadic verbose fetch grant day hour minute month second year precision varying char character within"
  ).split(" "),
);

const isWordStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c > 127;
const isWord = (c: number) => isWordStart(c) || (c >= 48 && c <= 57) || c === 36;
const OPS = ["->>", "||", "<=", ">=", "<>", "!=", "==", "->", "<<", ">>"];

export function tokenize(sql: string): T[] {
  const out: T[] = [];
  let i = 0;
  let pre = "";
  const push = (t: T["t"], to: number, v: string, l = v) => {
    out.push({ t, v, l, pre, before: "", after: "", from: i, to });
    pre = "";
    i = to;
  };
  /** The end of what is quoted from `i` on (its quote doubled stands for itself). */
  const closing = (quote: string): number => {
    for (let j = i + 1; j < sql.length; j++) {
      if (sql[j] !== quote) continue;
      if (quote !== "]" && sql[j + 1] === quote) j++;
      else return j;
    }
    return sql.length;
  };
  const wordEnd = (from: number): number => {
    let j = from;
    while (j < sql.length && isWord(sql.charCodeAt(j))) j++;
    return j;
  };
  while (i < sql.length) {
    const c = sql[i];
    const code = sql.charCodeAt(i);
    if (code <= 32) {
      while (i < sql.length && sql.charCodeAt(i) <= 32) i++;
      pre = " ";
    } else if (c === "-" && sql[i + 1] === "-") {
      const j = sql.indexOf("\n", i);
      i = j < 0 ? sql.length : j;
      pre = " ";
    } else if (c === "/" && sql[i + 1] === "*") {
      const j = sql.indexOf("*/", i + 2);
      i = j < 0 ? sql.length : j + 2;
      pre = " ";
    } else if (c === "'") {
      const j = closing("'") + 1;
      push("str", j, sql.slice(i, j));
    } else if (c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      const j = closing(close);
      const name = close === "]" ? sql.slice(i + 1, j) : sql.slice(i + 1, j).replaceAll(close + close, close);
      push("qid", j + 1, quoted(name), name);
    } else if ((c === "x" || c === "X") && sql[i + 1] === "'") {
      const j = sql.indexOf("'", i + 2);
      push("blob", j + 1, `'\\x${sql.slice(i + 2, j)}'::bytea`);
    } else if (isWordStart(code)) {
      const j = wordEnd(i);
      const v = sql.slice(i, j);
      push("word", j, v, v.toLowerCase());
    } else if ((code >= 48 && code <= 57) || (c === "." && /\d/.test(sql[i + 1] ?? ""))) {
      const m = /^(?:0x[0-9a-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i.exec(sql.slice(i, i + 64))!;
      push("num", i + m[0].length, m[0]);
    } else if (c === "?") {
      let j = i + 1;
      while (j < sql.length && /\d/.test(sql[j])) j++;
      push("param", j, sql.slice(i, j));
    } else if ((c === "@" || c === ":" || c === "$") && isWordStart(sql.charCodeAt(i + 1))) {
      const j = wordEnd(i + 1);
      push("param", j, sql.slice(i, j));
    } else {
      const op = OPS.find((o) => sql.startsWith(o, i)) ?? c;
      push("op", i + op.length, op);
    }
  }
  return out;
}

/** A script's statements (a `;` inside a trigger's body doesn't end one). */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let start = -1; // where the statement at hand begins
  let words: string[] = [];
  let depth = 0;
  let end = 0;
  for (const x of tokenize(sql)) {
    if (x.t === "op" && x.v === ";" && depth <= 0) {
      if (start >= 0) out.push(sql.slice(start, x.from));
      start = -1;
      words = [];
      continue;
    }
    if (start < 0) start = x.from;
    end = x.to;
    if (x.t !== "word") continue;
    if (words.length < 4) words.push(x.l);
    if (words[0] !== "create" || !words.includes("trigger")) continue;
    if (x.l === "begin" || x.l === "case") depth++;
    else if (x.l === "end") depth--;
  }
  if (start >= 0) out.push(sql.slice(start, end));
  return out;
}

export const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const fn = (name: string) => `${SQL_SCHEMA}.${name}`;

const END_OF_EXPR = new Set(
  (
    "and or then else end when order group limit having union except intersect escape as asc desc on join left inner cross natural where collate is in between like glob returning from " +
    "window nulls offset not match"
  ).split(" "),
);
const END_OF_ORDER = ["limit", "offset", "union", "except", "intersect", "returning", "rows", "range", "groups", "window"];
const DATE_FNS = new Set(["datetime", "date", "time", "julianday", "unixepoch", "strftime"]);
const AGGREGATES = new Set(["count", "sum", "avg", "total", "group_concat", "json_group_array", "json_group_object", "min", "max", "string_agg"]);
const COMPARES = new Set([",", ";", "=", "==", "<", ">", "<=", ">=", "<>", "!="]);

class Statement {
  constructor(
    readonly k: T[],
    readonly cat: Catalog,
  ) {}

  word(i: number, ...w: string[]): boolean {
    const x = this.k[i];
    return x?.t === "word" && w.includes(x.l);
  }
  op(i: number, v: string): boolean {
    const x = this.k[i];
    return x?.t === "op" && x.v === v;
  }
  /** Whether a name stands at i (quoted, or a word that is no keyword). */
  name(i: number): boolean {
    const x = this.k[i];
    return !!x && (x.t === "qid" || (x.t === "word" && !KEYWORDS.has(x.l)));
  }

  /** The `)` of the `(` at i. */
  close(i: number): number {
    for (let j = i, d = 0; j < this.k.length; j++) {
      if (this.op(j, "(")) d++;
      else if (this.op(j, ")") && --d === 0) return j;
    }
    return this.k.length - 1;
  }

  /** The arguments of the call whose `(` is at i: the first and the last word of each. */
  args(i: number): [number, number][] {
    const end = this.close(i);
    if (end === i + 1) return [];
    const out: [number, number][] = [];
    let from = i + 1;
    for (let j = i + 1, d = 0; j <= end; j++) {
      if (j === end || (d === 0 && this.op(j, ","))) {
        out.push([from, j - 1]);
        from = j + 1;
      } else if (this.op(j, "(")) d++;
      else if (this.op(j, ")")) d--;
    }
    return out;
  }

  /** Where the expression that begins at i ends (the index after its last word). */
  exprEnd(i: number): number {
    let d = 0;
    let cases = 0;
    for (let j = i; j < this.k.length; j++) {
      const x = this.k[j];
      if (x.t === "op") {
        if (x.v === "(") d++;
        else if (x.v === ")") {
          if (d-- === 0) return j;
        } else if (d === 0 && COMPARES.has(x.v)) return j;
      } else if (x.t === "word" && d === 0) {
        if (x.l === "case") cases++;
        else if (x.l === "end" && cases) cases--;
        else if (!cases && END_OF_EXPR.has(x.l) && j > i) return j;
      }
    }
    return this.k.length;
  }

  wrap(from: number, to: number, before: string, after: string): void {
    this.k[from].before = before + this.k[from].before;
    this.k[to].after += after;
  }
  drop(i: number): void {
    const x = this.k[i];
    x.gone = true;
    x.v = "";
  }

  text(from = 0, to = this.k.length): string {
    let s = "";
    for (let i = from; i < to; i++) {
      const x = this.k[i];
      s += (x.t === "str" && !x.pre && i > from ? " " : x.pre) + x.before + x.v + x.after;
    }
    return s.trim();
  }

  /** The words of the statement's own level (not in parentheses): called with each index. */
  *top(from = 0): Generator<number> {
    for (let i = from, d = 0; i < this.k.length; i++) {
      if (this.op(i, "(")) d++;
      else if (this.op(i, ")")) d--;
      else if (d === 0) yield i;
    }
  }

  /** Every table named after from / join / into / update, by the name it goes by there. */
  tables(): Map<string, TableInfo> {
    const out = new Map<string, TableInfo>();
    const add = (i: number): number => {
      if (!this.name(i)) return i;
      const x = this.k[i];
      let j = i + 1;
      if (this.word(j, "as")) j++;
      const alias = this.name(j) && !(this.k[j].t === "word" && this.k[j].l === "set") ? this.k[j].l : null;
      const info = this.cat.table(x.l);
      if (info) out.set(alias ?? x.l, info);
      return alias ? j + 1 : i + 1;
    };
    for (let i = 0; i < this.k.length; i++) {
      if (this.word(i, "into", "join")) add(i + 1);
      else if (this.word(i, "update") && !this.word(i - 1, "do")) add(this.word(i + 1, "or") ? i + 3 : i + 1);
      else if (this.word(i, "from")) {
        let j = add(i + 1);
        while (this.op(j, ",")) j = add(j + 1);
      }
    }
    return out;
  }
}

/** PostgreSQL's statement for one of SQLite's. */
/**
 * `loose`: PostgreSQL refused it — with what SQLite lets pass and PostgreSQL doesn't written out (columns beside a `group by`, a column's
 * new name used in `where`, `distinct` in another order).
 */
export function translate(sql: string, cat: Catalog, opts: { inTrigger?: boolean; loose?: boolean } = {}): Translated {
  const s = new Statement(tokenize(sql.replace(/;\s*$/, "")), cat);
  const { k } = s;
  const out: Translated = { sql: "", names: null, params: 0, kind: kindOf(s), rows: false };
  if (out.kind === "tx") return { ...out, sql: s.word(0, "begin") ? "BEGIN" : s.word(0, "end") ? "COMMIT" : s.text() };
  if (out.kind === "pragma") return { ...out, sql: s.text(), rows: true };
  out.rows = out.kind === "read";

  parameters(s, out);
  const tables = s.tables();
  const searching = fullText(s, tables);
  const insert = out.kind === "insert" ? insertInto(s, out, !!opts.inTrigger) : null;
  const rowByRow = out.kind === "update" ? updateOr(s) : null;
  expressions(s, tables);
  if (opts.loose) for (let i = k.length - 1; i >= 0; i--) if (s.word(i, "select")) looseSelect(s, i, tables);
  if (out.kind === "read") rowOrder(s, tables, searching);

  let returning = -1;
  for (const i of s.top()) if (s.word(i, "returning")) returning = i;
  if (returning >= 0) out.rows = true;
  out.sql = s.text();
  if (insert?.conflict) out.sql = returning < 0 ? `${out.sql} ${insert.conflict}` : `${s.text(0, returning)} ${insert.conflict} ${s.text(returning)}`;
  if (insert?.rowid && returning < 0) {
    out.sql += ` RETURNING ${quoted(insert.rowid)}`;
    out.returnsRowid = true;
  }
  if (rowByRow) out.ignoreConflicts = rowByRow();
  return out;
}

function kindOf(s: Statement): Translated["kind"] {
  const first = s.k[0]?.t === "word" ? s.k[0].l : "";
  switch (first) {
    case "select":
    case "values":
      return "read";
    case "with":
      for (const i of s.top(1)) {
        if (s.word(i, "insert", "replace")) return "insert";
        if (s.word(i, "update")) return "update";
        if (s.word(i, "delete")) return "delete";
      }
      return "read";
    case "insert":
    case "replace":
      return "insert";
    case "update":
    case "delete":
    case "pragma":
      return first;
    case "begin":
    case "commit":
    case "end":
    case "rollback":
    case "savepoint":
    case "release":
      return "tx";
    case "create":
    case "alter":
    case "drop":
    case "reindex":
      return "ddl";
  }
  return "other";
}

/** What somebody else's SQL (a plugin's, a flow's) may call: SQLite's functions — none of PostgreSQL's own, which reach files, settings, other roles. */
const GUEST_FNS = new Set(
  (
    "abs coalesce ifnull nullif iif if length lower upper trim ltrim rtrim substr substring instr replace round ceil floor sign printf format char hex unicode quote random " +
    "count sum avg total min max group_concat string_agg json json_extract json_each json_tree json_set json_array json_object json_array_length json_valid json_type json_group_array " +
    "json_group_object datetime date time julianday unixepoch strftime cast row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value nth_value concat concat_ws"
  ).split(" "),
);

/** Why this SQL of somebody else's isn't run (null: it may be) — what it may read and write, the database itself says (PgDatabase.guest). */
export function guestProblem(sql: string): string | null {
  const s = new Statement(tokenize(sql), { table: () => undefined });
  for (let i = 0; i < s.k.length; i++) {
    const x = s.k[i];
    if (x.t === "op" && (x.v === ";" || x.v === "$" || x.v === "\\")) return `“${x.v}” isn't allowed here.`;
    if (!s.op(i + 1, "(") || (x.t !== "word" && x.t !== "qid")) continue;
    if (x.t === "word" && KEYWORDS.has(x.l) && !s.op(i - 1, ".")) continue;
    if (s.word(i - 1, "into") || (s.word(s.close(i + 1) + 1, "as") && s.op(s.close(i + 1) + 2, "("))) continue; // (a table's columns, a `with` table's)
    if (x.t === "qid" || s.op(i - 1, ".") || !GUEST_FNS.has(x.l)) return `The function “${x.l}” isn't one this SQL may use.`;
  }
  return null;
}

function parameters(s: Statement, out: Translated): void {
  let n = 0;
  const names: string[] = [];
  for (const x of s.k) {
    if (x.t !== "param") continue;
    if (x.v === "?") x.v = `$${++n}`;
    else if (x.v[0] === "?") {
      n = Math.max(n, Number(x.v.slice(1)));
      x.v = `$${x.v.slice(1)}`;
    } else {
      const name = x.v.slice(1);
      let at = names.indexOf(name);
      if (at < 0) at = names.push(name) - 1;
      n = Math.max(n, at + 1);
      x.v = `$${at + 1}`;
    }
  }
  out.params = n;
  out.names = names.length ? names : null;
}

/** SQLite's full text search: `table match ?`, bm25(table, weights …), snippet(table, …), the hidden column `rank`. Whether the statement searches. */
function fullText(s: Statement, tables: Map<string, TableInfo>): boolean {
  const { k } = s;
  const indexes = [...tables].filter(([, t]) => t.fts);
  if (!indexes.length) return false;
  let query = "";
  let alias = "";
  let columns: string[] = [];
  for (let i = 1; i < k.length; i++) {
    const hit = s.word(i, "match") && indexes.find(([a]) => a === k[i - 1].l);
    if (!hit) continue;
    alias = hit[0];
    columns = hit[1].fts!;
    const end = s.exprEnd(i + 1);
    query = `${fn("fts_query")}(${s.text(i + 1, end)})`;
    k[i - 1].v = `${quoted(alias)}."_fts"`;
    k[i - 1].t = "op";
    k[i].v = "@@";
    s.wrap(i + 1, end - 1, `${fn("fts_query")}(`, ")");
    i = end - 1;
  }
  if (!query) return false;
  // (PostgreSQL's weights stand for the letters D, C, B, A: the first column is A — compat-sql.ts)
  const rank = (weights: string[]) => {
    const given = [3, 2, 1, 0].map((c) => (weights[c] === undefined ? 1 : Math.max(0, Number(weights[c]) || 0)));
    const most = Math.max(1, ...given); // (PostgreSQL's are 0 to 1: what counts is how they stand to each other)
    const of = given.map((x) => x / most);
    return `(-ts_rank_cd('{${of.join(",")}}'::real[], ${quoted(alias)}."_fts", ${query}))`;
  };
  const put = (i: number, v: string) => {
    for (let j = i + 1, end = s.close(i + 1); j <= end; j++) s.drop(j);
    k[i].v = v;
    k[i].t = "op";
  };
  for (let i = 0; i < k.length; i++) {
    const texts = () => s.args(i + 1).map(([a, b]) => s.text(a, b + 1));
    if (s.word(i, "bm25") && s.op(i + 1, "(")) put(i, rank(texts().slice(1)));
    else if (s.word(i, "snippet", "highlight") && s.op(i + 1, "(")) {
      const [, col, ...rest] = texts();
      put(i, `${fn(`fts_${k[i].l}`)}(${quoted(alias)}.${quoted(columns[Number(col)] ?? columns[0])}, ${[query, ...rest].join(", ")})`);
    } else if (s.word(i, "rank") && !s.op(i - 1, ".") && !s.word(i - 1, "as") && s.op(i + 1, "(") === false) {
      k[i].v = rank([]);
      k[i].t = "op";
    }
  }
  return true;
}

function insertInto(s: Statement, out: Translated, inTrigger: boolean): { conflict: string | null; rowid: string | null } {
  const { k, cat } = s;
  let i = 0;
  for (const t of s.top()) {
    if (!s.word(t, "insert", "replace")) continue;
    i = t;
    break;
  }
  let or = "";
  if (s.word(i, "replace")) {
    or = "replace";
    k[i].v = "INSERT";
  } else if (s.word(i + 1, "or")) {
    or = k[i + 2].l;
    s.drop(i + 1);
    s.drop(i + 2);
  }
  while (i < k.length && !s.word(i, "into")) i++;
  const name = k[i + 1]?.l ?? "";
  const info = cat.table(name);
  out.table = name;
  let j = i + 2;
  let alias = name;
  if (s.word(j, "as")) {
    alias = k[j + 1].l;
    j += 2;
  }
  let cols: string[] | null = null;
  if (s.op(j, "(")) {
    cols = s.args(j).map(([a]) => k[a].l);
    j = s.close(j) + 1;
  }
  const rowid = info?.fts ? "rowid" : info?.rowid && info.rowid !== ROWID ? info.rowid : null;
  // An id given as null: the counter's next one. An id given: the counter follows (database.ts).
  if (rowid && info) {
    const all = cols ?? [...info.columns.keys()];
    const at = all.indexOf(rowid);
    if (at >= 0 && s.word(j, "values")) {
      for (let v = j + 1; s.op(v, "("); v = s.close(v) + 2) {
        const arg = s.args(v)[at];
        if (arg && arg[0] === arg[1] && s.word(arg[0], "null")) k[arg[0]].v = "DEFAULT";
        else out.explicitRowid = !info.fts;
        if (!s.op(s.close(v) + 1, ",")) break;
      }
    } else if (at >= 0) out.explicitRowid = !info.fts;
  }
  // `on conflict ("t"."id")`: the column by itself
  for (const c of s.top(j)) {
    if (!s.word(c, "conflict") || !s.op(c + 1, "(")) continue;
    for (let x = c + 2, end = s.close(c + 1); x < end; x++) {
      if (!s.op(x, ".")) continue;
      s.drop(x - 1);
      s.drop(x);
    }
  }
  if (info) doUpdate(s, j, info, alias);
  let conflict: string | null = null;
  if (or === "ignore") conflict = "ON CONFLICT DO NOTHING";
  else if (or === "replace" && info) {
    const given = cols ?? [...info.columns.keys()];
    if (info.pk.length && info.pk.every((c) => given.includes(c))) {
      // (replacing a row: what isn't given is as in a new one)
      const set = [...info.columns.keys()].filter((c) => !info.pk.includes(c) && c !== ROWID).map((c) => `${quoted(c)} = ${given.includes(c) ? `excluded.${quoted(c)}` : "DEFAULT"}`);
      conflict = `ON CONFLICT (${info.pk.map(quoted).join(", ")}) DO ${set.length ? `UPDATE SET ${set.join(", ")}` : "NOTHING"}`;
    }
  }
  return { conflict, rowid: inTrigger ? null : rowid };
}

/** `on conflict (…) do update set n = n + 1`: the row that is there goes by the table's name. */
function doUpdate(s: Statement, from: number, info: TableInfo, alias: string): void {
  const { k } = s;
  let x = from;
  while (x < k.length && !(s.word(x, "do") && s.word(x + 1, "update") && s.word(x + 2, "set"))) x++;
  let target = true; // at the start of an assignment: the column it sets
  let d = 0;
  for (x += 3; x < k.length; x++) {
    const tok = k[x];
    if (tok.t === "op") {
      if (tok.v === "(") d++;
      else if (tok.v === ")") d--;
      else if (tok.v === "," && d === 0) target = true;
      else if (tok.v === "=" && d === 0) target = false;
      continue;
    }
    if (s.word(x, "returning")) return;
    if (s.word(x, "where") && d === 0) target = false;
    if (target || !info.columns.has(tok.l) || (tok.t !== "word" && tok.t !== "qid")) continue;
    if (s.op(x - 1, ".") || s.op(x + 1, ".") || s.op(x + 1, "(")) continue;
    tok.before = `${quoted(alias)}.`;
  }
}

/** `update or ignore t set … where …`: the rows, one by one — one that would break a rule stays as it is. */
function updateOr(s: Statement): (() => NonNullable<Translated["ignoreConflicts"]>) | null {
  if (!s.word(1, "or")) return null;
  const how = s.k[2].l;
  s.drop(1);
  s.drop(2);
  if (how !== "ignore" && how !== "replace") return null;
  return () => {
    let where = -1;
    for (const i of s.top(4)) if (s.word(i, "where")) where = i;
    const numbered = (text: string): { text: string; used: number[] } => {
      const used: number[] = [];
      return { text: text.replace(/\$(\d+)/g, (_, n: string) => `$${used.push(Number(n))}`), used };
    };
    const select = numbered(`SELECT ctid::text FROM ${s.text(3, 4)}${where < 0 ? "" : ` ${s.text(where)}`}`);
    const update = numbered(s.text(0, where < 0 ? undefined : where));
    return { select: select.text, selectParams: select.used, update: `${update.text} WHERE ctid = $${update.used.length + 1}::tid`, updateParams: update.used };
  };
}

/** Whether an aggregate function is called at i (not a window function, not SQLite's max(a, b)). */
function aggregate(s: Statement, i: number): boolean {
  if (s.k[i].t !== "word" || !AGGREGATES.has(s.k[i].l) || !s.op(i + 1, "(")) return false;
  if (s.word(i, "min", "max") && s.args(i + 1).length > 1) return false;
  let end = s.close(i + 1);
  if (s.word(end + 1, "filter")) end = s.close(end + 2);
  return !s.word(end + 1, "over");
}

/**
 * Rows asked for without an order: SQLite gives them as they came in (by rowid), PostgreSQL as they lie — and a row that was changed lies
 * elsewhere. A list that says nothing of its order keeps the one it had.
 */
function rowOrder(s: Statement, tables: Map<string, TableInfo>, searching: boolean): void {
  const { k } = s;
  if (!s.word(0, "select") || s.word(1, "distinct") || searching) return;
  let from = -1;
  let limit = -1;
  for (const i of s.top(1)) {
    if (s.word(i, "order", "group", "having", "union", "except", "intersect")) return;
    if (s.word(i, "from") && from < 0) from = i;
    if (s.word(i, "limit") && limit < 0) limit = i;
  }
  if (from < 0 || !s.name(from + 1)) return;
  for (let i = 1; i < from; i++) {
    if (s.op(i, "(") && s.word(i + 1, "select")) i = s.close(i);
    else if (aggregate(s, i)) return;
  }
  const at = s.word(from + 2, "as") ? from + 3 : from + 2;
  const alias = s.name(at) ? k[at].l : k[from + 1].l;
  const info = tables.get(alias);
  if (!info?.rowid || info.fts) return;
  const order = `ORDER BY ${quoted(alias)}.${quoted(info.rowid)}`;
  if (limit >= 0) k[limit].before = `${order} ${k[limit].before}`;
  else k[k.length - 1].after += ` ${order}`;
}

/** What SQLite lets pass in the `select` at i, and PostgreSQL doesn't. */
function looseSelect(s: Statement, i: number, tables: Map<string, TableInfo>): void {
  const { k } = s;
  // Its clauses: where each begins.
  const at: Record<string, number> = {};
  let end = k.length;
  for (let j = i + 1, d = 0; j < k.length; j++) {
    if (s.op(j, "(")) d++;
    else if (s.op(j, ")")) {
      if (d-- === 0) {
        end = j;
        break;
      }
    } else if (d === 0 && s.word(j, "union", "except", "intersect")) {
      end = j;
      break;
    } else if (d === 0 && s.word(j, "from", "where", "group", "having", "order", "limit", "window")) at[k[j].l] ??= j;
  }
  if (at.from === undefined) return;
  const until = (from: number) => Math.min(end, ...Object.values(at).filter((x) => x > from));
  const split = (from: number, to: number): [number, number][] => {
    const out: [number, number][] = [];
    let start = from;
    for (let j = from, d = 0; j <= to; j++) {
      if (j === to || (d === 0 && s.op(j, ","))) {
        if (j > start) out.push([start, j - 1]);
        start = j + 1;
      } else if (s.op(j, "(")) d++;
      else if (s.op(j, ")")) d--;
    }
    return out;
  };
  const plainText = (a: number, b: number) => k.slice(a, b + 1).map((x) => x.l).join(" ").toLowerCase();
  const isName = (j: number) => s.name(j) && !k[j].gone && !s.op(j + 1, "(");
  const distinct = s.word(i + 1, "distinct");
  const items = split(distinct ? i + 2 : i + 1, at.from).map(([a, b]) => {
    let alias: string | null = null;
    let to = b;
    if (b - a >= 2 && s.word(b - 1, "as")) {
      alias = k[b].l;
      to = b - 2;
    } else if (b > a && isName(b) && (k[b - 1].t !== "op" || s.op(b - 1, ")")) && !(k[b - 1].t === "word" && KEYWORDS.has(k[b - 1].l) && k[b - 1].l !== "end")) {
      alias = k[b].l;
      to = b - 1;
    }
    return { a, b: to, alias, text: plainText(a, to) };
  });
  const groups = at.group === undefined ? [] : split(at.group + 2, until(at.group)).map(([a, b]) => ({ a, b, text: plainText(a, b) }));
  const grouped = groups.length > 0 || items.some((x) => k.slice(x.a, x.b + 1).some((_, n) => aggregate(s, x.a + n)));

  /** Every column named in a range by itself — not in an aggregate, not in a select of its own. */
  const columns = function* (a: number, b: number): Generator<[number, number]> {
    for (let j = a; j <= b; j++) {
      if (k[j].gone) continue;
      if (aggregate(s, j)) {
        j = s.close(j + 1);
        if (s.word(j + 1, "filter")) j = s.close(j + 2);
      } else if (s.op(j, "(") && s.word(j + 1, "select")) j = s.close(j);
      else if (isName(j)) {
        let to = j;
        while (s.op(to + 1, ".")) to += 2;
        yield [j, to];
        j = to;
      }
    }
  };
  const around = (a: number, b: number, before: string, after: string) => {
    k[a].before = before + k[a].before;
    k[b].after = after + k[b].after;
  };

  // A new name of a column, used where PostgreSQL doesn't know it yet.
  const known = (name: string) => [...tables.values()].some((t) => t.columns.has(name));
  for (const clause of ["where", "having"]) {
    if (at[clause] === undefined) continue;
    for (let j = at[clause] + 1; j < until(at[clause]); j++) {
      if (!isName(j) || s.op(j - 1, ".") || s.op(j + 1, ".") || known(k[j].l)) continue;
      const item = items.find((x) => x.alias === k[j].l);
      if (item) k[j].v = `(${s.text(item.a, item.b + 1)})`;
      if (item) k[j].t = "op";
    }
  }

  if (distinct && !grouped && at.order !== undefined) {
    // Each row once — in the order of something that isn't in it: by its first (last) one.
    s.drop(i + 1);
    k[at.order].before = `GROUP BY ${items.map((x) => s.text(x.a, x.b + 1)).join(", ")} ${k[at.order].before}`;
    for (const [a, b] of split(at.order + 2, until(at.order))) {
      const bare = s.word(b, "desc", "asc") ? b - 1 : b;
      if (!items.some((x) => x.alias === k[a].l || x.text === plainText(a, bare))) around(a, bare, s.word(b, "desc") ? "max(" : "min(", ")");
    }
    return;
  }
  if (!grouped) return;

  // A column beside the groups: any row's — with a single max() or min(), the row's that has it.
  const extremes = items.flatMap((x) => {
    const out: number[] = [];
    for (let j = x.a; j <= x.b; j++) if (s.word(j, "max", "min") && aggregate(s, j)) out.push(j);
    return out;
  });
  const of = extremes.length === 1 ? extremes[0] : -1;
  const pick: [string, string] = of < 0 ? ["any_value(", ")"] : ["(array_agg(", ` ORDER BY ${s.text(of + 2, s.close(of + 1))} ${k[of].l === "max" ? "DESC NULLS LAST" : "ASC NULLS LAST"}))[1]`];
  const isGroup = (a: number, b: number) =>
    groups.some((g) => {
      const [x, y] = [plainText(a, b), g.text];
      return x === y || ((a === b || g.a === g.b) && k[b].l === k[g.b].l && (g.b - g.a === 2 || g.a === g.b));
    });
  const aliases = new Set(items.map((x) => x.alias).filter(Boolean));
  const loosen = (a: number, b: number, output: boolean) => {
    for (const [x, y] of [...columns(a, b)]) if (!isGroup(x, y) && !(output && x === y && aliases.has(k[x].l))) around(x, y, ...pick);
  };
  items.forEach((x, n) => {
    if (groups.some((g) => g.text === x.text || (x.alias && g.text === x.alias) || g.text === String(n + 1))) return;
    if (x.text === "*" || x.text.endsWith(". *")) return;
    loosen(x.a, x.b, false);
  });
  if (at.having !== undefined) loosen(at.having + 1, until(at.having) - 1, false);
  if (at.order !== undefined) loosen(at.order + 2, until(at.order) - 1, true);
}

function expressions(s: Statement, tables: Map<string, TableInfo>): void {
  const { k } = s;
  const outer = k.some((_, i) => s.word(i, "left", "right", "full"));
  const infos = [...tables.values()];
  const notNull = (col: string): boolean => {
    if (outer) return false;
    const having = infos.filter((t) => t.columns.has(col));
    return having.length > 0 && having.every((t) => t.columns.get(col)!.notNull);
  };
  for (let i = 0; i < k.length; i++) {
    const x = k[i];
    if (x.gone) continue;
    if (x.t === "op") {
      if (x.v === "==") x.v = "=";
      continue;
    }
    if (x.t === "num") {
      // `where 1`, `and 0`: a truth, not a number
      const truth = (x.v === "1" || x.v === "0") && s.word(i - 1, "where", "and", "or", "not", "when", "having") && !betweenAnd(s, i - 1);
      if (truth && (i + 1 >= k.length || s.op(i + 1, ")") || s.word(i + 1, "and", "or", "then", "group", "order", "limit", "union"))) x.v = x.v === "1" ? "TRUE" : "FALSE";
      continue;
    }
    if (x.t !== "word") continue;
    if (s.op(i + 1, "(") && !s.op(i - 1, ".") && x.l !== "in") {
      call(s, i);
      continue;
    }
    switch (x.l) {
      case "like": {
        x.v = "ILIKE";
        const end = s.exprEnd(i + 1);
        if (!s.word(end, "escape")) k[end - 1].after += " ESCAPE ''";
        continue;
      }
      case "glob": {
        x.v = s.word(i - 1, "not") ? "!~" : "~";
        if (x.v === "!~") s.drop(i - 1);
        s.wrap(i + 1, s.exprEnd(i + 1) - 1, `${fn("glob_re")}(`, ")");
        continue;
      }
      case "is": {
        const not = s.word(i + 1, "not");
        if (s.word(i + (not ? 2 : 1), "null", "true", "false", "distinct")) continue;
        if (not) s.drop(i + 1);
        x.v = not ? "IS DISTINCT FROM" : "IS NOT DISTINCT FROM";
        continue;
      }
      case "in": {
        // `id in (select value from json_each(?))`: the list's values are texts there — as numbers, an index finds the rows
        if (!s.op(i + 1, "(") || !s.word(i + 2, "select") || !s.word(i + 3, "value") || !s.word(i + 4, "from") || !s.word(i + 5, "json_each")) continue;
        const col = k[s.word(i - 1, "not") ? i - 2 : i - 1];
        if (col && infos.some((t) => t.columns.get(col.l)?.int)) s.wrap(i + 3, i + 3, `${fn("to_int")}(`, ")");
        continue;
      }
      case "order":
        if (s.word(i + 1, "by")) orderBy(s, i + 2, notNull);
        continue;
      case "current_timestamp":
      case "current_date":
      case "current_time":
        x.v = `${fn(x.l === "current_timestamp" ? "datetime" : x.l.slice(8))}('now')`;
        continue;
      case "sqlite_master":
      case "sqlite_schema":
        x.v = fn("sqlite_master");
        continue;
      case "rowid":
      case ROWID: {
        const of = s.op(i - 1, ".") ? tables.get(k[i - 2].l) : infos[0];
        if (of?.rowid && !of.fts && !of.columns.has("rowid")) x.v = quoted(of.rowid);
        continue;
      }
    }
    if (QUOTE.has(x.l)) x.v = quoted(x.l);
    // (PostgreSQL makes an unquoted name lower case: `as fromName` keeps its own)
    else if (x.v !== x.l && !KEYWORDS.has(x.l)) {
      const known = !s.word(i - 1, "as") && (infos.some((t) => t.columns.has(x.l)) || s.cat.table(x.l));
      x.v = quoted(known ? x.l : x.v);
    }
  }
}

/** Whether the `and` at i belongs to a `between … and …`. */
function betweenAnd(s: Statement, i: number): boolean {
  if (!s.word(i, "and")) return false;
  for (let j = i - 1, d = 0; j >= 0; j--) {
    if (s.op(j, ")")) d++;
    else if (s.op(j, "(")) {
      if (d-- === 0) return false;
    } else if (d === 0 && s.word(j, "between")) return true;
    else if (d === 0 && s.word(j, "and", "or", "where", "on", "when", "select")) return false;
  }
  return false;
}

/** Empty values come first in SQLite (last, when the order goes down) — the other way round in PostgreSQL, unless told. */
function orderBy(s: Statement, from: number, notNull: (col: string) => boolean): void {
  const { k } = s;
  let start = from;
  const item = (end: number) => {
    if (end <= start) return;
    for (let j = start; j < end; j++) if (s.word(j, "nulls")) return;
    const desc = s.word(end - 1, "desc");
    const bare = desc || s.word(end - 1, "asc") ? end - 1 : end;
    const col = bare - start === 1 ? k[start] : bare - start === 3 && s.op(start + 1, ".") ? k[start + 2] : null;
    if (col && (col.t === "word" || col.t === "qid") && notNull(col.l)) return;
    k[end - 1].after += desc ? " NULLS LAST" : " NULLS FIRST";
  };
  let j = from;
  for (let d = 0; j < k.length; j++) {
    if (s.op(j, "(")) d++;
    else if (s.op(j, ")")) {
      if (d-- === 0) break;
    } else if (d === 0 && s.op(j, ",")) {
      item(j);
      start = j + 1;
    } else if (d === 0 && s.word(j, ...END_OF_ORDER)) break;
  }
  item(j);
}

/** A function of SQLite's: PostgreSQL's name for it, or the one in the schema zeff_sql. */
function call(s: Statement, i: number): void {
  const { k } = s;
  const x = k[i];
  const args = s.args(i + 1);
  const end = s.close(i + 1);
  /** Its name changed, and something put after it. */
  const instead = (before: string, name: string, after: string) => {
    x.before += before;
    x.v = name;
    k[end].after = after + k[end].after;
  };
  const texts = () => {
    for (const [a, b] of args) if (b >= a) s.wrap(a, b, "(", ")::text");
  };
  if (DATE_FNS.has(x.l)) {
    texts();
    x.v = fn(x.l);
    if (!args.length) k[i + 1].after += "'now'";
    return;
  }
  switch (x.l) {
    case "ifnull":
      x.v = "coalesce";
      return;
    case "instr":
    case "substr":
    case "substring":
    case "round":
    case "random":
    case "hex":
    case "unicode":
    case "json_extract":
    case "json_each":
    case "json_tree":
    case "json_set":
    case "json_array_length":
    case "json_valid":
    case "json_type":
    case "pragma_table_info":
      x.v = fn(x.l === "substring" ? "substr" : x.l);
      return;
    case "char":
      x.v = args.length > 1 ? "concat" : "chr";
      if (args.length > 1) for (const [a, b] of args) s.wrap(a, b, "chr(", ")");
      return;
    case "quote":
      x.v = "quote_nullable";
      return;
    case "max":
    case "min":
      if (args.length > 1) x.v = x.l === "max" ? "greatest" : "least";
      return;
    case "total":
      return instead("coalesce(", "sum", ", 0)");
    case "group_concat": {
      const [a, b] = args[0];
      s.wrap(s.word(a, "distinct") ? a + 1 : a, b, "(", ")::text");
      if (args.length < 2) k[b].after += ", ','";
      x.v = "string_agg";
      return;
    }
    case "iif":
    case "if":
      if (args.length < 2) return;
      x.v = "";
      k[i + 1].after += "CASE WHEN ";
      args.slice(0, -1).forEach(([, b], n) => {
        s.drop(b + 1);
        k[b + 1].after += n % 2 === 0 ? " THEN " : n === args.length - 2 ? " ELSE " : " WHEN ";
      });
      k[end].before = `${k[end].before} END`;
      return;
    case "printf":
    case "format":
      texts();
      x.v = fn("printf");
      return;
    case "json":
      return instead("", "", "::json");
    case "json_object":
      x.v = "json_build_object";
      return;
    case "json_array":
      x.v = "json_build_array";
      return;
    case "json_group_array":
      return instead("coalesce(", "json_agg", ", '[]'::json)");
    case "json_group_object":
      return instead("coalesce(", "json_object_agg", ", '{}'::json)");
    case "cast": {
      let as = -1;
      for (let j = i + 2, d = 0; j < end; j++) {
        if (s.op(j, "(")) d++;
        else if (s.op(j, ")")) d--;
        else if (d === 0 && s.word(j, "as")) as = j;
      }
      if (as < 0) return;
      const type = k.slice(as + 1, end).map((t) => t.l).join(" ");
      const pgType = /char|clob|text/.test(type) ? "text" : /blob/.test(type) ? "bytea" : null;
      if (!pgType) x.v = fn(/int/.test(type) ? "to_int" : "to_real");
      for (let j = pgType ? as + 1 : as; j < end; j++) s.drop(j);
      if (pgType) k[as].after += ` ${pgType}`;
      return;
    }
  }
}
