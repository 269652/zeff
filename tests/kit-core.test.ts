import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

setupTempData();

/**
 * kit-core (zeff-plugins), the first building-block plugin: it installs, its tests are taken up and run, the blocks are called by a
 * plugin built on them, and a change of a block is checked against that plugin's test (docs/rsi.md, "The building-block layer").
 */
test("kit-core: its tests are taken up and green; a block changed through the gate is checked against what is built on it", { skip: skipWithoutRepo("kit-core") }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-kit-core-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("kit-core"), path.join(dir, "kit-core"), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("kit-core", true);
  const store = await import("@/plugins/workspace/lambdas/store");
  const tests = await import("@/rsi/tests");
  const change = await import("@/rsi/change");
  assert.ok(store.getLambda("kit.text.say") && store.getLambda("kit.http.classify"));

  // taken up as the plugin's, and all green
  const adopted = await change.adoptPluginTests("kit-core");
  assert.equal(adopted.kept, 9);
  assert.deepEqual(adopted.red, []);
  assert.equal(tests.testsOfPlugin("kit-core").length, 9);

  // a plugin built on it: a function that tells a person what to do about an answer, through the block
  store.createLambda({
    manifest: { name: "app.explain", label: "x", what: "x", kind: "function", zeff: ["lambda.invoke"] },
    files: { "index.mjs": `export async function handler(e, ctx) { const r = await ctx.zeff.call("lambda.invoke", { name: "kit.http.classify", event: { status: e.status } }); return { sayThis: r.kind === "auth" ? "sign in again" : r.kind }; }` },
  });
  tests.keepPluginTests("app", [{ part: { kind: "lambda", name: "app.explain" }, name: "401 says sign in again", spec: { event: { status: 401 }, expect: { result: { sayThis: "sign in again" } } } }]);
  const part = { kind: "lambda" as const, name: "kit.http.classify" };
  assert.deepEqual((await change.dependentParts(part)).map((p) => p.name), ["app.explain"]);

  // an optimization-shaped fix: 401 on a Google-style "rateLimit" body must not count as rate — red test first
  const classify = store.getLambda("kit.http.classify")!;
  assert.equal((await tests.addReproTest({ part, name: "a 401 with a rate-limit body is still auth", spec: { event: { status: 401, body: "rateLimitExceeded" }, expect: { result: { kind: "auth" } } } })).saved, false, "it passes already: not red, refused");
  // a change that renames the kind breaks the app: put back
  const broke = await change.guardedChange({
    part,
    kind: "refactor",
    apply: () => void store.saveLambda({ manifest: classify.manifest, files: { "index.mjs": classify.files["index.mjs"].replace('{ kind: "auth" }', '{ kind: "signin" }') } }),
    revert: () => void store.saveLambda({ manifest: classify.manifest, files: classify.files }),
  });
  assert.equal(broke.ok, false);
  assert.match(broke.ok ? "" : broke.why, /app\.explain|401 is sign in again/);
  assert.match(store.getLambda("kit.http.classify")!.files["index.mjs"], /kind: "auth"/, "put back");
});
