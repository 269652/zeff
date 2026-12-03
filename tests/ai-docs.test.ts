import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * What the AI reads before it builds, it reads whole: the Workspace assistant takes a docs tool's answer up to a limit
 * (agent.ts resultCap) and what is past it is not there for it.
 */

test("the flow docs fit what the assistant reads: the language, the core actions in full, every other by name", async () => {
  const { lookupSources } = await import("@/plugins/workspace/lookups");
  const { resultCap } = await import("@/plugins/workspace/agent");
  const { declaredCatalog } = await import("@/plugins/workspace/flows/declare");
  const { actionLine, CORE_FAMILIES, flowDocs } = await import("@/plugins/workspace/flows/docs");
  const catalog = declaredCatalog();
  const docs = flowDocs(catalog, lookupSources().map((s) => s.id));
  assert.ok(docs.length <= resultCap("workspace_flow_docs"), `the flow docs are ${docs.length} characters, ${resultCap("workspace_flow_docs")} are read`);
  assert.ok(docs.endsWith(lookupSources().map((s) => s.id).join(", ")), "the lookup sources come last");

  // Every action is there: in full, or by name under its family.
  const index = docs.slice(docs.indexOf("EVERY OTHER ACTION by name"));
  const named = new Map([...index.matchAll(/^([\w-]+): (.+)$/gm)].map((m) => [m[1], new Set(m[2].split(", "))]));
  const missing = catalog.filter((a) => !docs.includes(`- ${a.name} — `) && !named.get(a.name.split(".")[0])?.has(a.name.slice(a.name.indexOf(".") + 1)));
  assert.deepEqual(missing.map((a) => a.name), []);
  // What every app needs is there in full.
  for (const name of ["db.query", "db.insert", "db.update"]) assert.ok(docs.includes(actionLine(catalog.find((a) => a.name === name)!)), name);
  assert.ok(CORE_FAMILIES.filter((f) => catalog.some((a) => a.name.startsWith(`${f}.`) && docs.includes(`- ${a.name} — `))).length >= 8, "most core families in full");
});

test("asked for actions or families, the flow docs give them in full — and say what there is none of", async () => {
  await import("@/plugins/workspace/lookups");
  const { declaredCatalog } = await import("@/plugins/workspace/flows/declare");
  const { actionLine, FLOW_DOCS_MAX, flowDocs } = await import("@/plugins/workspace/flows/docs");
  const catalog = declaredCatalog();

  const time = catalog.filter((a) => a.name.startsWith("time."));
  const some = flowDocs(catalog, [], ["time.*", "signal.send", "nothing.here"]);
  assert.ok(some.length <= FLOW_DOCS_MAX);
  const shown = [...time, catalog.find((a) => a.name === "signal.send")!].filter((a) => some.includes(actionLine(a)));
  const asked = some.indexOf("Too many at once");
  assert.ok(shown.length === time.length + 1 || asked > 0, "all of them, or the rest named to ask for again");
  assert.match(some, /Needs: /);
  assert.match(some, /There is no action or family: nothing\.here\. The families: /);
  assert.equal(flowDocs(catalog, [], ["signal"]).includes("- signal.send — "), true, "a family by its name alone");

  // Everything at once is too much: what didn't fit is named.
  const families = [...new Set(catalog.map((a) => a.name.split(".")[0]))];
  const all = flowDocs(catalog, [], families);
  assert.ok(all.length <= 32_000, `${all.length}`);
  assert.match(all, /Too many at once — ask again for these:/);
});

test("the view docs are read whole: the language, every tag, and the sources after them", async () => {
  const { lookupReference } = await import("@/plugins/workspace/lookups");
  const { resultCap } = await import("@/plugins/workspace/agent");
  const { viewReference } = await import("@/plugins/workspace/view-template");
  const docs = `${viewReference()}\n\n${lookupReference()}`;
  // (room left for the blocks of your own, which the reference lists)
  assert.ok(docs.length < resultCap("workspace_view_template_docs") - 8000, `the view docs are ${docs.length} characters, ${resultCap("workspace_view_template_docs")} are read`);
});
