import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { changeOf, entriesOf, indexSql, shadowOf, tableDef, triggerSql } from "../src/lib/kernel/db/ddl";
import { guestProblem, splitStatements, translate, type Catalog, type TableInfo } from "../src/lib/kernel/db/dialect";

/** SQLite's SQL as PostgreSQL's (src/lib/kernel/db/dialect.ts) and its tables (ddl.ts) — no database needed. */
const table = (name: string, columns: Record<string, boolean>, o: Partial<TableInfo> = {}): TableInfo => ({ name, columns: new Map(Object.entries(columns).map(([c, notNull]) => [c, { notNull }])), rowid: "id", pk: ["id"], fts: null, ...o });
const tables: Record<string, TableInfo> = {
  pages: table("pages", { id: true, title: true, sort: false, n: false }),
  prefs: table("prefs", { key: true, value: true, _rowid_: true }, { rowid: "_rowid_", pk: ["key"] }),
  ws_fts: table("ws_fts", { rowid: true, title: false, body: false }, { rowid: "rowid", pk: ["rowid"], fts: ["title", "body"] }),
};
const cat: Catalog = { table: (n) => tables[n] };
const pg = (sql: string, loose = false) => translate(sql, cat, { loose }).sql.replace(/\s+/g, " ");

test("values: ? becomes $n, a name keeps its place, and text in quotes is left alone", () => {
  assert.equal(pg("select id from pages where title = ? and sort > ? order by id"), "select id from pages where title = $1 and sort > $2 order by id NULLS FIRST".replace(" NULLS FIRST", ""));
  const named = translate("update pages set title = @title where id = @id and title <> @title", cat);
  assert.deepEqual(named.names, ["title", "id"]);
  assert.equal(named.sql, "update pages set title = $1 where id = $2 and title <> $1");
  assert.match(pg("select '?' as q from pages where title = 'a?b' order by id"), /'\?' as q .* 'a\?b'/);
});

test("rows without an order keep the one they came in; empty values sort first", () => {
  assert.match(pg("select * from pages"), /ORDER BY "pages"\."id"$/);
  assert.match(pg("select * from pages p where p.n = 1 limit 5"), /ORDER BY "p"\."id" limit 5$/);
  assert.doesNotMatch(pg("select count(*) from pages"), /ORDER BY/);
  assert.match(pg("select * from pages order by sort"), /order by sort NULLS FIRST$/);
  assert.match(pg("select * from pages order by sort desc"), /order by sort desc NULLS LAST$/);
  assert.doesNotMatch(pg("select * from pages order by title"), /NULLS/); // (never empty)
});

test("a like at the end of a list keeps its place before the order", () => {
  assert.equal(pg("select id from pages where title like ?"), `select id from pages where title ILIKE $1 ESCAPE '' ORDER BY "pages"."id"`);
});

test("inserts: ignored, replaced, with the id they got", () => {
  assert.match(pg("insert or ignore into prefs (key, value) values (?, ?)"), /^INSERT INTO .*ON CONFLICT DO NOTHING$/i);
  assert.match(pg("insert or replace into prefs (key, value) values (?, ?)"), /ON CONFLICT \("key"\) DO UPDATE SET "value" = excluded\."value"$/);
  const made = translate("insert into pages (title) values (?)", cat);
  assert.ok(made.returnsRowid);
  assert.match(made.sql, /RETURNING "id"$/);
  assert.match(pg('insert into "prefs" ("key", "value") values (?, ?) on conflict ("prefs"."key") do update set "value" = ?'), /on conflict \( ?"key"\)/);
  assert.match(pg("insert into pages (id, n) values (1, 1) on conflict(id) do update set n = n + 1"), /set n = "pages"\.n \+ 1/);
});

test("what SQLite lets pass is written out when PostgreSQL refuses it", () => {
  assert.match(pg("select title, n, count(*) from pages group by title", true), /select title, any_value\(n\), count\(\*\)/);
  assert.match(pg("select title t, count(*) c from pages group by title having c >= 3", true), /having \(count\(\*\)\) >= 3/);
  assert.match(pg("select title, n, max(sort) from pages group by title", true), /\(array_agg\(n ORDER BY sort DESC NULLS LAST\)\)\[1\]/);
  assert.match(pg("select distinct title from pages order by sort desc limit 3", true), /GROUP BY title order by max\(sort\) desc/);
});

test("somebody else's SQL: SQLite's functions, none of PostgreSQL's own", () => {
  for (const ok of ["select upper(title), count(*) from pages group by title", "with x(a, b) as (select 1, 2) select * from x", "insert into pages (title, n) values (?, 1)", "select * from pages where id in (select n from pages)", "select json_extract(title, '$.a') from pages"]) assert.equal(guestProblem(ok), null, ok);
  for (const bad of ["select pg_read_file('/etc/passwd')", "select set_config('role', 'none', true)", "select query_to_xml('select 1', true, false, '')", 'select "pg_sleep"(9)', "select pg_catalog.pg_sleep(9)", "select 1; drop table pages", "select $$x$$"]) assert.ok(guestProblem(bad), bad);
  // (a text of another kind in PostgreSQL stays a plain one)
  assert.match(pg("select E'a' from pages order by id"), /[eE]"? 'a'/);
});

test("a search's weights: between 0 and 1, as PostgreSQL wants them, and as they stand to each other", () => {
  assert.match(pg("select rowid from ws_fts where ws_fts match ? order by bm25(ws_fts, 5.0, 1.0)"), /ts_rank_cd\('\{0\.2,0\.2,0\.2,1\}'::real\[\]/);
  assert.match(pg("select rowid from ws_fts where ws_fts match ? order by rank"), /'\{1,1,1,1\}'/);
});

test("a script's statements; a trigger's body is one", () => {
  assert.deepEqual(splitStatements("create table a (x); -- ; no\n insert into a values (';');"), ["create table a (x)", "insert into a values (';')"]);
  assert.equal(splitStatements("create trigger t after insert on a begin insert into b values (1); update b set x = case when 1 then 2 end; end; select 1").length, 2);
});

test("tables: types, keys, references, the rowid's column; a new column, a dropped table", () => {
  const d = new Database(":memory:");
  d.exec(`create table jobs (id integer primary key autoincrement, name text not null unique, rate real default 1.5, at text default (CURRENT_TIMESTAMP));
    create table tags (job integer references jobs(id) on delete cascade, tag text, primary key (job, tag));
    create index tags_tag on tags (tag desc) where tag is not null;
    create trigger jobs_new after insert on jobs begin insert into tags (job, tag) values (new.id, 'new'); end`);
  const of = (n: string) => entriesOf(d).find((e) => e.name === n)!;
  const jobs = tableDef(d, of("jobs"));
  assert.match(jobs.create, /"id" bigint GENERATED BY DEFAULT AS IDENTITY, "name" text NOT NULL, "rate" double precision/);
  assert.equal(jobs.rowid, "id");
  assert.ok(jobs.keys.some((k) => /UNIQUE \("name"\)/.test(k)));
  const tags = tableDef(d, of("tags"));
  assert.equal(tags.rowid, "_rowid_");
  assert.match(tags.references[0], /FOREIGN KEY \("job"\) REFERENCES "jobs" \("id"\) ON DELETE CASCADE/);
  assert.match(indexSql(d, of("tags_tag")), /ON "tags" \("tag" DESC\) where tag is not null/i);
  assert.match(triggerSql(of("jobs_new"))[0], /INSERT INTO tags .*new\.id/i);

  const before = entriesOf(d);
  const add = changeOf(shadowOf(before), before, "alter table jobs add column note text default ''");
  assert.deepEqual(add.statements, [`ALTER TABLE "jobs" ADD COLUMN "note" text DEFAULT ('')`]);
  assert.match(changeOf(shadowOf(before), before, "drop table tags").statements.join(), /DROP TABLE IF EXISTS "tags" CASCADE/);
  assert.throws(() => changeOf(shadowOf(before), before, "alter table jobs add column name text"), /duplicate column/);
});
