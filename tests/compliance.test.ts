import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ROOT, setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

const dataDir = setupTempData();
// (the AI: a stand-in answering with FAKE_CLAUDE_OUTPUT — no Claude, no cost)
process.env.CLAUDE_CLI = path.join(ROOT, "tests", "fake-claude-json.mjs");
const promptFile = path.join(dataDir, "prompt.txt");
process.env.FAKE_CLAUDE_PROMPT_FILE = promptFile;
const CONF_TOKEN = "conf-test-credential-0123456789";
const CONF_PAGE = { id: "11", title: "KI-Richtlinie", _links: { webui: "/display/HR/KI" }, space: { name: "HR" }, version: { when: "2026-11-01T09:00:00.000Z" }, body: { storage: { value: "<p>Nur <b>GitHub Copilot</b> ist erlaubt.</p><ac:structured-macro ac:name=\"info\"/>" } } };

/**
 * Compliance: the rules of compliance.yaml beside Zeff, each with its mark — checked by Zeff where a rule has a check (an action a view
 * may do by itself, and where its answer holds), ticked by you where it hasn't (the tick stays); the two checks the kernel has for it
 * (which AI does the work, that no stored credential reaches an AI); and the header's slot a plugin fills (manifest headerItems — the
 * Compliance plugin's shield, zeff-plugins/plugins/compliance).
 */

const RULES = `
version: 1
company: Example Corp
updated: 2026-12-01
categories:
  ai: AI use
  training: Courses
checks:
  any-ai: &any-ai { do: ai.providers, is: ok }
  nowhere: &nowhere { do: ai.providers, with: { only: no-such-ai }, is: ok }
rules:
  - id: ai-known
    category: ai
    title: Zeff's AI is known
    check: *any-ai
  - id: one-ai
    category: ai
    title: Only an AI nobody has
    rule: Everything goes to no-such-ai.
    check: [*any-ai, *nowhere]
  - id: privacy-course
    category: training
    title: Privacy course done
    link: "https://learning.example.com/privacy"
    sources: [{ title: Policy, url: "https://intranet.example.com/privacy", updated: 2026-11-01 }]
  - id: privacy-course
    category: training
    title: The same id again (left out)
  - id: no-title
    category: training
`;

const file = path.join(dataDir, "compliance.yaml");
process.env.ZEFF_COMPLIANCE_FILE = file;

async function act(name: string, input: Record<string, unknown> = {}, how: "auto" | "click" = "auto"): Promise<Record<string, unknown>> {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "llm"] as const) setInstalled(id, true);
  await import("@/plugins/contributions");
  const { doViewAction } = await import("@/plugins/workspace/flows/view-actions");
  return (await doViewAction(name, input, how === "auto" ? { auto: true } : {})) as Record<string, unknown>;
}

type Rule = { id: string; mark: string; how: string; why?: string; checked: boolean; sources: unknown[] };

test("compliance.rules: none without the file; the file's rules (anchors, a list of checks, a second id left out) with their marks", async () => {
  fs.rmSync(file, { force: true });
  assert.equal((await act("compliance.rules")).there, false);
  fs.writeFileSync(file, RULES);
  const quick = await act("compliance.rules", { marks: false });
  assert.deepEqual([quick.there, quick.count, quick.company], [true, 3, "Example Corp"]);
  assert.equal(quick.categories, undefined, "the quick answer checks nothing");
  const r = await act("compliance.rules");
  const cats = r.categories as { id: string; label: string; count: number; failing: number; open: number; rules: Rule[] }[];
  assert.deepEqual(cats.map((c) => [c.id, c.label, c.count, c.failing, c.open]), [["ai", "AI use", 2, 1, 0], ["training", "Courses", 1, 0, 1]]);
  const rule = (id: string) => cats.flatMap((c) => c.rules).find((x) => x.id === id)!;
  assert.deepEqual([rule("ai-known").mark, rule("ai-known").how], ["ok", "checked"]);
  assert.equal(rule("one-ai").mark, "fail");
  assert.match(rule("one-ai").why ?? "", /Not on no-such-ai/, "the check's own words say why");
  assert.deepEqual([rule("privacy-course").mark, rule("privacy-course").checked, rule("privacy-course").sources.length], ["open", false, 1]);
  assert.deepEqual([r.count, r.ok, r.failing, r.open, r.all], [3, 1, 1, 1, false]);
});

test("compliance.tick: a rule without a check ticked (it stays), taken back; a checked one or an unknown one refused; a button may, a view by itself not", async () => {
  fs.writeFileSync(file, RULES);
  const { viewMay } = await import("@/os/rights");
  await act("compliance.rules");
  assert.equal(viewMay("compliance.tick", "click"), true);
  assert.equal(viewMay("compliance.tick", "view"), false);
  for (const name of ["compliance.rules", "ai.providers", "ai.guard"]) assert.equal(viewMay(name, "view"), true, name);
  const ticked = await act("compliance.tick", { id: "privacy-course" }, "click");
  assert.match(String(ticked.ticked), /^\d{4}-/);
  const rule = async () => ((await act("compliance.rules")).categories as { rules: Rule[] }[]).flatMap((c) => c.rules).find((x) => x.id === "privacy-course")!;
  assert.deepEqual([(await rule()).mark, (await rule()).how], ["ok", "ticked"]);
  await assert.rejects(act("compliance.tick", { id: "ai-known" }, "click"), /checks .* itself/);
  await assert.rejects(act("compliance.tick", { id: "nope" }, "click"), /no rule/);
  await act("compliance.tick", { id: "privacy-course", on: "false" }, "click");
  assert.equal((await rule()).mark, "open");
});

test("compliance.attach: checks matched to the rules without checks of their own (no new gathering) — Zeff checks them from then on, until the rules or Zeff's checks change; only by a flow", async () => {
  fs.writeFileSync(file, RULES);
  const { viewMay } = await import("@/os/rights");
  assert.equal(viewMay("compliance.attach", "view"), false);
  assert.equal(viewMay("compliance.attach", "click"), false, "a flow's step, not a button's");
  const before = await act("compliance.rules", { marks: false });
  assert.equal(before.matched, false, "a rule without a check, never matched");
  assert.deepEqual((before.toMatch as { id: string }[]).map((r) => r.id), ["privacy-course"], "only the rules without checks of their own");
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  const attach = (rules: unknown) => flowAction("compliance.attach")!.run({ rules }, {} as never) as Promise<Record<string, unknown>>;
  const out = await attach(
    JSON.stringify([
      { id: "privacy-course", check: [{ do: "ai.providers", is: "ok" }, { do: "db.insert", with: { database: "x" }, is: "ok" }] },
      { id: "ai-known", check: [{ do: "ai.guard", is: "ok" }] },
      { id: "nope", check: [{ do: "ai.guard", is: "ok" }] },
    ]),
  );
  assert.deepEqual([out.attached, out.checks, out.dropped], [1, 1, 1], "a check that isn't a view's read left out; a rule with checks of its own, or none such, untouched");
  const r = await act("compliance.rules");
  const rule = (id: string) => (r.categories as { rules: (Rule & { verified: { text: string }[] })[] }[]).flatMap((c) => c.rules).find((x) => x.id === id)!;
  assert.deepEqual([rule("privacy-course").checked, rule("privacy-course").mark, rule("privacy-course").how], [true, "ok", "checked"], "Zeff checks it now");
  assert.ok(rule("privacy-course").verified.length, "and says what it verified");
  assert.equal(rule("ai-known").checked, true);
  assert.equal(r.matched, true);
  await assert.rejects(act("compliance.tick", { id: "privacy-course" }, "click"), /checks .* itself/);
  // (a rule's words changed: matched again — its checks stay meanwhile)
  fs.writeFileSync(file, RULES.replace("title: Privacy course done", "title: Privacy course done\n    rule: Do it every year."));
  const changed = await act("compliance.rules", { marks: false });
  assert.equal(changed.matched, false);
  assert.equal((await act("compliance.rules")).ok, 2);
  // (none fits: matched all the same — and the rule waits for your tick)
  await attach({ rules: [] });
  const none = await act("compliance.rules");
  assert.deepEqual([none.matched, none.open], [true, 1]);
  // (rules written down anew: what was matched to the old ones is gone; written down with the checks Zeff has: matched)
  await attach([{ id: "privacy-course", check: [{ do: "ai.guard", is: "ok" }] }]);
  await flowAction("compliance.save")!.run({ rules: { rules: [{ id: "privacy-course", category: "training", title: "Privacy course done" }] }, from: "Confluence", matched: true }, {} as never);
  const saved = await act("compliance.rules");
  assert.deepEqual([saved.matched, saved.open, saved.checked], [true, 1, 0]);
  await flowAction("compliance.save")!.run({ rules: { rules: [] } }, {} as never);
  assert.equal((await act("compliance.rules", { marks: false })).matched, false, "the file's rules: not matched after the account's were forgotten");
  fs.writeFileSync(file, RULES);
});

test("ai.providers: each AI task's AI; only= holds when all run there, and says which don't", async () => {
  const r = await act("ai.providers");
  const tasks = r.tasks as { id: string; provider: string }[];
  assert.ok(tasks.length > 3, "the AI tasks are listed");
  assert.equal(r.ok, true, "no only=: nothing to hold to");
  const providers = r.providers as string[];
  const one = await act("ai.providers", { only: providers[0] });
  assert.equal(one.ok, providers.length === 1);
  const none = await act("ai.providers", { only: "no-such-ai" });
  assert.equal(none.ok, false);
  assert.match(String(none.why), /^Not on no-such-ai: /);
});

test("a rule that isn't kept, put right: ai.providers says how (ai.use), compliance.rules offers it, compliance.fix moves every AI task onto the approved AI — on a click, never by a view itself", async () => {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["claude-cli", "copilot-cli"] as const) setInstalled(id, true);
  const { updateAppSettings } = await import("@/lib/ai");
  updateAppSettings({ aiProvider: "claude" });
  const { getLlmSettings, saveLlmSettings } = await import("@/plugins/llm/settings");
  saveLlmSettings({ instructions: "Be brief.", context: "", tasks: { briefing: { provider: "claude", model: "opus" }, recap: { provider: "copilot", model: "gpt-5.4" } } as never });
  const off = await act("ai.providers", { only: "copilot" });
  assert.equal(off.ok, false);
  assert.deepEqual(off.fix, { do: "ai.use", with: { provider: "copilot" }, label: "Everything on GitHub Copilot CLI" }, "its answer says how to put it right");
  const offLines = off.verified as { ok: boolean; text: string }[];
  assert.deepEqual(offLines.map((v) => v.ok), [false, false]);
  assert.match(offLines[0].text, /^\d+ of \d+ AI tasks run on GitHub Copilot CLI — /);
  assert.equal(offLines[1].text, "The default AI (Settings → AI): Claude Code CLI");
  fs.writeFileSync(file, `categories: { ai: AI }
rules:
  - { id: copilot-only, category: ai, title: Only Copilot, check: { do: ai.providers, with: { only: copilot }, is: ok } }
  - { id: course, category: ai, title: A course }
`);
  const { viewMay } = await import("@/os/rights");
  for (const name of ["ai.use", "compliance.fix"]) assert.deepEqual([viewMay(name, "click"), viewMay(name, "view")], [true, false], name);
  const marks = async () => ((await act("compliance.rules")).categories as { rules: (Rule & { fix: string })[] }[]).flatMap((c) => c.rules);
  const before = await marks();
  assert.deepEqual(before.map((x) => [x.id, x.mark, x.fix]), [["copilot-only", "fail", "Everything on GitHub Copilot CLI"], ["course", "open", ""]]);
  await assert.rejects(act("compliance.fix", { id: "course" }, "click"), /can't check/);
  const fixed = await act("compliance.fix", { id: "copilot-only" }, "click");
  assert.equal(fixed.mark, "ok", JSON.stringify(fixed));
  assert.match(String(fixed.what), /AI tasks moved to GitHub Copilot/);
  const on = await act("ai.providers", { only: "copilot" });
  assert.equal(on.ok, true, "every task on Copilot now");
  assert.deepEqual((on.verified as { ok: boolean; text: string }[]).map((v) => [v.ok, v.text.replace(/^All \d+/, "All N")]), [[true, "All N AI tasks run on GitHub Copilot CLI"], [true, "The default AI (Settings → AI): GitHub Copilot CLI"]]);
  const s = getLlmSettings();
  assert.deepEqual([s.instructions, s.tasks.briefing, s.tasks.recap], ["Be brief.", undefined, { provider: "copilot", model: "gpt-5.4" }], "a task of another AI follows the default, one of Copilot keeps its model, your instructions stay");
  assert.equal((await marks())[0].mark, "ok");
  assert.match(String((await act("compliance.fix", { id: "copilot-only" }, "click")).what), /kept already/);
  await assert.rejects(act("ai.use", { provider: "no-such-ai" }, "click"), /provider: one of/);
  setInstalled("copilot-cli", false);
  updateAppSettings({ aiProvider: "claude" });
  await assert.rejects(act("ai.use", { provider: "copilot" }, "click"), /isn't set up here/);
});

test("ai.use with a model moves the agents too: every step of every agents board, the cards' models — the cards then take the new AI", async () => {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["claude-cli", "copilot-cli", "workspace"] as const) setInstalled(id, true);
  const { updateAppSettings, getAppSettings } = await import("@/lib/ai");
  updateAppSettings({ aiProvider: "claude" });
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const dbId = j.createJobsDatabase(null, "KI-Wechsel");
  const d0 = w.getDatabase(dbId)!;
  const claude = { provider: "claude" as const, model: "sonnet" };
  const team = j.DEFAULT_TEAM.map((a) => ({ ...a, ...claude }));
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, ...(d0.schema.agents ?? {}), planning: true, plan: claude, team, after: [{ id: "testing", name: "Testing", steps: [{ id: "s1", kind: "agent", name: "Auf Test prüfen", instruction: "x", ...claude }, { id: "s2", kind: "manual", name: "Abgenommen" }] }] } as never });
  const job = j.addJob(dbId, { title: "Karte", instruction: "x" });
  const { keepJobModel, jobModel } = await import("@/plugins/workspace/job-model");
  keepJobModel(job, "opus");

  const r = await act("ai.use", { provider: "copilot", model: "gpt-6-luna" }, "click");
  assert.equal(getAppSettings().aiProvider, "copilot");
  assert.equal(getAppSettings().copilotModel, "gpt-6-luna");
  const a = w.getDatabase(dbId)!.schema.agents!;
  const luna = { provider: "copilot", model: "gpt-6-luna" };
  assert.deepEqual([a.plan, a.work], [luna, luna]);
  assert.ok(a.team!.every((x) => x.provider === "copilot" && x.model === "gpt-6-luna"), JSON.stringify(a.team));
  assert.deepEqual(a.after![0].steps.map((s) => [s.provider ?? null, s.model ?? null]), [["copilot", "gpt-6-luna"], [null, null]], "an agent step moves, a step you tick has no AI");
  assert.equal(jobModel(job), null, "the card's model was Claude's: the step's from now on");
  assert.match(String(r.what), /Agents: \d+ steps on 1 boards, 1 cards/);
  const again = await act("ai.use", { provider: "copilot", model: "gpt-6-luna" }, "click");
  assert.deepEqual((again.agents as { steps: number }).steps, 0, "already there: nothing moves");
  updateAppSettings({ aiProvider: "claude" });
  w.deletePage(dbId);
});

test("the AI switch plugin: its header button's block draws without an error, reads ai.providers by itself, moves everything with ai.use on a click", { skip: skipWithoutRepo("ai-switch") }, async () => {
  const { parseManifest } = await import("@/lib/ext/manifest");
  const parsed = parseManifest(fs.readFileSync(path.join(repoPlugin("ai-switch"), "zeff-plugin.json"), "utf8"));
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  assert.deepEqual(parsed.manifest.contributes.headerItems.map((h) => h.block), ["ai-switch.panel"]);
  const pkg = JSON.parse(fs.readFileSync(path.join(repoPlugin("ai-switch"), "ai-switch.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const { renderView } = await import("@/plugins/workspace/view-template");
  const { viewMay } = await import("@/os/rights");
  for (const b of pkg.blocks) {
    const data = { a: { providers: ["claude", "copilot"], verified: [{ ok: true, text: "The AI tasks run on: Claude, Copilot" }] } };
    const r = renderView(b.def.template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, {});
    assert.deepEqual(r.errors, [], b.def.name);
    for (const m of b.def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), m[1]);
    for (const m of b.def.template.matchAll(/<button\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), m[1]);
  }
});

test("secrets.written: a stored credential written out in a block, a flow or a plugin's file is found — where, never which", async () => {
  const { setSecret } = await import("@/kernel/secrets");
  const { forgetCredentials } = await import("@/plugins/credentials");
  const token = "zeff-written-credential-9876543210";
  setSecret("COMPLIANCE_WRITTEN_TOKEN", token);
  forgetCredentials();
  assert.equal((await act("secrets.written")).ok, true);
  const bs = await import("@/plugins/workspace/block-store");
  bs.saveBlock({ name: "leaky.card", template: `<text>key ${token}</text>` });
  const dir = path.join(dataDir, "written-plugins");
  fs.mkdirSync(path.join(dir, "leaky", "lambdas"), { recursive: true });
  fs.writeFileSync(path.join(dir, "leaky", "lambdas", "x.mjs"), `export const key = "${token}";`);
  const was = process.env.ZEFF_PLUGINS_DIR;
  process.env.ZEFF_PLUGINS_DIR = dir;
  try {
    const r = await act("secrets.written");
    assert.equal(r.ok, false);
    assert.deepEqual(r.places, [{ kind: "block", name: "leaky.card" }, { kind: "plugin", name: "leaky/lambdas/x.mjs" }]);
    assert.match(String(r.why), /block “leaky\.card”/);
    assert.ok(!JSON.stringify(r).includes(token), "the answer never holds a credential");
  } finally {
    if (was === undefined) delete process.env.ZEFF_PLUGINS_DIR;
    else process.env.ZEFF_PLUGINS_DIR = was;
    await bs.deleteBlock("leaky.card");
  }
  assert.equal((await act("secrets.written")).ok, true);
});

test("ai.reach and ai.unattended: the AI agents that reach the connected systems (only those) and those that change code by themselves — each named, with whether it starts alone", async () => {
  const { getSqlite } = await import("@/db");
  getSqlite().prepare("delete from usage_days").run();
  const { setSecret } = await import("@/kernel/secrets");
  setSecret("JIRA_URL", "");
  setSecret("CONFLUENCE_URL", "");
  assert.deepEqual([(await act("ai.reach")).ok, (await act("ai.reach")).connected], [true, []], "nothing connected: nothing to reach");
  setSecret("JIRA_URL", "https://jira.example.invalid");
  assert.equal((await act("ai.reach", { systems: "jira" })).ok, true, "connected, no agent");
  assert.equal((await act("ai.unattended")).ok, true);
  const w = await import("@/plugins/workspace/store");
  const { createRoutine } = await import("@/plugins/workspace/routines");
  const page = w.createPage({ title: "Nightly reviewer" });
  createRoutine(page, "agent", { enabled: true, triggers: [{ kind: "schedule", at: "02:00" }] });
  const board = w.createPage({ title: "Dev board", kind: "database", schema: { properties: [], views: [], agents: { auto: true, autopilot: true, parallel: 1, perDay: 3 } } as never });
  assert.ok(board);
  const r = await act("ai.reach", { systems: "jira, gitlab" });
  assert.equal(r.ok, false);
  assert.deepEqual(r.connected, ["jira"], "GitLab isn't connected here: not counted");
  assert.deepEqual((r.paths as { via: string; name: string; systems: string[]; auto: boolean }[]).map((p) => [p.via, p.name, p.systems.join(","), p.auto]), [["agent", "Nightly reviewer", "jira", true], ["board", "Dev board", "jira", true]]);
  assert.match(String(r.why), /^AI agents reach jira: agent “Nightly reviewer” \(by itself\)/);
  // Agents that start by themselves: their work waits for your click (push, merge request, merge) — kept.
  const u = await act("ai.unattended");
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(u.starts, [{ via: "board", name: "Dev board" }, { via: "agent", name: "Nightly reviewer" }]);
  // A Claude worker that may push by itself (bypass): code gets in without your click.
  const { updateAppSettings, getAppSettings } = await import("@/lib/ai");
  const was = getAppSettings().workPermissionMode;
  updateAppSettings({ workPermissionMode: "bypassPermissions" });
  const b = await act("ai.unattended");
  updateAppSettings({ workPermissionMode: was });
  assert.equal(b.ok, false);
  assert.match(String(b.why), /^Code may get in without your click: Work: Claude's runs bypass every permission/);
  // (an AI from outside on Zeff's MCP that read the tickets)
  getSqlite().prepare("insert into usage_days (day, kind, name, ref, via, n, fails, ms) values (?, 'tool', 'ticket_brief', '', 'session', 4, 0, 0)").run(new Date().toISOString().slice(0, 10));
  assert.ok(((await act("ai.reach", { systems: "jira" })).paths as { via: string }[]).some((p) => p.via === "mcp"));
  for (const name of ["ai.reach", "ai.unattended", "secrets.written"]) assert.equal((await import("@/os/rights")).viewMay(name, "view"), true, name);
  w.archivePage?.(page);
  w.archivePage?.(board);
  setSecret("JIRA_URL", "");
});

test("ai.instructions and ai.instruct: whether every AI agent is told a rule — Zeff's house rules for its workers and each repository's AGENTS.md, each said in what was verified; added where it's missing on a click", async () => {
  const { updateWorkSettings, getWorkSettings } = await import("@/lib/work/store");
  updateWorkSettings({ instructions: "Write tests first." });
  // A repository Zeff knows, without an AGENTS.md.
  const repoDir = path.join(dataDir, "repo-a");
  fs.mkdirSync(repoDir, { recursive: true });
  (await import("node:child_process")).execFileSync("git", ["init", "-q", repoDir]);
  const { saveRepo } = await import("@/lib/repos");
  saveRepo({ name: "repo-a", path: repoDir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  const says = "Never hardcode or commit secrets — use environment variables or a secrets store.";
  const no = await act("ai.instructions", { says });
  assert.equal(no.ok, false);
  assert.deepEqual(no.verified, [{ ok: false, text: "House rules for every AI worker (Work): don't say it" }, { ok: false, text: "AGENTS.md in repo-a: missing" }]);
  assert.deepEqual(no.fix, { do: "ai.instruct", with: { text: says }, label: "Tell every AI agent" });
  const { viewMay } = await import("@/os/rights");
  assert.deepEqual([viewMay("ai.instruct", "click"), viewMay("ai.instruct", "view"), viewMay("ai.instructions", "view")], [true, false, true]);
  const did = await act("ai.instruct", { text: says }, "click");
  assert.deepEqual(did.added, ["the house rules for every AI worker", "AGENTS.md in repo-a"]);
  assert.equal(getWorkSettings().instructions, `Write tests first.\n- ${says}`, "added under what was there");
  assert.equal(fs.readFileSync(path.join(repoDir, "AGENTS.md"), "utf8"), `# Instructions for AI agents\n\n- ${says}\n`);
  const yes = await act("ai.instructions", { says: says.toUpperCase().replace(/\.$/, "") });
  assert.equal(yes.ok, true, "its words, case and the end's dot aside");
  assert.deepEqual(yes.verified, [{ ok: true, text: "House rules for every AI worker (Work): say it" }, { ok: true, text: "AGENTS.md in repo-a: says it" }]);
  assert.deepEqual((await act("ai.instruct", { text: says }, "click")).added, [], "not twice");
  // An AGENTS.md of its own keeps what it says; the rule goes under it.
  fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "# Team rules\n\nUse pnpm.\n");
  await act("ai.instruct", { text: says }, "click");
  assert.equal(fs.readFileSync(path.join(repoDir, "AGENTS.md"), "utf8"), `# Team rules\n\nUse pnpm.\n\n- ${says}\n`);
  // As a rule's check: ✗ with what was verified and the fix, put right by compliance.fix.
  updateWorkSettings({ instructions: "" });
  fs.writeFileSync(file, `categories: { code: Code }
rules:
  - { id: no-secrets-in-code, category: code, title: Never hardcode or commit secrets, check: [{ do: ai.instructions, with: { says: "${says}" }, is: ok }, { do: secrets.written, is: ok }] }
`);
  const rule = async () => ((await act("compliance.rules")).categories as { rules: (Rule & { fix: string; verified: { ok: boolean; text: string }[] })[] }[])[0].rules[0];
  const before = await rule();
  assert.deepEqual([before.mark, before.fix], ["fail", "Tell every AI agent"]);
  assert.deepEqual(before.verified.map((v) => v.ok), [false, true, true], "each line of both checks, with whether it holds");
  assert.match(before.verified[2].text, /stored credentials searched for in flows, lambdas, blocks, views, routines and plugin files: none written out$/);
  await act("compliance.fix", { id: "no-secrets-in-code" }, "click");
  assert.equal((await rule()).mark, "ok");
  updateWorkSettings({ instructions: "" });
});

test("ai.guard and the prompts: a stored credential is cut out of what goes to the AI, counted — never said; one too short is counted, not cut", async () => {
  const { setSecret } = await import("@/kernel/secrets");
  const { cutCredentials, forgetCredentials } = await import("@/plugins/credentials");
  const { REDACTED } = await import("@/lib/boundaries/shared");
  forgetCredentials();
  const before = await act("ai.guard");
  const token = "zeff-test-credential-0123456789";
  setSecret("COMPLIANCE_TEST_TOKEN", token);
  forgetCredentials();
  const after = await act("ai.guard");
  assert.equal(after.credentials, Number(before.credentials) + 1);
  assert.equal(after.cut, Number(before.cut) + 1, "the new one is cut");
  assert.ok(!JSON.stringify(after).includes(token), "the answer never holds a credential");
  assert.equal(cutCredentials(`Fix the build, token ${token} — thanks`), `Fix the build, token ${REDACTED} — thanks`);
  setSecret("COMPLIANCE_TEST_PIN", "4711");
  forgetCredentials();
  const short = await act("ai.guard");
  assert.equal(short.tooShort, Number(after.tooShort) + 1);
  assert.equal(short.ok, false);
  assert.match(String(short.why), /shorter than 6 characters/);
  assert.equal(cutCredentials("Call 4711 for pizza"), "Call 4711 for pizza", "a short one isn't cut (it would cut ordinary words)");
});

test("confluence.search and confluence.page: your Confluence read with this account's token (never in the answer) — words made CQL, the pages' text, a digest for a prompt", async () => {
  const { setSecret } = await import("@/kernel/secrets");
  await assert.rejects(act("confluence.search", { words: "Compliance" }), /Confluence isn't connected/);
  setSecret("CONFLUENCE_URL", "https://confluence.example.invalid/");
  setSecret("CONFLUENCE_PERSONAL_TOKEN", CONF_TOKEN);
  const asked: { url: string; auth: string }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    asked.push({ url: String(url), auth: String((init?.headers as Record<string, string>)?.authorization ?? "") });
    const u = new URL(String(url));
    if (u.pathname === "/rest/api/content/search") return Response.json({ results: [CONF_PAGE, { ...CONF_PAGE, id: "12", title: "Datenschutz", body: { storage: { value: "<p>Keine echten Daten in Tests.</p>" } } }] });
    if (u.pathname === "/rest/api/content/11") return Response.json(CONF_PAGE);
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  try {
    const r = await act("confluence.search", { words: "Copilot, Datenschutz", text: true });
    const cql = new URL(asked[0].url).searchParams.get("cql") ?? "";
    assert.match(cql, /^type = page AND \(title ~ "Copilot" OR text ~ "Copilot" OR title ~ "Datenschutz" OR text ~ "Datenschutz"\)$/);
    assert.equal(asked[0].auth, `Bearer ${CONF_TOKEN}`);
    const results = r.results as { id: string; title: string; url: string; text: string; updated: string }[];
    assert.deepEqual(results.map((x) => [x.id, x.title, x.url, x.updated]), [["11", "KI-Richtlinie", "https://confluence.example.invalid/display/HR/KI", "2026-11-01"], ["12", "Datenschutz", "https://confluence.example.invalid/display/HR/KI", "2026-11-01"]]);
    assert.equal(results[0].text, "Nur GitHub Copilot ist erlaubt.");
    assert.match(String(r.digest), /^## KI-Richtlinie\nhttps:\/\/confluence\.example\.invalid\/display\/HR\/KI · 2026-11-01 · HR\n\nNur GitHub Copilot ist erlaubt\./);
    assert.ok(!JSON.stringify(r).includes(CONF_TOKEN), "the token is never in an answer");
    const page = await act("confluence.page", { id: "https://confluence.example.invalid/pages/viewpage.action?pageId=11" });
    assert.deepEqual([page.id, page.title, page.text], ["11", "KI-Richtlinie", "Nur GitHub Copilot ist erlaubt."]);
    await assert.rejects(act("confluence.search", {}), /words: what to look for/);
  } finally {
    globalThis.fetch = real;
  }
});

test("the Compliance plugin: on with its shield (rules or not), a red dot while one fails or waits; “Gather from Confluence” — the pages read, the rules written down by the AI with the checks Zeff can make, kept as the account's over the file, the ticks kept", { skip: skipWithoutRepo("compliance") }, async () => {
  fs.writeFileSync(file, RULES);
  const { parseManifest } = await import("@/lib/ext/manifest");
  const parsed = parseManifest(fs.readFileSync(path.join(repoPlugin("compliance"), "zeff-plugin.json"), "utf8"));
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  const dir = path.join(dataDir, "ext-plugins");
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("compliance"), path.join(dir, "compliance"), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("claude-cli", true);
  (await import("@/lib/ai")).updateAppSettings({ aiProvider: "claude" });
  await act("compliance.rules");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("compliance", true);
  const made = await (await import("@/lib/ext/plugin-app")).setUpPluginApp("compliance");
  assert.equal(made?.name, "Compliance", "its app: the page, the block, the gathering flow");
  const { shownHeaderItems } = await import("@/os/header-items");
  assert.deepEqual((await shownHeaderItems()).map((i) => [i.plugin, i.id, i.block, i.alert]), [["compliance", "rules", "compliance.panel", true]]);
  // (no rules: the shield stays — its button gathers them —, no dot)
  fs.rmSync(file);
  assert.deepEqual((await shownHeaderItems()).map((i) => [i.id, i.alert]), [["rules", false]]);

  // Gather from Confluence: the flow of its package, as the button runs it.
  fs.writeFileSync(file, RULES);
  await act("compliance.tick", { id: "privacy-course" }, "click");
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => (new URL(String(url)).pathname === "/rest/api/content/search" ? Response.json({ results: [CONF_PAGE] }) : new Response("no", { status: 404 }))) as typeof fetch;
  process.env.FAKE_CLAUDE_OUTPUT = JSON.stringify({
    company: "Example Corp",
    categories: [{ id: "ai", label: "AI tools" }, { id: "training", label: "Courses" }],
    rules: [
      { id: "copilot-only", category: "ai", title: "Only Copilot", rule: "Work goes only to GitHub Copilot.", quote: "Nur GitHub Copilot ist erlaubt.", check: [{ do: "ai.providers", with: { only: "copilot" }, is: "ok" }], sources: [{ title: "KI-Richtlinie", url: "https://confluence.example.invalid/display/HR/KI", updated: "2026-11-01" }] },
      { id: "sneaky", category: "ai", title: "A check that writes", rule: "…", check: [{ do: "db.insert", with: { database: "x" }, is: "ok" }] },
      { id: "privacy-course", category: "training", title: "Privacy course done", rule: "Do the course.", link: "https://learning.example.com/privacy" },
    ],
  });
  try {
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const run = await runFlow("compliance.gather", { words: "" });
    assert.equal(run.status, "done", JSON.stringify(run).slice(0, 400));
    assert.deepEqual(run.output, { count: 3, checked: 1, pages: 1 });
  } finally {
    globalThis.fetch = real;
  }
  const prompt = fs.readFileSync(promptFile, "utf8");
  assert.match(prompt, /Nur GitHub Copilot ist erlaubt\./, "the pages' text went to the AI");
  assert.match(prompt, /"id":"privacy-course"/, "with the current ids, to keep them");
  assert.match(prompt, /"do":"ai\.guard"/, "and the checks Zeff can make");
  assert.ok(!prompt.includes(CONF_TOKEN));
  const r = await act("compliance.rules");
  assert.deepEqual([r.own, r.from, r.company, r.count], [true, "Confluence", "Example Corp", 3], "the account's rules, over the file");
  const rules = (r.categories as { rules: Rule[] }[]).flatMap((c) => c.rules);
  const rule = (id: string) => rules.find((x) => x.id === id)!;
  assert.deepEqual([rule("copilot-only").checked, rule("copilot-only").mark], [true, "fail"], "checked by Zeff (its AI is Claude here)");
  assert.deepEqual([rule("sneaky").checked, rule("sneaky").mark], [false, "open"], "a check that isn't a view's read is left out");
  assert.deepEqual([rule("privacy-course").mark, rule("privacy-course").how], ["ok", "ticked"], "the tick stays with the id");
  assert.equal(r.matched, true, "written down with the checks Zeff has: nothing to match");

  // “Find what Zeff can check” (and every hour by itself): Zeff learned checks since the rules were written down — the AI matches the
  // rules it can't check yet with them, no new gathering; nothing new: the AI isn't asked.
  const { setPref } = await import("@/lib/prefs");
  setPref("compliance.matched", null);
  assert.equal((await act("compliance.rules", { marks: false })).matched, false);
  process.env.FAKE_CLAUDE_OUTPUT = JSON.stringify({ rules: [{ id: "sneaky", check: [{ do: "ai.guard", is: "ok" }] }, { id: "copilot-only", check: [{ do: "ai.guard", is: "ok" }] }] });
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const matching = await runFlow("compliance.match", {});
  assert.equal(matching.status, "done", JSON.stringify(matching).slice(0, 400));
  assert.deepEqual([(matching.output as { ran: boolean }).ran, (matching.output as { attached: number }).attached], [true, 1], "a rule with checks of its own stays as it is");
  const matchPrompt = fs.readFileSync(promptFile, "utf8");
  assert.match(matchPrompt, /"id":"sneaky"/, "the rules Zeff can't check yet went to the AI");
  assert.ok(!/"id":"copilot-only","category"/.test(matchPrompt), "not one it checks already");
  assert.match(matchPrompt, /"do":"ai\.instructions"/, "with the checks Zeff has");
  const matched = await act("compliance.rules");
  const now = (id: string) => (matched.categories as { rules: Rule[] }[]).flatMap((c) => c.rules).find((x) => x.id === id)!;
  assert.deepEqual([now("sneaky").checked, now("sneaky").how, matched.matched], [true, "checked", true]);
  fs.rmSync(promptFile);
  const again = await runFlow("compliance.match", {});
  assert.deepEqual(again.output, { ran: false, attached: 0 });
  assert.ok(!fs.existsSync(promptFile), "nothing new: the AI isn't asked");

  // (forgotten: the file's again)
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  await flowAction("compliance.save")!.run({ rules: { rules: [] } }, {} as never);
  assert.deepEqual([(await act("compliance.rules", { marks: false })).own, (await act("compliance.rules", { marks: false })).count], [false, 3]);

  // Its block: in its package as blocks/panel.html says (build.mjs was run), drawn without an error, asking only what a view may.
  const pkg = JSON.parse(fs.readFileSync(path.join(repoPlugin("compliance"), "compliance.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const panel = pkg.blocks.find((b) => b.def.name === "compliance.panel");
  assert.ok(panel, "the package brings compliance.panel");
  assert.equal(panel.def.template, fs.readFileSync(path.join(repoPlugin("compliance"), "blocks", "panel.html"), "utf8").replace(/\r\n/g, "\n").trimEnd() + "\n", "run build.mjs");
  const withRules = await act("compliance.rules");
  fs.rmSync(file);
  const none = await act("compliance.rules");
  const { renderView } = await import("@/plugins/workspace/view-template");
  const { viewMay } = await import("@/os/rights");
  for (const data of [{}, { c: none }, { c: withRules }]) {
    const out = renderView(panel.def.template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks: [{ params: [], description: "", ...panel.def }] as never });
    assert.deepEqual(out.errors, [], JSON.stringify(data).slice(0, 40));
    assert.deepEqual(out.warnings, [], JSON.stringify(data).slice(0, 40));
    if (data.c === withRules) {
      // (the marks themselves drawn: an <ink> each — ✗ for the one Zeff found not kept, ☑ the ticked one, ○ the one that waits)
      const inks: string[] = [];
      const walk = (n: unknown, inInk = false): void => {
        if (typeof n === "string") return void (inInk && inks.push(n));
        if (!n || typeof n !== "object") return;
        const o = n as { t?: string; c?: unknown[] };
        if (Array.isArray(n)) return n.forEach((x) => walk(x, inInk));
        (o.c ?? []).forEach((x) => walk(x, inInk || (o.t === "ink" && !!(o as { a?: { tip?: string } }).a?.tip)));
      };
      walk(out.nodes);
      const want = (withRules.categories as { rules: { mark: string; how: string }[] }[]).flatMap((c) => c.rules).map((x) => (x.mark === "fail" ? "✗" : x.mark === "open" ? "○" : x.how === "ticked" ? "☑" : "✓"));
      assert.deepEqual(inks.map((x) => x.trim()).filter((x) => /^[✓✗○☑]$/.test(x)), want, "each rule's mark is drawn");
    }
  }
  for (const m of panel.def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), `a view can't read ${m[1]} by itself`);
  for (const m of panel.def.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), `a button can't do ${m[1]}`);
  for (const m of panel.def.template.matchAll(/<button\b[^>]*\brun="([^"]+)"/g)) assert.ok((await import("@/plugins/workspace/flows/store")).flowByName(m[1]), `no flow ${m[1]}`);
  // (every text it draws has its German and Spanish)
  const { templateWords } = await import("@/plugins/workspace/view-template");
  for (const lang of ["de", "es"]) {
    const texts = JSON.parse(fs.readFileSync(path.join(repoPlugin("compliance"), "i18n", `${lang}.json`), "utf8")) as Record<string, string>;
    for (const w of templateWords(panel.def.template)) assert.ok(texts[w], `${lang}: “${w}”`);
  }
});
