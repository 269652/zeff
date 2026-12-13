import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

const dataDir = setupTempData();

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

type Rule = { id: string; state: string; how: string; why?: string; checked: boolean; sources: unknown[] };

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
  assert.deepEqual([rule("ai-known").state, rule("ai-known").how], ["ok", "checked"]);
  assert.equal(rule("one-ai").state, "fail");
  assert.match(rule("one-ai").why ?? "", /Not on no-such-ai/, "the check's own words say why");
  assert.deepEqual([rule("privacy-course").state, rule("privacy-course").checked, rule("privacy-course").sources.length], ["open", false, 1]);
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
  assert.deepEqual([(await rule()).state, (await rule()).how], ["ok", "ticked"]);
  await assert.rejects(act("compliance.tick", { id: "ai-known" }, "click"), /checks .* itself/);
  await assert.rejects(act("compliance.tick", { id: "nope" }, "click"), /no rule/);
  await act("compliance.tick", { id: "privacy-course", on: "false" }, "click");
  assert.equal((await rule()).state, "open");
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

test("the header's slot: the Compliance plugin's shield — there while there are rules, a red dot while one fails or waits; its block draws without an error and asks only what a view may", { skip: skipWithoutRepo("compliance") }, async () => {
  fs.writeFileSync(file, RULES);
  const { parseManifest } = await import("@/lib/ext/manifest");
  const parsed = parseManifest(fs.readFileSync(path.join(repoPlugin("compliance"), "zeff-plugin.json"), "utf8"));
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  const dir = path.join(dataDir, "ext-plugins");
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("compliance"), path.join(dir, "compliance"), { recursive: true });
  await act("compliance.rules");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("compliance", true);
  const { shownHeaderItems } = await import("@/os/header-items");
  assert.deepEqual(
    (await shownHeaderItems()).map((i) => [i.plugin, i.id, i.block, i.alert]),
    [["compliance", "rules", "compliance.panel", true]],
  );
  // (no rules: no shield)
  fs.rmSync(file);
  assert.deepEqual(await shownHeaderItems(), []);
  // (its block: in its package, as blocks/panel.html says — build.mjs was run)
  const pkg = JSON.parse(fs.readFileSync(path.join(repoPlugin("compliance"), "compliance.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const panel = pkg.blocks.find((b) => b.def.name === "compliance.panel");
  assert.ok(panel, "the package brings compliance.panel");
  assert.equal(panel.def.template, fs.readFileSync(path.join(repoPlugin("compliance"), "blocks", "panel.html"), "utf8").replace(/\r\n/g, "\n").trimEnd() + "\n", "run build.mjs");
  fs.writeFileSync(file, RULES);
  const answer = await act("compliance.rules");
  const { renderView } = await import("@/plugins/workspace/view-template");
  const { viewMay } = await import("@/os/rights");
  for (const data of [{}, { c: { there: false } }, { c: answer }]) {
    const r = renderView(panel.def.template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks: [{ params: [], description: "", ...panel.def }] as never });
    assert.deepEqual(r.errors, [], JSON.stringify(data).slice(0, 40));
  }
  for (const m of panel.def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), `a view can't read ${m[1]} by itself`);
  for (const m of panel.def.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), `a button can't do ${m[1]}`);
  // (every text it draws has its German and Spanish)
  const { templateWords } = await import("@/plugins/workspace/view-template");
  for (const lang of ["de", "es"]) {
    const texts = JSON.parse(fs.readFileSync(path.join(repoPlugin("compliance"), "i18n", `${lang}.json`), "utf8")) as Record<string, string>;
    for (const w of templateWords(panel.def.template)) assert.ok(texts[w], `${lang}: “${w}”`);
  }
});
