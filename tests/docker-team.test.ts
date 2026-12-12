import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { preparations } from "../docker/supervisor.mjs";
import { configuredEngine, engineMismatch, pgConfig, schemaOf, writeMarker } from "../src/lib/kernel/db/config";

/** Zeff for a team (docker/team): what its container does before it starts, and which database it takes. */
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zeff-team-"));
const names = (env: Record<string, string>, data: string) => preparations({ env, data, app: "/app" }).map((s) => s.name);

test("before the services start: the password the first time, the database where it isn't SQLite (any more)", () => {
  const data = temp();
  assert.deepEqual(names({}, data), []);
  assert.deepEqual(names({ ZEFF_DB: "sqlite" }, data), []);
  assert.deepEqual(names({ ZEFF_GATE: "1", ZEFF_PASSWORD: "twelve letters", ZEFF_DB: "postgres" }, data), ["password", "database"]);
  fs.writeFileSync(path.join(data, "gate.json"), "{}");
  assert.deepEqual(names({ ZEFF_GATE: "1", ZEFF_PASSWORD: "twelve letters" }, data), []); // (set already: never overwritten)
  writeMarker(data, "postgres");
  assert.deepEqual(names({ ZEFF_DB: "sqlite" }, data), ["database"]); // (back to SQLite: the data have to move)
});

test("which database: the environment says it, a typo is told, another one's data are never left behind", () => {
  const data = temp();
  const file = path.join(data, "zeff.db");
  assert.equal(configuredEngine({} as NodeJS.ProcessEnv), "sqlite");
  assert.equal(configuredEngine({ ZEFF_DB: "PostgreSQL" } as unknown as NodeJS.ProcessEnv), "postgres");
  assert.throws(() => configuredEngine({ ZEFF_DB: "mysql" } as unknown as NodeJS.ProcessEnv), /sqlite/);
  const env = (db: string) => ({ ZEFF_DB: db }) as unknown as NodeJS.ProcessEnv;
  assert.equal(engineMismatch(data, file, env("postgres")), null); // (a new Zeff)
  fs.writeFileSync(file, "");
  assert.match(engineMismatch(data, file, env("postgres"))!, /still in SQLite.*move --to postgres/);
  writeMarker(data, "postgres");
  assert.equal(engineMismatch(data, file, env("postgres")), null);
  assert.match(engineMismatch(data, file, env("sqlite"))!, /still in PostgreSQL/);
});

test("how PostgreSQL is reached: an address, or piece by piece, the password from a file", () => {
  const file = path.join(temp(), "pw");
  fs.writeFileSync(file, "s3cret\n");
  const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
  assert.deepEqual(pgConfig(env({ ZEFF_PG_URL: "postgres://me:p%40ss@db.example:5433/mine" })), { host: "db.example", port: 5433, user: "me", password: "p@ss", database: "mine", ssl: false });
  assert.deepEqual(pgConfig(env({ ZEFF_PG_HOST: "db", ZEFF_PG_PASSWORD_FILE: file })), { host: "db", port: 5432, user: "zeff", password: "s3cret", database: "zeff", ssl: false });
  assert.equal(schemaOf("default", "/x", env({})), "zeff_default");
  assert.equal(schemaOf("My-Account", "/x", env({})), "zeff_my_account");
  assert.notEqual(schemaOf("a", "/x", env({ ZEFF_PG_PREFIX: "t{data}" })), schemaOf("a", "/y", env({ ZEFF_PG_PREFIX: "t{data}" })));
});

test("the team's containers: only Caddy is reachable, everything that matters is on a volume, no password is in an image", () => {
  const yaml = fs.readFileSync(path.join("docker", "team", "compose.yaml"), "utf8").replace(/\r/g, "").replace(/^\s*#.*$/gm, "");
  const service = (name: string) => new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)+)`, "m").exec(yaml)![1];
  assert.match(service("caddy"), /ports:/);
  for (const inside of ["db", "zeff"]) assert.doesNotMatch(service(inside), /^ {4}ports:/m, `${inside} isn't published`);
  assert.doesNotMatch(yaml, /"?\$?\{?[\w:-]*9333:9333/);
  assert.match(service("db"), /- db:\/var\/lib\/postgresql$/m); // (PostgreSQL 18 keeps its data below it)
  assert.match(service("zeff"), /- data:\/app\/data$/m);
  assert.match(service("zeff"), /ZEFF_GATE: "1"/);
  const ignored = fs.readFileSync(".dockerignore", "utf8");
  for (const p of ["**/.env", "docker/team/certs", "data"]) assert.ok(ignored.split(/\r?\n/).includes(p), p);
});
