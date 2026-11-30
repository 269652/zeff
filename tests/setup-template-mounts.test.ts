import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

test("a template's plugin repositories become sources; its integrations are mounted only from a shipped template", async () => {
  const { parseTemplate, applyTemplate } = await import("@/lib/setup/templates");
  const { integrationsOf, mountIntegrations } = await import("@/lib/setup/integrations");
  const { listSources } = await import("@/lib/ext/sources");

  const tpl = parseTemplate({
    zeffSetupTemplate: 1,
    id: "corp",
    name: "Corp",
    kind: "work",
    pluginSources: [{ url: "git@git.example.com:corp/plugins.git", branch: "main" }, { nope: 1 }],
    integrations: [
      { name: "booking", url: "git@git.example.com:corp/plugins.git", branch: "main" },
      { name: "../evil", url: "git@git.example.com:corp/x.git" },
      { name: "local", url: "C:\some\folder" },
    ],
  });
  assert.equal(tpl.pluginSources?.length, 1);
  assert.deepEqual(integrationsOf(tpl).map((i) => i.name), ["booking"]); // (a path out of the folder and a local folder are refused)

  // Not shipped (imported, dropped in the data folder): nothing is cloned, and it says why.
  const r = mountIntegrations({ ...tpl, source: "data" });
  assert.equal(r.length, 1);
  assert.equal(r[0].state, "skipped");

  const out = applyTemplate(tpl, "work");
  assert.deepEqual(out.sources, ["git@git.example.com:corp/plugins.git"]);
  assert.ok(listSources().some((s) => s.url.includes("corp/plugins")));
  // Applied twice: the source is there already, nothing breaks.
  assert.deepEqual(applyTemplate(tpl, "work").sources, []);
});
