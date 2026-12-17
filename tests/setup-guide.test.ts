import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

const dataDir = setupTempData();

/**
 * A team's start from its company's template (a company's file in setup-templates/): every plugin a person chooses but the ones it names, the
 * plugins from the sources, and the guided steps a plugin brings in its manifest (the Team setup plugin, zeff-plugins/plugins/team-setup:
 * Jira's sign-in and boards, GitLab's projects, the agents board — each a block of its package, its buttons the kernel's actions) —
 * with the addresses filled in from `.env` (or a new `.env` made from `.env.example`).
 */

const envDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-env-"));
after(() => fs.rmSync(envDir, { recursive: true, force: true }));
const skipTeam = skipWithoutRepo("team-setup");

/** Whether a view may do an action (src/os/rights.ts: each action says so) — the plugins whose actions Team setup uses, on. */
async function viewRights(): Promise<(name: string, how: "view" | "click") => boolean> {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "jira", "gitlab", "todos", "work"] as const) setInstalled(id, true);
  await import("@/plugins/contributions");
  return (await import("@/os/rights")).viewMay;
}

/** The Team setup plugin from the plugins' repository, switched on with its package installed (once). */
async function teamSetup(): Promise<void> {
  const dir = path.join(dataDir, "ext-plugins");
  if (!fs.existsSync(path.join(dir, "team-setup"))) {
    process.env.ZEFF_PLUGINS_DIR = dir;
    fs.cpSync(repoPlugin("team-setup"), path.join(dir, "team-setup"), { recursive: true });
  }
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "jira", "gitlab"] as const) setInstalled(id, true);
  await import("@/plugins/contributions");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("team-setup", true);
  const { listBlocks } = await import("@/plugins/workspace/block-store");
  if (!listBlocks().some((b) => b.name === "team-setup.jira-connect")) {
    const life = await import("@/plugins/workspace/package-life");
    const pkg = await life.offeredPackage("team-setup");
    assert.ok(pkg, "the plugin brings its package");
    await life.installTracked(pkg, null, { allow: true });
  }
}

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

const TEAM_TEMPLATE = "{\n  \"zeffSetupTemplate\": 1,\n  \"id\": \"team\",\n  \"name\": \"Team\",\n  \"kind\": \"work\",\n  \"description\": \"For a Team team: every work feature on, Jira and Confluence connected by signing in, your boards and GitLab projects — and the agents board, ready for the first ticket.\",\n  \"welcome\": \"Welcome! Five short steps and your team works with the agents: connect Jira and Confluence (you sign in in the browser — Zeff makes its own tokens there), pick your team's Jira boards, clone your GitLab projects, give the agents Figma and check their Jira, then open the agents board.\",\n  \"plugins\": {\n    \"install\": [\"*\"],\n    \"remove\": [\"gmail\", \"imap-mail\", \"google-calendar\", \"google-drive\", \"whatsapp\", \"signal\", \"keep\", \"claude-cli\", \"cases\", \"finances\", \"revolut\"]\n  },\n  \"extPlugins\": [\"introspection-ext\", \"todos-ext\", \"team-setup\"],\n  \"guide\": [\"jira-connect\", \"jira-boards\", \"gitlab-projects\", \"mcp-connect\", \"agents-board\"],\n  \"skipSteps\": [\"start\", \"plugins\", \"sync\"]\n}\n";

test("a team's template: valid, a work template, Self Improvement and Team setup from the sources, every step it names brought by Team setup", { skip: skipTeam }, async () => {
  const { parseTemplate, unknownPlugins } = await import("@/lib/setup/templates");
  const { parseManifest } = await import("@/lib/ext/manifest");
  const tpl = parseTemplate(TEAM_TEMPLATE);
  assert.equal(tpl.kind, "work");
  assert.deepEqual(unknownPlugins(tpl), []);
  assert.ok(tpl.plugins?.install?.includes("*"));
  // (Todos: the built-in turns on with "*", its page is its plugin's — todos-ext)
  assert.deepEqual(tpl.extPlugins, ["introspection-ext", "todos-ext", "team-setup"]);
  assert.deepEqual(tpl.guide, ["jira-connect", "jira-boards", "gitlab-projects", "mcp-connect", "agents-board"]);
  const parsed = parseManifest(fs.readFileSync(path.join(repoPlugin("team-setup"), "zeff-plugin.json"), "utf8"));
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  const steps = parsed.manifest.contributes.setupSteps;
  for (const id of tpl.guide ?? []) assert.ok(steps.some((s) => s.id === id), `Team setup brings no step ${id}`);
  // (what its checks and starts name: actions a view may do by itself — a check — or with a click — a start)
  const viewMay = await viewRights();
  for (const s of steps) {
    if (s.done) assert.ok(viewMay(s.done.do, "view"), `${s.id}: ${s.done.do}`);
    if (s.next?.from) assert.ok(viewMay(s.next.from.do, "view"), `${s.id}: ${s.next.from.do}`);
    if (s.start) assert.ok(viewMay(s.start.do, "click"), `${s.id}: ${s.start.do}`);
  }
  for (const c of [...parsed.manifest.contributes.todayCards, ...parsed.manifest.contributes.slotItems]) if (c.show) assert.ok(viewMay(c.show.do, "view"), c.show.do);
  // (its card in Today is a candidate of Today's adaptive slot — src/rsi/slots.ts)
  assert.deepEqual(parsed.manifest.contributes.slotItems.map((c) => [c.slot, c.id]), [["today.cards", "agents-board"]]);
  // (its probes — what the clock checks on what it set up: src/rsi/probes.ts — ask only what a view may read by itself)
  const probes = parsed.manifest.contributes.probes;
  assert.ok(probes.length >= 7, "Jira, its boards and their databases, GitLab, the projects, the agents board, Jira's sync");
  for (const p of probes) assert.ok(viewMay(p.check.do, "view"), `probe ${p.id}: ${p.check.do}`);
});

test("Team setup's blocks: in its package, drawn without an error, and what their buttons and reads do is allowed for a view", { skip: skipTeam }, async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoPlugin("team-setup"), "team-setup.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const manifest = JSON.parse(fs.readFileSync(path.join(repoPlugin("team-setup"), "zeff-plugin.json"), "utf8")) as { contributes: { setupSteps: { block: string }[]; todayCards?: { block: string }[]; slotItems?: { block: string }[] } };
  const names = pkg.blocks.map((b) => b.def.name);
  for (const b of [...manifest.contributes.setupSteps, ...(manifest.contributes.todayCards ?? []), ...(manifest.contributes.slotItems ?? [])]) assert.ok(names.includes(b.block), `no block ${b.block}`);
  // (the package carries what blocks/*.html say — build.mjs was run)
  for (const b of pkg.blocks) assert.equal(b.def.template, fs.readFileSync(path.join(repoPlugin("team-setup"), "blocks", `${b.def.name.split(".")[1]}.html`), "utf8").replace(/\r\n/g, "\n").trimEnd() + "\n", `${b.def.name}: run build.mjs`);
  const { renderView } = await import("@/plugins/workspace/view-template");
  const viewMay = await viewRights();
  const blocks = pkg.blocks.map((b) => ({ params: [], description: "", ...b.def }));
  for (const b of pkg.blocks) {
    const r = renderView(b.def.template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data: {}, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks: blocks as never });
    assert.deepEqual(r.errors.filter((e) => !/props\./.test(e.message)), [], b.def.name);
    for (const m of b.def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), `${b.def.name}: a view can't read ${m[1]} by itself`);
    for (const m of b.def.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), `${b.def.name}: a button can't do ${m[1]}`);
  }
});

test("guided steps: from the manifests of the plugins that are on, in the template's order, a step nobody brings skipped", { skip: skipTeam }, async () => {
  await teamSetup();
  const { guidedSteps } = await import("@/lib/setup/steps");
  const reg = await import("@/lib/ext/registry");
  const steps = guidedSteps(["gitlab-projects", "nobody-brings-this", "jira-connect"]);
  assert.deepEqual(steps.map((s) => s.id), ["gitlab-projects", "jira-connect"]);
  assert.deepEqual(steps.map((s) => s.plugin), ["team-setup", "team-setup"]);
  assert.equal(steps[1].block, "team-setup.jira-connect");
  assert.equal(steps[1].label, "Jira & Confluence");
  reg.setEnabled("team-setup", false);
  assert.deepEqual(guidedSteps(["gitlab-projects", "jira-connect"]), [], "a plugin that is off brings none");
  reg.setEnabled("team-setup", true);
});

test("a check: a dotted path in the answer — true, a text, a number, a list with something —, ! its opposite, joined by &&", async () => {
  const { holds, valueAt } = await import("@/plugins/workspace/flows/view-actions");
  const a = { board: { href: "/workspace/agents-board" }, team: true, seen: false, boards: [], n: 0, connected: { user: "ann" } };
  assert.equal(valueAt(a, "board.href"), "/workspace/agents-board");
  assert.equal(holds(a, "board"), true);
  assert.equal(holds(a, "connected"), true);
  assert.equal(holds(a, "boards"), false, "an empty list");
  assert.equal(holds(a, "n"), false);
  assert.equal(holds(a, "team && !seen"), true);
  assert.equal(holds({ ...a, seen: "2026-12-13" }, "team && !seen"), false);
  assert.equal(holds(a, "nothing.there"), false);
  assert.equal(holds(a, ""), false);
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

test("the agents board: made once when the template is taken (a favorite, at /workspace/agents-board), the one there taken after that; Today's card until it's dismissed", { skip: skipTeam }, async () => {
  await teamSetup();
  const { agentsBoard, ensureAgentsBoard } = await import("@/plugins/workspace/agents-board");
  const { getDatabase } = await import("@/plugins/workspace/store");
  const { guidedSteps, startSteps, stepDone, stepNext } = await import("@/lib/setup/steps");
  const { shownTodayCards } = await import("@/lib/today/cards");
  const { hostCandidates } = await import("@/rsi/slots");
  const { doViewAction } = await import("@/plugins/workspace/flows/view-actions");
  const [step] = guidedSteps(["agents-board"]);
  assert.equal(agentsBoard(), null);
  assert.deepEqual(await shownTodayCards(), [], "no card without a board");
  assert.equal(await stepDone(step), false);
  assert.equal(await stepNext(step), null);

  assert.deepEqual(await startSteps([step]), []);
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
  assert.equal(await stepDone(step), true);
  assert.deepEqual(await stepNext(step), { href: "/workspace/agents-board", label: "Open the agents board" });

  assert.deepEqual(await shownTodayCards(), [{ plugin: "team-setup", id: "agents-board", block: "team-setup.agents-board-card" }]);
  // (Today draws it through its adaptive slot: the same card, with its weight and why)
  assert.deepEqual((await hostCandidates("today.cards")).map((c) => [c.id, c.block, c.weight]), [["team-setup.agents-board", "team-setup.agents-board-card", 2]]);
  await doViewAction("workspace.agents-board-seen");
  assert.deepEqual(await shownTodayCards(), [], "Got it");
  assert.deepEqual(await hostCandidates("today.cards"), [], "Got it — in the slot too");
});

test("GitLab's address: this account's, else GITLAB_URL from .env (used as it is, the file read anew), else GitLab.com; saving one makes it the account's", async () => {
  process.env.ZEFF_ENV_DIR = envDir;
  const { gitlabAddress, getGitlabSettings, updateGitlabSettings } = await import("@/lib/gitlab/store");
  const env = path.join(envDir, ".env");
  const had = fs.existsSync(env) ? fs.readFileSync(env, "utf8") : null;
  fs.writeFileSync(env, "GITLAB_URL=https://git.from-env.test/\n");
  assert.deepEqual(gitlabAddress(), { base: "https://git.from-env.test", from: "env-file" });
  assert.equal(getGitlabSettings().baseUrl, "https://git.from-env.test", "the sync and the agents use it");
  updateGitlabSettings({ syncMinutes: 30 });
  assert.equal(gitlabAddress().from, "env-file", "another setting saved: the address is still .env's");
  updateGitlabSettings({ baseUrl: "https://gitlab.com" });
  assert.deepEqual(gitlabAddress(), { base: "https://gitlab.com", from: "account" }, "GitLab.com saved on purpose wins over .env");
  if (had === null) fs.rmSync(env);
  else fs.writeFileSync(env, had);
});

test("what a view ticks: boards by their number, projects by their path, a project's own board", async () => {
  const { boardOf } = await import("@/plugins/jira/flow-actions");
  const { projectsOf, boardFor } = await import("@/plugins/gitlab/flow-actions");
  assert.deepEqual(boardOf(12), { id: 12, name: "" });
  assert.deepEqual(boardOf("12"), { id: 12, name: "" });
  assert.deepEqual(boardOf("12|scrum|Shop | Team"), { id: 12, name: "Shop | Team", type: "scrum" });
  assert.deepEqual(boardOf({ id: "7", name: "Ops", type: "kanban" }), { id: 7, name: "Ops", type: "kanban" });
  assert.equal(boardOf("x"), null);
  assert.equal(boardOf(0), null);
  assert.deepEqual(projectsOf(["web/shop", { path: "web/api", ssh: "git@x:web/api.git" }]), [{ path: "web/shop" }, { path: "web/api", ssh: "git@x:web/api.git" }]);
  assert.deepEqual(projectsOf("web/shop, web/api"), [{ path: "web/shop" }, { path: "web/api" }]);
  assert.equal(boardFor({ "board:web/shop": "12" }, "web/shop"), 12);
  assert.equal(boardFor({ "web/shop": "" }, "web/shop"), null, "none picked on purpose");
  assert.equal(boardFor({ "board:web/api": "7" }, "web/shop"), undefined, "not named: the board for all");
  assert.equal(boardFor(null, "web/shop"), undefined);
});

test("a board followed: its database in the Workspace at once (Jira's columns, else by status category) — before its tickets are read; the step links to it", async () => {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "jira", "jira-lage"] as const) setInstalled(id, true);
  const setup = await import("@/plugins/jira/setup");
  assert.equal(await setup.chooseBoards([{ id: 41, name: "Shop", type: "kanban" }]), 1);
  assert.equal((await setup.followedBoards()).find((b) => b.id === 41)?.href, null, "not made yet");
  assert.deepEqual(await setup.boardDatabasesNow(), {});
  const shop = (await setup.followedBoards()).find((b) => b.id === 41);
  assert.match(shop?.href ?? "", /^\/workspace\/\S+$/);
  const { jiraBoardDatabase } = await import("@/plugins/jira-lage/to-workspace");
  const { getDatabase } = await import("@/plugins/workspace/store");
  const db = jiraBoardDatabase("jira-41");
  assert.ok(db, "the board's database");
  assert.equal(getDatabase(db!)?.page.title, "Shop");
  // (made once: again, it is the same one)
  await setup.boardDatabasesNow();
  assert.equal(jiraBoardDatabase("jira-41"), db);
});
