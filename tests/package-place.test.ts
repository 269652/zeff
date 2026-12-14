import assert from "node:assert/strict";
import test, { before } from "node:test";
import { setupTempData } from "./helpers";

setupTempData();
before(async () => void (await import("@/plugins/contributions")));

/**
 * Setting things up twice makes nothing twice. A package that is only the plumbing of a feature shown elsewhere (place "system": the flow
 * behind a board's button, a sync's flow) goes under the Workspace's one System folder instead of beside your apps, and an update moves an
 * older install there once; Jira's and GitLab's own databases are made once even when two pages ask at the same moment.
 */
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const plumbing = (version: string, place?: "system") => ({
  format: 1 as const,
  id: "plumbing-demo",
  name: "Plumbing demo",
  version,
  ...(place ? { place } : {}),
  items: [
    { id: "i1", kind: "page", title: "Plumbing demo", content: doc("What the board's button runs.") },
    { id: "i2", parent: "i1", kind: "page", title: "Its flow", content: doc(`v${version}`) },
  ],
});

test("place system: under the one System folder; a parent you name stays yours", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const w = await import("@/plugins/workspace/store");
  const life = await import("@/plugins/workspace/package-life");
  const { systemHome } = await import("@/plugins/workspace/package-home");
  w.tree();
  const system = systemHome();
  assert.equal(systemHome(), system, "System is made once");
  assert.equal(w.getPage(system)?.parentId, null);

  const r = await life.installTracked({ ...plumbing("1.0.0", "system"), id: "a-demo" }, null);
  assert.equal(w.getPage(r.rootId)?.parentId, system, "nobody said where: under System");
  const mine = w.createPage({ title: "My place" });
  const r2 = await life.installTracked({ ...plumbing("1.0.0", "system"), id: "b-demo" }, mine);
  assert.equal(w.getPage(r2.rootId)?.parentId, mine, "where you put it");
  assert.throws(() => life.installRemember({ ...plumbing("1.0.0", "system"), id: "a-demo" }, null), /installed already/, "and never twice");
  assert.equal(w.tree().filter((p) => p.title === "System" && p.parentId === null).length, 1, "one System folder");
});

test("an update moves an older install from the top level under System — once: a place you chose since stays", async () => {
  const w = await import("@/plugins/workspace/store");
  const life = await import("@/plugins/workspace/package-life");
  const { systemHome } = await import("@/plugins/workspace/package-home");
  const r = await life.installTracked(plumbing("1.0.0"), null);
  assert.equal(w.getPage(r.rootId)?.parentId, null, "without a place: the top level");
  const pages = () => w.tree().filter((p) => p.title === "Plumbing demo" || p.title === "Its flow").length;
  const had = pages();

  const up = await life.updateTracked("plumbing-demo", plumbing("1.0.1", "system"));
  assert.equal(w.getPage(r.rootId)?.parentId, systemHome());
  assert.ok(up.changes.some((c) => /moved under System/.test(c)), up.changes.join(" · "));
  assert.equal(life.getInstalled("plumbing-demo")?.rootId, r.rootId, "the same pages, moved — none made again");
  assert.equal(pages(), had);

  w.movePage(r.rootId, null);
  const again = await life.updateTracked("plumbing-demo", plumbing("1.0.2", "system"));
  assert.equal(w.getPage(r.rootId)?.parentId, null, "you took it back to the top: it stays");
  assert.ok(!again.changes.some((c) => /moved under System/.test(c)));
});

test("Jira's database in the Workspace: two pages asking at once get the one database", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  setInstalled("jira", true);
  const w = await import("@/plugins/workspace/store");
  const { jiraApp } = await import("@/plugins/jira/workspace-app");
  const [a, b] = await Promise.all([jiraApp(), jiraApp()]);
  assert.ok(a);
  assert.equal(a, b);
  assert.equal(await jiraApp(), a, "and later the same");
  const jira = w.tree().filter((p) => p.title === "Jira" && p.kind === "database");
  assert.deepEqual(jira.map((p) => p.id), [a], "one database Jira");
});
