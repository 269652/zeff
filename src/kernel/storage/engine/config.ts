import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PgTarget } from "@/kernel/storage/engine/database";
import type { PgConfig } from "@/kernel/storage/engine/wire";

/**
 * Which database Zeff keeps its data in: SQLite (a file per account, as it always was) or PostgreSQL (a schema per account in one
 * database). Set in the environment:
 *
 *   ZEFF_DB=sqlite | postgres        (unset: sqlite)
 *   ZEFF_PG_URL=postgres://user:password@host:5432/database     — or one by one:
 *   ZEFF_PG_HOST, ZEFF_PG_PORT, ZEFF_PG_USER, ZEFF_PG_PASSWORD (or ZEFF_PG_PASSWORD_FILE), ZEFF_PG_DATABASE, ZEFF_PG_SSL=on | no-verify
 *
 * `data/database.json` keeps which one the data ARE in. Where the two differ Zeff doesn't start (an empty database would look like
 * lost data) until they were moved: scripts/db.mts.
 */
export type Engine = "sqlite" | "postgres";

export function configuredEngine(env = process.env): Engine {
  const v = (env.ZEFF_DB ?? "").trim().toLowerCase();
  if (!v || v === "sqlite" || v === "sqlite3") return "sqlite";
  if (v === "postgres" || v === "postgresql" || v === "pg") return "postgres";
  throw new Error(`ZEFF_DB is "${env.ZEFF_DB}" — it has to be "sqlite" or "postgres".`);
}

export function pgConfig(env = process.env): PgConfig {
  const file = env.ZEFF_PG_PASSWORD_FILE?.trim();
  const own = file ? fs.readFileSync(file, "utf8").trim() : env.ZEFF_PG_PASSWORD;
  const tls = (v: string | null | undefined): PgConfig["ssl"] => (!v || /^(off|disable|false|0|allow|prefer)$/i.test(v) ? false : /^(no-verify|require)$/i.test(v) ? { rejectUnauthorized: false } : { rejectUnauthorized: true });
  const url = env.ZEFF_PG_URL?.trim();
  if (url) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error("ZEFF_PG_URL isn't an address like postgres://user:password@host:5432/database.");
    }
    return {
      host: decodeURIComponent(u.hostname),
      port: Number(u.port) || 5432,
      user: decodeURIComponent(u.username) || "zeff",
      password: u.password ? decodeURIComponent(u.password) : own,
      database: decodeURIComponent(u.pathname.slice(1)) || "zeff",
      ssl: tls(u.searchParams.get("sslmode") ?? env.ZEFF_PG_SSL),
    };
  }
  return { host: env.ZEFF_PG_HOST?.trim() || "127.0.0.1", port: Number(env.ZEFF_PG_PORT) || 5432, user: env.ZEFF_PG_USER?.trim() || "zeff", password: own, database: env.ZEFF_PG_DATABASE?.trim() || "zeff", ssl: tls(env.ZEFF_PG_SSL) };
}

/** An account's schema. ZEFF_PG_PREFIX: another beginning than "zeff" (two Zeffs in one database; "{data}" in it: a mark of the data folder). */
export function schemaOf(account: string, dataDir: string, env = process.env): string {
  const prefix = (env.ZEFF_PG_PREFIX?.trim() || "zeff").replace("{data}", () => crypto.createHash("sha1").update(path.resolve(dataDir)).digest("hex").slice(0, 10));
  return `${prefix}_${account}`.toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 50);
}

export const pgTarget = (account: string, dataDir: string, env = process.env): PgTarget => ({ ...pgConfig(env), schema: schemaOf(account, dataDir, env) });

/** Where the data are, as of the last start or move; `id`: this data folder's mark (its schemas in PostgreSQL carry it too). */
export type Marker = { engine: Engine; since: string; id?: string };
const markerFile = (dataDir: string) => path.join(dataDir, "database.json");

export function readMarker(dataDir: string): Marker | null {
  try {
    const m = JSON.parse(fs.readFileSync(markerFile(dataDir), "utf8")) as Marker;
    return m.engine === "postgres" || m.engine === "sqlite" ? m : null;
  } catch {
    return null;
  }
}

export function writeMarker(dataDir: string, engine: Engine): void {
  const had = readMarker(dataDir);
  if (had?.engine === engine && had.id) return;
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${markerFile(dataDir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ engine, since: new Date().toISOString(), id: had?.id ?? crypto.randomUUID() } satisfies Marker, null, 2));
  fs.renameSync(tmp, markerFile(dataDir));
}

/** This data folder's mark (made the first time). */
export function dataId(dataDir: string): string {
  if (!readMarker(dataDir)?.id) writeMarker(dataDir, "postgres");
  return readMarker(dataDir)!.id!;
}

/** Why Zeff can't start on the engine it is set to — null: it can. */
export function engineMismatch(dataDir: string, sqliteFile: string, env = process.env): string | null {
  const want = configuredEngine(env);
  const have = readMarker(dataDir)?.engine ?? (fs.existsSync(sqliteFile) ? "sqlite" : null);
  if (!have || have === want) return null;
  const name = { sqlite: "SQLite", postgres: "PostgreSQL" };
  return `Zeff is set to ${name[want]} (ZEFF_DB), but its data are still in ${name[have]}. Move them first, with Zeff stopped: npm run db -- move --to ${want}`;
}
