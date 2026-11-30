import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

test("a template: validated, applied (plugins in and out, prefs, sync), the answer kept", async () => {
  const { parseTemplate, applyTemplate, setupKind, setupTemplateChosen, standardTemplate, templatesFor, saveTemplate, unknownPlugins } = await import("@/lib/setup/templates");
  const { isInstalled } = await import("@/plugins/state");
  const { getPref } = await import("@/lib/prefs");
  const { getDb } = await import("@/db");
  const { syncState } = await import("@/db/schema");

  assert.throws(() => parseTemplate({ id: "x" }), /Not a Zeff setup template/);
  assert.throws(() => parseTemplate({ zeffSetupTemplate: 1, id: "Bad Id", name: "x" }), /id/);

  const tpl = parseTemplate({
    zeffSetupTemplate: 1,
    id: "acme",
    name: "ACME",
    kind: "work",
    plugins: { install: ["jira", "nope"], remove: ["gmail"] },
    prefs: { "plugin:x": { a: 1 }, "gmail:full:0": ["state"] },
    syncEvery: { mail: 20, chats: 0, bad: -1 },
    skipSteps: ["sync", "kind"],
  });
  assert.deepEqual(tpl.skipSteps, ["sync"]);
  assert.deepEqual(Object.keys(tpl.prefs ?? {}), ["plugin:x"]); // state isn't configuration
  assert.deepEqual(tpl.syncEvery, { mail: 20, chats: 0 }); // 0: only by hand

  assert.deepEqual(unknownPlugins(tpl), ["nope"]);
  const r = applyTemplate(tpl, "work");
  assert.deepEqual(r.unknown, ["nope"]);
  assert.equal(isInstalled("jira"), true);
  assert.equal(isInstalled("gmail"), false);
  assert.deepEqual(getPref("plugin:x", null), { a: 1 });
  assert.equal(getDb().select().from(syncState).all().find((s) => s.key === "mail")?.everyMinutes, 20);
  assert.equal(setupKind(), "work");
  assert.equal(setupTemplateChosen()?.id, "acme");

  // Each answer has its standard; a saved template is offered beside it, for its answer only.
  assert.equal(standardTemplate("private").source, "built-in");
  assert.deepEqual(templatesFor("private"), []);
  saveTemplate(tpl);
  assert.ok(templatesFor("work").some((x) => x.id === "acme" && x.source === "data"));
  assert.ok(!templatesFor("private").some((x) => x.id === "acme"));

  // A company's file with the answer's id replaces the standard (and isn't offered twice).
  saveTemplate(parseTemplate({ zeffSetupTemplate: 1, id: "work", name: "ACME standard", kind: "work" }));
  assert.equal(standardTemplate("work").name, "ACME standard");
  assert.ok(!templatesFor("work").some((x) => x.id === "work"));
});

test("an account as a template, and back", async () => {
  const { templateFromAccount, parseTemplate } = await import("@/lib/setup/templates");
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("people", true);
  const tpl = templateFromAccount({ name: "Müller & Söhne", kind: "any" });
  assert.ok(tpl.plugins?.install?.includes("people"));
  assert.equal(tpl.id, "muller-sohne");
  assert.deepEqual(parseTemplate(JSON.stringify(tpl)), tpl);
});

test("the built-in answers: work has Jira-Lage, GitLab and Copilot but no Claude, chats or Keep; private has no GitLab", async () => {
  const { BUILTIN_TEMPLATES, applyTemplate } = await import("@/lib/setup/templates");
  const { isInstalled } = await import("@/plugins/state");
  const work = BUILTIN_TEMPLATES.find((x) => x.id === "work")!;
  const priv = BUILTIN_TEMPLATES.find((x) => x.id === "private")!;
  applyTemplate(work, "work");
  for (const id of ["jira-lage", "gitlab", "copilot-cli"]) assert.equal(isInstalled(id), true, id);
  for (const id of ["claude-cli", "keep", "whatsapp", "signal"]) assert.equal(isInstalled(id), false, id);
  applyTemplate(priv, "private");
  assert.equal(isInstalled("gitlab"), false);
  assert.equal(isInstalled("google-calendar"), true);
});
