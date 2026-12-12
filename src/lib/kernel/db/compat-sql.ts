/**
 * What SQLite has and PostgreSQL doesn't, made in the database: the schema `zeff_sql`, once per database (and again when this file's version
 * changes). The translator (dialect.ts) calls these by name. Where they can be, they are plain SQL functions — PostgreSQL then puts them into
 * the statement itself, as if they had been written there.
 *
 * Besides the functions: comparisons SQLite allows between a text and a number, or a truth and a number (a truth IS a number there).
 */

/** Raised whenever SQL below changes: the database then gets it anew. */
export const COMPAT_VERSION = 2;

/** In one transaction. (`$$ … $$`: PostgreSQL's quotes around a function's text.) */
export const COMPAT_SQL = String.raw`
CREATE SCHEMA IF NOT EXISTS zeff_sql;
CREATE TABLE IF NOT EXISTS zeff_sql.compat (version int NOT NULL);
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA zeff_sql;

DO $$ BEGIN
  CREATE COLLATION zeff_sql.nocase (provider = icu, locale = 'und-u-ks-level2', deterministic = false);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── texts ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION zeff_sql.instr(text, text) RETURNS int LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT strpos($1, $2) $$;
CREATE OR REPLACE FUNCTION zeff_sql.substr(text, bigint) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN $2 >= 0 THEN pg_catalog.substr($1, greatest($2, 1)::int) ELSE right($1, (-$2)::int) END $$;
CREATE OR REPLACE FUNCTION zeff_sql.substr(text, bigint, bigint) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN $2 >= 1 THEN pg_catalog.substr($1, $2::int, least(greatest($3, 0), 1000000000)::int)
              WHEN $2 = 0 THEN left($1, greatest($3 - 1, 0)::int)
              ELSE left(right($1, (-$2)::int), greatest($3, 0)::int) END $$;
CREATE OR REPLACE FUNCTION zeff_sql.hex(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT upper(encode(convert_to($1, 'UTF8'), 'hex')) $$;
CREATE OR REPLACE FUNCTION zeff_sql.hex(bytea) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT upper(encode($1, 'hex')) $$;
CREATE OR REPLACE FUNCTION zeff_sql.unicode(text) RETURNS int LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT ascii($1) $$;
-- GLOB: * any, ? one, [a-z] one of
CREATE OR REPLACE FUNCTION zeff_sql.glob_re(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT replace('^(?:' || replace(replace(regexp_replace(replace($1, '[^', chr(1)), '([.+^$(){}|\\])', '\\\1', 'g'), '*', '.*'), '?', '.') || ')$', chr(1), '[^') $$;
CREATE OR REPLACE FUNCTION zeff_sql.printf(fmt text, VARIADIC vals text[]) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE out text := ''; rest text := fmt; m text[]; n int := 1; v text; width int;
BEGIN
  LOOP
    m := regexp_match(rest, '^(.*?)%([-0+ ,]*)(\d*)(?:\.(\d+))?([dsfgeixXc%])(.*)$', 's');
    IF m IS NULL THEN RETURN out || rest; END IF;
    out := out || m[1]; rest := m[6];
    IF m[5] = '%' THEN out := out || '%'; CONTINUE; END IF;
    v := coalesce(vals[n], ''); n := n + 1;
    IF m[5] IN ('d', 'i') THEN v := trunc(coalesce(nullif(v, '')::numeric, 0))::text;
    ELSIF m[5] IN ('f', 'e', 'g') THEN v := round(coalesce(nullif(v, '')::numeric, 0), coalesce(nullif(m[4], '')::int, 6))::text;
    ELSIF m[5] = 'x' THEN v := to_hex(coalesce(nullif(v, '')::numeric, 0)::bigint);
    ELSIF m[5] = 'X' THEN v := upper(to_hex(coalesce(nullif(v, '')::numeric, 0)::bigint));
    ELSIF m[4] IS NOT NULL THEN v := left(v, m[4]::int); END IF;
    width := coalesce(nullif(m[3], '')::int, 0);
    IF length(v) < width THEN
      IF position('-' in m[2]) > 0 THEN v := rpad(v, width);
      ELSIF position('0' in m[2]) > 0 AND m[5] <> 's' THEN
        v := CASE WHEN left(v, 1) = '-' THEN '-' || lpad(substr(v, 2), width - 1, '0') ELSE lpad(v, width, '0') END;
      ELSE v := lpad(v, width); END IF;
    END IF;
    out := out || v;
  END LOOP;
END $$;

-- The counter of a table's ids, put after one that was given by hand.
CREATE OR REPLACE FUNCTION zeff_sql.follow(tbl text, col text, id bigint) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE seq text := pg_get_serial_sequence(tbl, col);
BEGIN
  IF seq IS NULL OR id < 1 THEN RETURN 0; END IF;
  IF coalesce(pg_sequence_last_value(seq::regclass), 0) >= id THEN RETURN 0; END IF;
  RETURN setval(seq::regclass, id);
END $$;

-- ── numbers ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION zeff_sql.round(double precision) RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT round($1::numeric)::double precision $$;
CREATE OR REPLACE FUNCTION zeff_sql.round(double precision, bigint) RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT round($1::numeric, $2::int)::double precision $$;
CREATE OR REPLACE FUNCTION zeff_sql.random() RETURNS bigint LANGUAGE sql VOLATILE AS $$ SELECT ((random() - 0.5) * 18014398509481982)::bigint $$;
CREATE OR REPLACE FUNCTION zeff_sql.to_int(text) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT CASE WHEN $1 IS NULL THEN NULL ELSE coalesce(substring($1 from '^\s*([+-]?\d{1,18})')::bigint, 0) END $$;
CREATE OR REPLACE FUNCTION zeff_sql.to_int(bigint) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT $1 $$;
CREATE OR REPLACE FUNCTION zeff_sql.to_int(double precision) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT trunc($1)::bigint $$;
CREATE OR REPLACE FUNCTION zeff_sql.to_int(numeric) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT trunc($1)::bigint $$;
CREATE OR REPLACE FUNCTION zeff_sql.to_int(boolean) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT $1::int::bigint $$;
CREATE OR REPLACE FUNCTION zeff_sql.to_real(text) RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT CASE WHEN $1 IS NULL THEN NULL ELSE coalesce(substring($1 from '^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d{1,2})?)')::double precision, 0) END $$;
CREATE OR REPLACE FUNCTION zeff_sql.to_real(double precision) RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT $1 $$;

-- ── days and times (kept as texts; counted in UTC, as SQLite does) ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION zeff_sql.moment(VARIADIC a text[]) RETURNS timestamp LANGUAGE plpgsql STABLE AS $$
DECLARE ts timestamp; m text; p text[]; i int; v text := btrim(a[1]);
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  IF lower(v) = 'now' THEN ts := now() AT TIME ZONE 'UTC';
  ELSIF v ~ '^[+-]?\d+(\.\d+)?$' THEN
    IF 'unixepoch' = ANY (a) OR ('auto' = ANY (a) AND v::numeric > 5373484) THEN ts := to_timestamp(v::double precision) AT TIME ZONE 'UTC';
    ELSE ts := to_timestamp((v::double precision - 2440587.5) * 86400) AT TIME ZONE 'UTC'; END IF;
  ELSIF v ~ '^\d{4}-\d\d-\d\d([ T]\d\d:\d\d(:\d\d(\.\d+)?)?)?$' THEN ts := replace(v, 'T', ' ')::timestamp;
  ELSIF v ~ '^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?\s*(Z|[+-]\d\d:\d\d)$' THEN ts := v::timestamptz AT TIME ZONE 'UTC';
  ELSIF v ~ '^\d\d:\d\d(:\d\d(\.\d+)?)?$' THEN ts := ('2000-01-01 ' || v)::timestamp;
  ELSE RETURN NULL; END IF;
  FOR i IN 2 .. coalesce(array_length(a, 1), 1) LOOP
    m := lower(btrim(a[i]));
    IF m IS NULL THEN RETURN NULL; END IF;
    IF m IN ('unixepoch', 'auto', 'subsec', 'subsecond', 'julianday') THEN CONTINUE;
    ELSIF m = 'localtime' THEN ts := (ts AT TIME ZONE 'UTC') AT TIME ZONE current_setting('TimeZone');
    ELSIF m = 'utc' THEN ts := (ts AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'UTC';
    ELSIF m LIKE 'start of %' THEN ts := date_trunc(substr(m, 10), ts);
    ELSIF m LIKE 'weekday %' THEN ts := ts + ((substr(m, 9)::int - extract(dow FROM ts)::int + 7) % 7) * interval '1 day';
    ELSE
      p := regexp_match(m, '^([+-]?\d+(?:\.\d+)?)\s*(second|minute|hour|day|month|year)s?$');
      IF p IS NULL THEN RETURN NULL; END IF;
      ts := ts + p[1]::double precision * ('1 ' || p[2])::interval;
    END IF;
  END LOOP;
  RETURN ts;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION zeff_sql.datetime(VARIADIC text[]) RETURNS text LANGUAGE sql STABLE AS $$ SELECT to_char(zeff_sql.moment(VARIADIC $1), 'YYYY-MM-DD HH24:MI:SS') $$;
CREATE OR REPLACE FUNCTION zeff_sql.date(VARIADIC text[]) RETURNS text LANGUAGE sql STABLE AS $$ SELECT to_char(zeff_sql.moment(VARIADIC $1), 'YYYY-MM-DD') $$;
CREATE OR REPLACE FUNCTION zeff_sql.time(VARIADIC text[]) RETURNS text LANGUAGE sql STABLE AS $$ SELECT to_char(zeff_sql.moment(VARIADIC $1), 'HH24:MI:SS') $$;
CREATE OR REPLACE FUNCTION zeff_sql.julianday(VARIADIC text[]) RETURNS double precision LANGUAGE sql STABLE AS $$ SELECT (extract(epoch FROM zeff_sql.moment(VARIADIC $1)) / 86400 + 2440587.5)::double precision $$;
CREATE OR REPLACE FUNCTION zeff_sql.unixepoch(VARIADIC text[]) RETURNS bigint LANGUAGE sql STABLE AS $$ SELECT floor(extract(epoch FROM zeff_sql.moment(VARIADIC $1)))::bigint $$;
CREATE OR REPLACE FUNCTION zeff_sql.strftime(fmt text, VARIADIC a text[]) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE ts timestamp := zeff_sql.moment(VARIADIC a); out text := ''; i int := 1; c text;
BEGIN
  IF ts IS NULL OR fmt IS NULL THEN RETURN NULL; END IF;
  WHILE i <= length(fmt) LOOP
    c := substr(fmt, i, 1);
    IF c <> '%' THEN out := out || c; i := i + 1; CONTINUE; END IF;
    c := substr(fmt, i + 1, 1); i := i + 2;
    out := out || CASE c
      WHEN 'Y' THEN to_char(ts, 'YYYY') WHEN 'm' THEN to_char(ts, 'MM') WHEN 'd' THEN to_char(ts, 'DD') WHEN 'H' THEN to_char(ts, 'HH24')
      WHEN 'M' THEN to_char(ts, 'MI') WHEN 'S' THEN to_char(ts, 'SS') WHEN 'f' THEN to_char(ts, 'SS.MS') WHEN 'j' THEN to_char(ts, 'DDD')
      WHEN 'w' THEN extract(dow FROM ts)::int::text WHEN 'u' THEN extract(isodow FROM ts)::int::text WHEN 's' THEN floor(extract(epoch FROM ts))::bigint::text
      WHEN 'F' THEN to_char(ts, 'YYYY-MM-DD') WHEN 'T' THEN to_char(ts, 'HH24:MI:SS') WHEN 'R' THEN to_char(ts, 'HH24:MI') WHEN 'e' THEN to_char(ts, 'FMDD')
      WHEN 'I' THEN to_char(ts, 'HH12') WHEN 'p' THEN to_char(ts, 'AM') WHEN 'V' THEN to_char(ts, 'IW') WHEN 'G' THEN to_char(ts, 'IYYY')
      WHEN 'W' THEN lpad(floor((extract(doy FROM ts) + 6 - extract(isodow FROM ts) + 1) / 7)::int::text, 2, '0')
      WHEN 'J' THEN (extract(epoch FROM ts) / 86400 + 2440587.5)::text WHEN '%' THEN '%' ELSE '' END;
  END LOOP;
  RETURN out;
END $$;

-- ── JSON (kept as texts) ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- '$.a.b[0]."x y"' → {a,b,0,x y}
CREATE OR REPLACE FUNCTION zeff_sql.json_path(text) RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(coalesce(m[1], m[2], m[3]) ORDER BY n), '{}') FROM regexp_matches(regexp_replace($1, '^\$', ''), '\."([^"]*)"|\.([^.\["]+)|\[(\d+)\]', 'g') WITH ORDINALITY AS x(m, n) $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_text(json) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE $1::text WHEN 'true' THEN '1' WHEN 'false' THEN '0' ELSE $1 #>> '{}' END $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_extract(text, text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT zeff_sql.json_text($1::json #> zeff_sql.json_path($2)) $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_extract(json, text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT zeff_sql.json_text($1 #> zeff_sql.json_path($2)) $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_kind(json) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE json_typeof($1) WHEN 'boolean' THEN $1::text WHEN 'string' THEN 'text' WHEN 'number' THEN CASE WHEN $1::text ~ '^-?\d+$' THEN 'integer' ELSE 'real' END ELSE json_typeof($1) END $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_type(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT zeff_sql.json_kind($1::json) $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_type(text, text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT zeff_sql.json_kind($1::json #> zeff_sql.json_path($2)) $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_valid(text) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT $1 IS JSON $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_array_length(text) RETURNS int LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT CASE WHEN json_typeof($1::json) = 'array' THEN json_array_length($1::json) ELSE 0 END $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_array_length(text, text) RETURNS int LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT zeff_sql.json_array_length(($1::json #> zeff_sql.json_path($2))::text) $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_set(doc text, VARIADIC pairs text[]) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE j jsonb := doc::jsonb; i int;
BEGIN
  FOR i IN 1 .. array_length(pairs, 1) / 2 LOOP j := jsonb_set(j, zeff_sql.json_path(pairs[2 * i - 1]), coalesce(to_jsonb(pairs[2 * i]), 'null'::jsonb), true); END LOOP;
  RETURN j::text;
END $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_each(doc json) RETURNS TABLE (key text, value text, type text, atom text) LANGUAGE sql IMMUTABLE PARALLEL SAFE ROWS 20 AS $$
  SELECT (n - 1)::text, zeff_sql.json_text(v), zeff_sql.json_kind(v), zeff_sql.json_text(v) FROM pg_catalog.json_array_elements(CASE WHEN json_typeof(doc) = 'array' THEN doc ELSE '[]' END) WITH ORDINALITY x(v, n)
  UNION ALL SELECT o.key, zeff_sql.json_text(o.value), zeff_sql.json_kind(o.value), zeff_sql.json_text(o.value) FROM pg_catalog.json_each(CASE WHEN json_typeof(doc) = 'object' THEN doc ELSE '{}' END) o $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_each(doc text) RETURNS TABLE (key text, value text, type text, atom text) LANGUAGE sql IMMUTABLE PARALLEL SAFE ROWS 20 AS $$ SELECT * FROM zeff_sql.json_each(doc::json) $$;
CREATE OR REPLACE FUNCTION zeff_sql.json_each(doc text, path text) RETURNS TABLE (key text, value text, type text, atom text) LANGUAGE sql IMMUTABLE PARALLEL SAFE ROWS 20 AS $$ SELECT * FROM zeff_sql.json_each(doc::json #> zeff_sql.json_path(path)) $$;

-- ── full text search (SQLite's FTS5, "unicode61 remove_diacritics 2") ──────────────────────────────────────────────────────────
-- Words as that tokenizer has them: letters and digits, accents off, lower case — everything else parts them.
CREATE OR REPLACE FUNCTION zeff_sql.fts_norm(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT regexp_replace(lower(zeff_sql.unaccent('zeff_sql.unaccent'::regdictionary, left(coalesce($1, ''), 500000))), '[^[:alnum:]]+', ' ', 'g') $$;
CREATE OR REPLACE FUNCTION zeff_sql.fts_words(text, "char") RETURNS tsvector LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT setweight(to_tsvector('pg_catalog.simple', zeff_sql.fts_norm($1)), $2) $$;
-- FTS5's query: "a word"* (its beginning), words one after the other (all of them), OR, AND, NOT, parentheses.
CREATE OR REPLACE FUNCTION zeff_sql.fts_query(q text) RETURNS tsquery LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE m text[]; out text := ''; term text; joined boolean := true; glue text;
BEGIN
  FOR m IN SELECT regexp_matches(coalesce(q, ''), '"((?:[^"]|"")*)"\s*(\*)?|([()])|([^\s"()*]+)(\*)?', 'g') LOOP
    IF m[3] = '(' THEN out := out || CASE WHEN joined THEN '' ELSE ' & ' END || '('; joined := true; CONTINUE; END IF;
    IF m[3] = ')' THEN out := out || ')'; joined := false; CONTINUE; END IF;
    IF m[4] IN ('OR', 'AND', 'NOT') THEN
      IF NOT joined THEN out := out || CASE m[4] WHEN 'OR' THEN ' | ' WHEN 'AND' THEN ' & ' ELSE ' & !' END; joined := true; END IF;
      CONTINUE;
    END IF;
    term := btrim(zeff_sql.fts_norm(coalesce(m[1], m[4])));
    IF term = '' THEN CONTINUE; END IF;
    term := '(' || replace(term, ' ', ' <-> ') || CASE WHEN coalesce(m[2], m[5]) IS NOT NULL THEN ':*' ELSE '' END || ')';
    glue := CASE WHEN joined THEN '' ELSE ' & ' END;
    out := out || glue || term; joined := false;
  END LOOP;
  IF joined THEN out := regexp_replace(out, '\s*[&|]\s*!?\s*$', ''); END IF;
  RETURN CASE WHEN btrim(out) = '' THEN ''::tsquery ELSE to_tsquery('pg_catalog.simple', out) END;
END $$;
-- The same words for a snippet's marks: PostgreSQL's own tokenizer over the text as it is, accents off.
DO $$ BEGIN
  CREATE TEXT SEARCH CONFIGURATION zeff_sql.fts (COPY = pg_catalog.simple);
  ALTER TEXT SEARCH CONFIGURATION zeff_sql.fts ALTER MAPPING FOR asciiword, word, hword, hword_part, hword_asciipart, asciihword, numword, numhword, hword_numpart WITH zeff_sql.unaccent, pg_catalog.simple;
EXCEPTION WHEN unique_violation OR duplicate_object THEN NULL; END $$;
-- (costly: worked out only for the rows that are given back)
CREATE OR REPLACE FUNCTION zeff_sql.fts_snippet(body text, q tsquery, a text, b text, dots text, words int) RETURNS text LANGUAGE sql STABLE COST 5000 AS $$
  SELECT CASE WHEN position('…' in h) > 0 OR length(h) < length(body) THEN h || dots ELSE h END
  FROM ts_headline('zeff_sql.fts', left(coalesce(body, ''), 200000), q, format('StartSel="%s", StopSel="%s", MaxWords=%s, MinWords=%s', replace(a, '"', ''), replace(b, '"', ''), greatest(words, 4) + 2, greatest(words - 2, 3))) h $$;
CREATE OR REPLACE FUNCTION zeff_sql.fts_highlight(body text, q tsquery, a text, b text) RETURNS text LANGUAGE sql STABLE COST 5000 AS $$
  SELECT ts_headline('zeff_sql.fts', coalesce(body, ''), q, format('StartSel="%s", StopSel="%s", HighlightAll=true', replace(a, '"', ''), replace(b, '"', ''))) $$;

-- ── what is in the database ────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW zeff_sql.sqlite_master AS
  SELECT CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view' ELSE 'index' END::text AS type, c.relname::text AS name, coalesce(t.relname, c.relname)::text AS tbl_name, ''::text AS sql, 0 AS rootpage
  FROM pg_class c LEFT JOIN pg_index i ON i.indexrelid = c.oid LEFT JOIN pg_class t ON t.oid = i.indrelid
  WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind IN ('r', 'v', 'i') AND c.relname NOT LIKE '\_zeff\_%'
  UNION ALL SELECT 'trigger', g.tgname::text, t.relname::text, '', 0 FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid WHERE NOT g.tgisinternal AND t.relnamespace = current_schema()::regnamespace;
CREATE OR REPLACE FUNCTION zeff_sql.pragma_table_info(tbl text) RETURNS TABLE (cid bigint, name text, type text, "notnull" bigint, dflt_value text, pk bigint) LANGUAGE sql STABLE AS $$
  SELECT row_number() OVER (ORDER BY a.attnum) - 1, a.attname::text, CASE format_type(a.atttypid, a.atttypmod) WHEN 'bigint' THEN 'INTEGER' WHEN 'double precision' THEN 'REAL' WHEN 'bytea' THEN 'BLOB' ELSE 'TEXT' END,
    a.attnotnull::int, pg_get_expr(d.adbin, d.adrelid), coalesce(array_position(i.indkey::int[], a.attnum::int) + 1, 0)
  FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum LEFT JOIN pg_index i ON i.indrelid = a.attrelid AND i.indisprimary
  WHERE a.attrelid = to_regclass(quote_ident(current_schema()) || '.' || quote_ident(tbl)) AND a.attnum > 0 AND NOT a.attisdropped AND a.attname NOT IN ('_rowid_', '_fts') $$;

-- ── truths and numbers, texts and numbers ──────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION zeff_sql.truth(bigint) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT $1 <> 0 $$;
CREATE OR REPLACE FUNCTION zeff_sql.num(boolean) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT $1::int::bigint $$;
DO $$ BEGIN CREATE CAST (bigint AS boolean) WITH FUNCTION zeff_sql.truth(bigint) AS ASSIGNMENT; EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN CREATE CAST (boolean AS bigint) WITH FUNCTION zeff_sql.num(boolean) AS ASSIGNMENT; EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN CREATE CAST (text AS bigint) WITH INOUT AS ASSIGNMENT; EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN CREATE CAST (text AS double precision) WITH INOUT AS ASSIGNMENT; EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN UPDATE pg_cast SET castcontext = 'a' WHERE castsource = 'integer'::regtype AND casttarget = 'boolean'::regtype AND castcontext = 'e'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN UPDATE pg_cast SET castcontext = 'a' WHERE castsource = 'boolean'::regtype AND casttarget = 'integer'::regtype AND castcontext = 'e'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

CREATE OR REPLACE FUNCTION zeff_sql.sum_truth(bigint, boolean) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT CASE WHEN $2 IS NULL THEN $1 ELSE coalesce($1, 0) + $2::int END $$;
CREATE OR REPLACE FUNCTION zeff_sql.max_truth(bigint, boolean) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT greatest($1, $2::int::bigint) $$;
CREATE OR REPLACE FUNCTION zeff_sql.min_truth(bigint, boolean) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT least($1, $2::int::bigint) $$;
CREATE OR REPLACE AGGREGATE zeff_sql.sum(boolean) (SFUNC = zeff_sql.sum_truth, STYPE = bigint);
CREATE OR REPLACE AGGREGATE zeff_sql.max(boolean) (SFUNC = zeff_sql.max_truth, STYPE = bigint);
CREATE OR REPLACE AGGREGATE zeff_sql.min(boolean) (SFUNC = zeff_sql.min_truth, STYPE = bigint);

DO $$
DECLARE num text; op text; body text; nm text; names jsonb := '{"=":"eq","<>":"ne","<":"lt",">":"gt","<=":"le",">=":"ge","+":"add","-":"sub"}';
BEGIN
  FOREACH op IN ARRAY ARRAY['=', '<>', '<', '>', '<=', '>='] LOOP
    nm := names ->> op;
    FOREACH num IN ARRAY ARRAY['bigint', 'integer', 'numeric', 'double precision'] LOOP
      -- a text and a number: are they the same, as texts; which is more, as numbers
      body := CASE WHEN op IN ('=', '<>') THEN format('$1 %s $2::text', op) ELSE format('zeff_sql.to_real($1) %s $2::double precision', op) END;
      EXECUTE format('CREATE OR REPLACE FUNCTION zeff_sql.%s(text, %s) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS %L', nm, num, 'SELECT ' || body);
      body := CASE WHEN op IN ('=', '<>') THEN format('$1::text %s $2', op) ELSE format('$1::double precision %s zeff_sql.to_real($2)', op) END;
      EXECUTE format('CREATE OR REPLACE FUNCTION zeff_sql.%s(%s, text) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS %L', nm, num, 'SELECT ' || body);
      -- a truth and a number
      EXECUTE format('CREATE OR REPLACE FUNCTION zeff_sql.%s(boolean, %s) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS %L', nm, num, format('SELECT $1::int::numeric %s $2::numeric', op));
      EXECUTE format('CREATE OR REPLACE FUNCTION zeff_sql.%s(%s, boolean) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS %L', nm, num, format('SELECT $1::numeric %s $2::int::numeric', op));
      BEGIN EXECUTE format('CREATE OPERATOR zeff_sql.%s (LEFTARG = text, RIGHTARG = %s, FUNCTION = zeff_sql.%s)', op, num, nm); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END;
      BEGIN EXECUTE format('CREATE OPERATOR zeff_sql.%s (LEFTARG = %s, RIGHTARG = text, FUNCTION = zeff_sql.%s)', op, num, nm); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END;
      BEGIN EXECUTE format('CREATE OPERATOR zeff_sql.%s (LEFTARG = boolean, RIGHTARG = %s, FUNCTION = zeff_sql.%s)', op, num, nm); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END;
      BEGIN EXECUTE format('CREATE OPERATOR zeff_sql.%s (LEFTARG = %s, RIGHTARG = boolean, FUNCTION = zeff_sql.%s)', op, num, nm); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END;
    END LOOP;
  END LOOP;
  FOREACH op IN ARRAY ARRAY['+', '-'] LOOP
    nm := names ->> op;
    EXECUTE format('CREATE OR REPLACE FUNCTION zeff_sql.%s(boolean, boolean) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS %L', nm, format('SELECT ($1::int %s $2::int)::bigint', op));
    EXECUTE format('CREATE OR REPLACE FUNCTION zeff_sql.%s(bigint, boolean) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS %L', nm, format('SELECT $1 %s $2::int', op));
    EXECUTE format('CREATE OR REPLACE FUNCTION zeff_sql.%s(boolean, bigint) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS %L', nm, format('SELECT $1::int %s $2', op));
    BEGIN EXECUTE format('CREATE OPERATOR zeff_sql.%s (LEFTARG = boolean, RIGHTARG = boolean, FUNCTION = zeff_sql.%s)', op, nm); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END;
    BEGIN EXECUTE format('CREATE OPERATOR zeff_sql.%s (LEFTARG = bigint, RIGHTARG = boolean, FUNCTION = zeff_sql.%s)', op, nm); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END;
    BEGIN EXECUTE format('CREATE OPERATOR zeff_sql.%s (LEFTARG = boolean, RIGHTARG = bigint, FUNCTION = zeff_sql.%s)', op, nm); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END;
  END LOOP;
END $$;
-- JSON's arrows on texts
CREATE OR REPLACE FUNCTION zeff_sql.arrow(text, text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT zeff_sql.json_extract($1, CASE WHEN left($2, 1) = '$' THEN $2 ELSE '$.' || $2 END) $$;
DO $$ BEGIN CREATE OPERATOR zeff_sql.->> (LEFTARG = text, RIGHTARG = text, FUNCTION = zeff_sql.arrow); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE OPERATOR zeff_sql.-> (LEFTARG = text, RIGHTARG = text, FUNCTION = zeff_sql.arrow); EXCEPTION WHEN duplicate_function OR duplicate_object THEN NULL; END $$;

DELETE FROM zeff_sql.compat;
INSERT INTO zeff_sql.compat VALUES (${COMPAT_VERSION});
`;
