import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * A team's start from its company's template (a company's file in setup-templates/): every plugin a person chooses but the ones it names, the
 * plugins from the sources, and the guided steps the plugins bring — Jira's sign-in and boards, GitLab's projects, the agents board —
 * with the addresses filled in from `.env` (or a new `.env` made from `.env.example`).
 */

const envDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-env-"));
after(() => fs.rmSync(envDir, { recursive: true, force: true }));

test("a template's \"*\", its plugins from the sources and its guide: parsed, kept with the answer, the plugins all on but the ones removed", async () => {
  const { parseTemplate, applyTemplate, setupTemplateChosen, unknownPlugins } = await import("@/lib/setup/templates");
  const { isInstalled } = await import("@/plugins/state");
  const tpl = parseTemplate({ zeffSetupTemplate: 1, id: "team", name: "Team", kind: "work", plugins: { install: ["*"], remove: ["gmail"] }, extPlugins: ["introspection-ext", "Bad Id"], guide: ["jira-connect", "agents-board", "../x"] });
  assert.deepEqual(tpl.extPlugins, ["introspection-ext"]);
  assert.deepEqual(tpl.guide, ["jira-connect", "agents-board"]);
  assert.deepEqual(unknownPlugins(tpl), []);
  applyTemplate(tpl, "work");
  for (const id of ["jira", "gitlab", "workspace", "todos", "teams"] as const) assert.equal(isInstalled(id), true, id);
  assert.equal(isInstalled("gmail"), false);
  assert.deepEqual(setupTemplateChosen()?.guide, ["jira-connect", "agents-board"]);
});

const TEAM_TEMPLATE = "{\n  \"zeffSetupTemplate\": 1,\n  \"id\": \"team\",\n  \"name\": \"Team\",\n  \"kind\": \"work\",\n  \"description\": \"For a Team team: every work feature on, Jira and Confluence connected by signing in, your boards and GitLab projects — and the agents board, ready for the first ticket.\",\n  \"welcome\": \"Welcome! Four short steps and your team works with the agents: connect Jira and Confluence (you sign in in the browser — Zeff makes its own tokens there), pick your team's Jira boards, clone your GitLab projects, then open the agents board.\",\n  \"plugins\": {\n    \"install\": [\"*\"],\n    \"remove\": [\"gmail\", \"imap-mail\", \"google-calendar\", \"google-drive\", \"whatsapp\", \"signal\", \"keep\", \"claude-cli\", \"cases\", \"finances\", \"revolut\"]\n  },\n  \"extPlugins\": [\"introspection-ext\"],\n  \"guide\": [\"jira-connect\", \"jira-boards\", \"gitlab-projects\", \"agents-board\"],\n  \"skipSteps\": [\"start\", \"plugins\", \"sync\"]\n}\n";

test("a team's template: valid, a work template, every step it names is brought by a plugin it turns on", async () => {
  const { parseTemplate, unknownPlugins } = await import("@/lib/setup/templates");
  const { allSetupSteps } = await import("@/plugins/setup-steps-modules");
  const tpl = parseTemplate(TEAM_TEMPLATE);
  assert.equal(tpl.kind, "work");
  assert.deepEqual(unknownPlugins(tpl), []);
  assert.ok(tpl.plugins?.install?.includes("*"));
  assert.ok(tpl.extPlugins?.includes("introspection-ext"), "Self Improvement");
  const steps = allSetupSteps();
  for (const id of tpl.guide ?? []) {
    const s = steps.find((x) => x.id === id);
    assert.ok(s, `no plugin brings the step ${id}`);
    assert.ok(!tpl.plugins?.remove?.includes(s.plugin), `${id}: its plugin ${s.plugin} is removed`);
  }
  assert.deepEqual(tpl.guide, ["jira-connect", "jira-boards", "gitlab-projects", "agents-board"]);
});

test("guided steps: in the template's order, a step of a plugin not installed left out", async () => {
  const { guidedSteps } = await import("@/plugins/setup-steps-modules");
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("jira", true);
  setInstalled("gitlab", true);
  assert.deepEqual(
    guidedSteps(["gitlab-projects", "nobody-brings-this", "jira-connect"]).map((s) => s.id),
    ["gitlab-projects", "jira-connect"],
  );
  setInstalled("gitlab", false);
  assert.deepEqual(
    guidedSteps(["gitlab-projects", "jira-connect"]).map((s) => s.id),
    ["jira-connect"],
  );
  setInstalled("gitlab", true);
});

test(".env: the addresses read from it (never another key); none: one made from .env.example, never over an existing one", async () => {
  process.env.ZEFF_ENV_DIR = envDir;
  const { envFileExists, envAddresses, exampleAddresses, createEnvFile } = await import("@/lib/env-file");
  fs.writeFileSync(path.join(envDir, ".env.example"), "# Zeff\nPORT=3000\n# JIRA_URL=https://jira.example.com\n# CONFLUENCE_URL=https://confluence.example.com/\nJIRA_PERSONAL_TOKEN=\n");
  assert.equal(envFileExists(), false);
  assert.deepEqual(envAddresses(), {});
  assert.deepEqual(exampleAddresses(), { JIRA_URL: "https://jira.example.com", CONFLUENCE_URL: "https://confluence.example.com" });

  const before = process.env.GITLAB_URL;
  delete process.env.GITLAB_URL;
  const file = createEnvFile({ JIRA_URL: "https://jira.team.test/", GITLAB_URL: "https://git.team.test", ["JIRA_PERSONAL_TOKEN" as "JIRA_URL"]: "not-an-address" });
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^JIRA_URL=https:\/\/jira\.team\.test$/m, "the commented example line becomes the address");
  assert.match(text, /^# CONFLUENCE_URL=https:\/\/confluence\.example\.com\/$/m, "an address not given stays the example, commented");
  assert.match(text, /^GITLAB_URL=https:\/\/git\.team\.test$/m, "one the example lacks is added");
  assert.match(text, /^PORT=3000$/m, "the rest of the example is kept");
  assert.match(text, /^JIRA_PERSONAL_TOKEN=$/m, "never a token");
  assert.equal(process.env.GITLAB_URL, "https://git.team.test", "counts at once");
  assert.deepEqual(envAddresses(), { JIRA_URL: "https://jira.team.test", GITLAB_URL: "https://git.team.test" });
  assert.throws(() => createEnvFile({ JIRA_URL: "https://other.test" }), /\.env already/);
  if (before === undefined) delete process.env.GITLAB_URL;
  else process.env.GITLAB_URL = before;
});

test("Jira boards: the REST client's answer (an MCP envelope, ids as Jira's numbers) read as the step's list", async () => {
  const { jiraRest } = await import("@/lib/jira/rest");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const { boardList } = await import("@/plugins/jira/setup");
  const fetch = async (url: string) => {
    const u = new URL(url);
    assert.equal(u.pathname, "/rest/agile/1.0/board");
    assert.equal(u.searchParams.get("name"), "Shop");
    const body = { values: [{ id: 12, name: "Shop Team", type: "scrum" }, { id: 7, name: "Shop Ops", type: "kanban" }, { name: "no id" }] };
    return { ok: true, status: 200, statusText: "", text: async () => JSON.stringify(body) };
  };
  const { call } = jiraRest({ base: "https://jira.example.com", token: "PAT" }, { fetch });
  const answer = await call("jira_get_agile_boards", { board_name: "Shop", limit: 50 });
  assert.ok(!Array.isArray(answer), "the client answers in an envelope, not a bare list");
  assert.deepEqual(boardList(resultToPayload(answer)), [
    { id: 12, name: "Shop Team", type: "scrum" },
    { id: 7, name: "Shop Ops", type: "kanban" },
  ]);
  assert.deepEqual(boardList({ values: [{ id: "3", name: "A", type: "kanban" }] }), [{ id: 3, name: "A", type: "kanban" }]);
  assert.deepEqual(boardList(null), []);
});

test("GitLab projects: cloned only from your GitLab (SSH first with a key), into <folder>/<name>; no path out of the folder", async () => {
  const { cloneUrls, cloneDir, hostOfClone, isProjectPath } = await import("@/plugins/gitlab/setup");
  const p = { ssh: "git@git.team.test:web/shop.git", http: "https://git.team.test/web/shop.git" };
  assert.deepEqual(cloneUrls(p, "https://git.team.test", true), [p.ssh, p.http]);
  assert.deepEqual(cloneUrls(p, "https://git.team.test", false), [p.http]);
  assert.deepEqual(cloneUrls({ ssh: "git@evil.test:x/y.git", http: "https://evil.test/x/y.git" }, "https://git.team.test", true), []);
  assert.deepEqual(cloneUrls({ http: "ext::sh -c touch% /tmp/x" }, "https://git.team.test", true), []);
  assert.equal(hostOfClone("ssh://git@git.team.test:2222/web/shop.git"), "git.team.test");
  assert.equal(hostOfClone("-uhttps://git.team.test/x.git"), null);
  assert.equal(cloneDir(path.join("C:", "code"), "web/frontend/shop"), path.join("C:", "code", "shop"));
  assert.ok(isProjectPath("web/frontend/shop.de"));
  for (const bad of ["shop", "web/..", "../web", "web/./x", "web/x y", "web//x"]) assert.ok(!isProjectPath(bad), bad);
});

test("the agents board: made once (a favorite, at /workspace/agents-board), the one there taken after that; Today's card until it's dismissed", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const { agentsBoard, ensureAgentsBoard, INTRO_SEEN } = await import("@/plugins/workspace/agents-board");
  const { getDatabase } = await import("@/plugins/workspace/store");
  const { AGENTS_BOARD_CARD, AGENTS_BOARD_STEP } = await import("@/plugins/workspace/agents-board-setup");
  const { setPref } = await import("@/lib/prefs");
  assert.equal(agentsBoard(), null);
  assert.equal(await AGENTS_BOARD_CARD.show(), false, "no card without a board");
  assert.equal(await AGENTS_BOARD_STEP.done?.(), false);

  await AGENTS_BOARD_STEP.start?.();
  const first = agentsBoard();
  assert.ok(first);
  assert.equal(first.href, "/workspace/agents-board");
  const db = getDatabase(first.id)!;
  assert.equal(db.schema.jobs, true);
  assert.ok(db.schema.receive, "it receives the tickets sent to it");
  assert.equal(db.page.favorite, true);

  const again = ensureAgentsBoard();
  assert.equal(again.made, false);
  assert.equal(again.id, first.id);
  assert.equal(await AGENTS_BOARD_STEP.done?.(), true);
  assert.deepEqual(await AGENTS_BOARD_STEP.next?.(), { href: "/workspace/agents-board", label: "Open the agents board" });

  assert.equal(await AGENTS_BOARD_CARD.show(), true);
  setPref(INTRO_SEEN, new Date().toISOString());
  assert.equal(await AGENTS_BOARD_CARD.show(), false);
});
