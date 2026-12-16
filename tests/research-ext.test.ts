import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

/**
 * Research (zeff-plugins/plugins/research-ext): research programs a plugin chat works on by itself — its agent sees only the web and the
 * program's own functions (only: true), keeps findings (open problems, hypotheses, results …) with how they stand, and goes on by itself
 * within a budget of tokens per hour (its autopilot asks the function "next"). Built of the kit alone: a package (three databases, an app
 * view, a flow), node functions, a Python function that runs only in a container. Node.js runs on this computer here.
 */
setupTempData();
const PLUGINS = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
process.env.ZEFF_PLUGINS_DIR = PLUGINS;
const SOURCE = repoPlugin("research-ext");
const SKIP = skipWithoutRepo("research-ext");

before(async () => void (await import("@/plugins/contributions")));

after(async () => {
  (await import("@/plugins/notebook/sessions")).endAllSessions();
  fs.rmSync(PLUGINS, { recursive: true, force: true });
});

const nodeReady = async () => {
  const rt = await import("@/plugins/notebook/runtimes");
  rt.setNotebookEnabled(true);
  rt.setModeOf("node", "host");
  return (await rt.languageStatuses()).find((r) => r.id === "node")?.where === "host";
};

/** A row in one of the package's databases, by field names (a choice by its option's name). */
async function put(dbId: number, title: string, fields: Record<string, unknown>): Promise<number> {
  const store = await import("@/plugins/workspace/store");
  const props = store.getPage(dbId)!.schema!.properties;
  const cells: Record<string, unknown> = {};
  for (const [name, v] of Object.entries(fields)) {
    const p = props.find((x) => x.name === name)!;
    cells[p.id] = p.type === "select" ? p.options!.find((o) => o.name === v)!.id : v;
  }
  return store.addRow(dbId, { title, cells });
}

/** Cells of a row set by field names — what the function "lean" writes when a proof checks (it runs in a container of its own image). */
async function setCells(dbId: number, rowId: number, fields: Record<string, unknown>): Promise<void> {
  const store = await import("@/plugins/workspace/store");
  const props = store.getPage(dbId)!.schema!.properties;
  for (const [name, v] of Object.entries(fields)) {
    const p = props.find((x) => x.name === name)!;
    store.setCell(rowId, p.id, p.type === "select" ? p.options!.find((o) => o.name === v)!.id : v);
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
test("the plugin folder is valid; on, it offers its package, a click-only action to compile, and a chat that sees only its own tools", { skip: SKIP }, async () => {
  fs.cpSync(SOURCE, path.join(PLUGINS, "research-ext"), { recursive: true });
  const { checkPluginFolder } = await import("@/lib/ext/check");
  const checked = checkPluginFolder(path.join(PLUGINS, "research-ext"));
  assert.deepEqual(checked.errors, [], checked.errors.join("; "));
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "notebook", "work"]) setInstalled(id, true);
  const { setEnabled } = await import("@/lib/ext/registry");
  setEnabled("research-ext", true);
  const { listPackages } = await import("@/plugins/workspace/packages");
  assert.ok(listPackages().some((p) => p.pkg.id === "research-ext"));
  const { flowActions } = await import("@/plugins/workspace/flows/actions");
  const mine = flowActions().filter((a) => a.name.startsWith("research-ext."));
  assert.deepEqual(mine.map((a) => [a.name, a.view]), [["research-ext.compile", "click"], ["research-ext.findings", "auto"], ["research-ext.lean", "click"]], "it writes only on a click");
  // Lean: a function in a container of its own image (git and curl for its install), never on this computer itself; Lean and Mathlib
  // in a volume of the plugin's own (fast where the session's folder is shared from Windows or macOS).
  const { listFunctions } = await import("@/plugins/notebook/functions");
  assert.deepEqual(listFunctions().filter((x) => x.plugin === "research-ext" && x.image).map((x) => [x.name, x.runtime, x.image, x.volume]), [["lean", "python", "python:3.12", "/opt/lean"]]);
  const { parseManifest } = await import("@/lib/ext/manifest");
  const fn = { name: "f", runtime: "python", file: "f.py" };
  const withFn = (f: object) => parseManifest(JSON.stringify({ id: "p-x", name: "P", version: "1.0.0", apiVersion: 1, description: "x", contributes: { functions: [{ ...fn, ...f }] } }));
  assert.ok(withFn({ image: "python:3.12", volume: "/opt/lean" }).ok);
  assert.ok(!withFn({ volume: "/opt/lean" }).ok, "a volume needs an image of its own");
  assert.ok(!withFn({ image: "python:3.12", volume: "/work" }).ok && !withFn({ image: "python:3.12", volume: "/opt/../etc" }).ok, "only a folder under /opt");
  const { extChat } = await import("@/lib/work/ext-chat");
  const chat = extChat("research-ext.researcher")!;
  assert.ok(chat, "the chat is there");
  assert.equal(chat.only, true, "only its own tools: what it reads on the web can't reach your data");
  assert.deepEqual(chat.tools.sort(), ["web_fetch", "web_search", "workspace_call_function", "workspace_functions"]);
  assert.equal(chat.autopilot?.function, "next");
  // The rules: every value the context gives has its place, and the program's id is the key (there even when the context fails).
  const rules = fs.readFileSync(path.join(SOURCE, "researcher.md"), "utf8");
  for (const name of ["key", "plugin", "title", "question", "status", "synthesisBlock", "findingsBlock", "contextError"]) assert.ok(rules.includes(`{{${name}}}`), name);
  assert.ok(!rules.includes("{{program}}"));
});

test("installed: its own tests pass, and it asks to read and write only its own databases", { skip: SKIP }, async (t) => {
  if (!(await nodeReady())) return t.skip("Node.js cannot run on this computer here");
  const life = await import("@/plugins/workspace/package-life");
  const pkg = (await life.findOffered("research-ext"))!;
  assert.deepEqual(life.packagePermissions(pkg).plugins, ["notebook"]);
  assert.deepEqual(life.checkRequirements(pkg), []);
  const r = await life.installTracked(pkg, null, { allow: true });
  assert.ok(r.remembered);
  assert.equal(r.tests.length, 11);
  assert.deepEqual(r.tests.filter((x) => !x.ok), [], JSON.stringify(r.tests));
  const { declaredFunctions } = await import("@/plugins/notebook/functions");
  const needs = declaredFunctions().filter((f) => f.plugin === "research-ext").flatMap((f) => f.needs);
  assert.deepEqual([...new Set(needs.map((n) => n.replace(/^(write:)?database:/, "")))].sort(), ["@research-ext.i2", "@research-ext.i3"], "nothing beyond its programs and findings");
  (await import("@/plugins/notebook/grants")).grantNeeds("research-ext", needs);
});

test("a program's findings: kept with how they stand, never verified without evidence; the context, the autopilot's next step, the report", { skip: SKIP }, async (t) => {
  if (!(await nodeReady())) return t.skip("no Node.js");
  const { callFunction } = await import("@/plugins/notebook/functions");
  const dbs = (await import("@/plugins/workspace/package-life")).getInstalled("research-ext")!.map;
  const ok = async (name: string, args: Record<string, unknown>) => {
    const r = await callFunction("research-ext", name, args);
    assert.ok(r.ok, `${name}: ${JSON.stringify(r)}`);
    return r.value as Record<string, any>;
  };
  const fails = async (name: string, args: Record<string, unknown>, why: RegExp) => {
    const r = await callFunction("research-ext", name, args);
    assert.equal(r.ok, false, `${name} should fail`);
    assert.match(r.ok ? "" : r.error, why);
  };
  const prog = await put(dbs.i2, "Gaps between primes", { Question: "What can be said about gaps between consecutive primes?", Status: "Exploring" });
  const other = await put(dbs.i2, "Another", { Question: "Something else", Status: "Exploring" });
  const key = String(prog);

  // Never begun: the autopilot's first message begins it, and names its todo.
  const first = await ok("next", { key, used: 0, budget: 100000 });
  assert.match(first.message, /Begin research program/);
  assert.match(first.message, /gaps between consecutive primes/);
  assert.equal(first.title, "Research: Gaps between primes");
  const ctx0 = await ok("context", { key });
  assert.equal(ctx0.findingsBlock, "No findings yet.");
  assert.match(ctx0.synthesisBlock, /no synthesis yet/);

  // Findings: precise, of a known kind; a claim verified only with its evidence.
  await fails("record", { program: key, kind: "Hypothesis", title: "Cramér" }, /statement/);
  await fails("record", { program: key, kind: "Guess", title: "x", statement: "y" }, /no kind/);
  await fails("record", { program: key, kind: "Hypothesis", title: "x", statement: "y", status: "Verified" }, /without its evidence/);
  await fails("record", { program: "99999", kind: "Idea", title: "x", statement: "y" }, /no research program/);
  const problem = await ok("record", { program: key, kind: "Open problem", title: "Twin primes", statement: "Are there infinitely many $p$ with $p+2$ prime?", sources: "https://arxiv.org/abs/1311.4600" });
  assert.deepEqual([problem.made, problem.status], [true, "Open"]);
  const hyp = await ok("record", { program: key, kind: "hypothesis", title: "Small gaps", statement: "For every $n < 10^4$ there is a prime gap of exactly 2 above $n$.", confidence: 0.9, builds: `#${problem.id}` });
  assert.deepEqual([hyp.kind, hyp.status], ["Hypothesis", "Open"]);
  await fails("record", { program: String(other), id: hyp.id, status: "Supported" }, /has no finding/);
  await fails("record", { program: key, id: hyp.id, status: "Verified" }, /without its evidence/);

  // The autopilot takes the hypothesis worked on least recently: an open one, falsify first.
  const step = await ok("next", { key, used: 90000, budget: 100000 });
  assert.match(step.message, new RegExp(`Hypothesis #${hyp.id}`));
  assert.match(step.message, /falsify it first/);
  assert.match(step.message, /nearly spent/, "the hour's budget almost used: a small step");
  const verified = await ok("record", { program: key, id: hyp.id, title: "Small gaps", status: "Verified", evidence: "Checked every $n < 10^4$ with a sieve: output `ok`." });
  assert.deepEqual([verified.made, verified.status], [false, "Verified"]);
  // Verified by hand: next, its proof in Lean. Only the function "lean" marks it checked (here as it writes it).
  assert.match((await ok("next", { key, used: 0, budget: 100000 })).message, new RegExp(`#${hyp.id} “Small gaps” is verified by hand, not in Lean`));
  await fails("record", { program: key, id: hyp.id, title: "Small gaps", lean: "Checked" }, /Only the function "lean"/);
  await fails("record", { program: key, id: hyp.id, title: "Small gaps", lean: "maybe" }, /Skipped/);
  await setCells(dbs.i3, hyp.id, { Lean: "Checked", Formal: "import Mathlib.Tactic.NormNum\n\ntheorem small_gaps : (2 : Nat) + 2 = 4 := by norm_num", LeanNote: "Lean v4.0.0 · Mathlib v4.0.0 · small_gaps: propext" });
  // Nothing open: an open problem without a hypothesis gets them — this one has one (builds), so the program widens.
  assert.match((await ok("next", { key, used: 0, budget: 100000 })).message, /Widen the program/);
  const lone = await ok("record", { program: key, kind: "Open problem", title: "Gaps of size 4", statement: "Infinitely many gaps of 4?" });
  assert.match((await ok("next", { key, used: 0, budget: 100000 })).message, new RegExp(`Open problem #${lone.id}`));
  assert.equal((await ok("record", { program: key, id: lone.id, title: "Gaps of size 4", lean: "Skipped" })).made, false, "can't be stated in Lean: said so");

  const list = await ok("findings", { program: key, kind: "Hypothesis" });
  assert.equal(list.count, 3);
  assert.deepEqual(list.byStatus, { Open: 2, Verified: 1 });
  assert.deepEqual(list.findings.map((f: any) => [f.title, f.status, f.hasEvidence]), [["Small gaps", "Verified", true]]);
  assert.equal((await ok("findings", { program: key, full: "true" })).findings.find((f: any) => f.id === hyp.id).evidence.includes("sieve"), true);
  const ctx = await ok("context", { key });
  assert.match(ctx.findingsBlock, /Findings so far: 3/);
  assert.match(ctx.findingsBlock, new RegExp(`#${hyp.id} \\[Hypothesis · Verified · 0.9 · Lean ✓\\] Small gaps`));

  // Enough changed since the last synthesis: sum up and compile. Then the synthesis is written, and the report.
  for (let i = 0; i < 3; i++) await ok("record", { program: key, kind: "Idea", title: `Idea ${i}`, statement: "Look at it from a sieve's view." });
  assert.match((await ok("next", { key, used: 0, budget: 100000 })).message, /update the synthesis/);
  await fails("program", { program: key, status: "Sleeping" }, /no status/);
  assert.equal((await ok("program", { program: key, synthesis: "Small gaps are checked up to $10^4$; twin primes stay open." })).synthesis > 10, true);
  assert.doesNotMatch((await ok("next", { key, used: 0, budget: 100000 })).message, /update the synthesis/, "summed up: on with the work");
  const report = await ok("compile", { program: key });
  assert.equal(report.findings, 6);
  const store = await import("@/plugins/workspace/store");
  const props = store.getPage(dbs.i2)!.schema!.properties;
  const row = store.rawRows(dbs.i2).find((r) => r.id === prog)!;
  const text = String(row.cells[props.find((p) => p.name === "Report")!.id]);
  for (const part of ["# Gaps between primes", "## Where it stands", "## Open problems", "## Hypotheses", "✅ verified", "## Ideas", "## Sources", "https://arxiv.org/abs/1311.4600", "✓ checked in Lean", "```lean", "theorem small_gaps"]) assert.ok(text.includes(part), part);
  assert.ok(!/<\w+/.test(text), "Markdown, no HTML");
  // A changed statement is no longer what was checked in Lean.
  await ok("record", { program: key, id: hyp.id, title: "Small gaps", statement: "For every $n < 10^5$ there is a prime gap of exactly 2 above $n$." });
  const after = (await ok("findings", { program: key, full: "true" })).findings.find((x: any) => x.id === hyp.id);
  assert.equal(after.lean, "");
  assert.match(after.leanNote, /^\(was checked — the statement changed since\)/);

  // A paused program stops its autopilot.
  await ok("program", { program: key, status: "Paused" });
  assert.deepEqual(await ok("next", { key, used: 0, budget: 100000 }), { stop: true, why: "the program is paused" });
  await ok("program", { program: key, status: "Exploring" });
});

test("the app view draws without an error — no program, a program with its conversation, findings and report — and does only what a view may", { skip: SKIP }, async (t) => {
  if (!(await nodeReady())) return t.skip("no Node.js");
  const store = await import("@/plugins/workspace/store");
  const dbs = (await import("@/plugins/workspace/package-life")).getInstalled("research-ext")!.map;
  const prog = store.rawRows(dbs.i2).find((r) => r.title === "Gaps between primes")!;
  await put(dbs.i4, "› begin", { Text: "What can be said about gaps?", Program: String(prog.id), Role: "you", Kind: "message", Run: 1, Order: 0 });
  await put(dbs.i4, "survey", { Text: "I surveyed the literature: **Zhang 2013** …", Program: String(prog.id), Role: "researcher", Kind: "message", Run: 1, Order: 1 });
  await put(dbs.i4, "[finding] Small gaps", { Text: "Small gaps", Program: String(prog.id), Role: "researcher", Kind: "finding", Run: 1, Order: 2 });
  const { flowActions } = await import("@/plugins/workspace/flows/actions");
  const query = flowActions().find((a) => a.name === "db.query")!;
  const p = { conversation: await query.run({ database: "@research-ext.i4", where: { Program: String(prog.id) }, limit: 600 }, {} as never) } as any;
  assert.equal(p.conversation.count, 3);
  const { callFunction } = await import("@/plugins/notebook/functions");
  const read = await callFunction("research-ext", "findings", { program: String(prog.id), full: "true", n: "3" });
  assert.ok(read.ok, JSON.stringify(read));
  const f = read.value as any;
  // (one checked in Lean, as the function "lean" leaves it)
  f.groups[1].findings[0] = { ...f.groups[1].findings[0], lean: "Checked", formal: "theorem small_gaps : True := trivial", leanNote: "Lean v4.0.0 · Mathlib v4.0.0" };
  assert.equal(f.count, 6);
  assert.deepEqual(f.groups.map((g: any) => [g.kind, g.count]), [["Open problem", 2], ["Hypothesis", 1], ["Idea", 3]], "by kind, in a report's order");
  const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE, "research.package.json"), "utf8"));
  const template: string = pkg.items.find((i: any) => i.id === "i2").schema.views.find((v: any) => v.name === "Research").template;
  const { renderView } = await import("@/plugins/workspace/view-template");
  const props = store.getPage(dbs.i2)!.schema!.properties;
  const rows = store.rawRows(dbs.i2);
  const on = { chat: "research-ext.researcher", key: String(prog.id), on: true, tokensPerHour: 200000, usedLastHour: 52000, usedTotal: 310000, state: "budget", note: "The hour's budget is spent.", at: "2026-12-15T10:00:00Z", nextAt: "2026-12-15T11:00:00Z", available: true };
  const off = { ...on, on: false, state: "off", note: "", nextAt: null, usedLastHour: 0 };
  const draw = (state: Record<string, string>, data: Record<string, unknown>) => renderView(template, { rows, props, titleName: "Program", state: { q: "", n: "0", side: "findings", budget: "200000", ...state }, app: {}, data, db: { id: dbs.i2, title: "Research programs" } } as never);
  assert.deepEqual(draw({ prog: "" }, {}).errors, [], "nothing open");
  assert.deepEqual(draw({ prog: String(prog.id) }, { ap: on, p, f }).errors, [], "a program, its autopilot on");
  assert.deepEqual(draw({ prog: String(prog.id) }, { ap: off, p: { conversation: { rows: [], count: 0 } }, f: { count: 0, findings: [], groups: [] } }).errors, [], "a program not begun");
  assert.deepEqual(draw({ prog: String(prog.id), side: "report" }, { ap: off, p, f }).errors, [], "its report");
  for (const lean of [{ ready: true, mathlib: "v4.0.0", toolchain: "leanprover/lean4:v4.0.0", installing: false }, { ready: false, installing: true, step: "Mathlib's compiled library", log: "== elan\n== Mathlib's compiled library" }, { ready: false, installing: false, failed: true, log: "error: x" }])
    assert.deepEqual(draw({ prog: String(prog.id), side: "report" }, { ap: off, p, f, lean }).errors, [], JSON.stringify(lean));
  assert.ok(JSON.stringify(draw({ prog: String(prog.id) }, { ap: off, p, f }).nodes).includes("✓ Lean"), "a finding checked in Lean says so");
  const shown = JSON.stringify(draw({ prog: String(prog.id) }, { ap: on, p, f }).nodes);
  for (const s of ["Zhang 2013", "Small gaps", "Twin primes", "Autonomous research"]) assert.ok(shown.includes(s), s);
  // What it reads by itself and what its buttons do: only what a view may.
  const { viewMay } = await import("@/os/rights");
  for (const m of template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), `a view can't read ${m[1]} by itself`);
  for (const m of template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), `a button can't do ${m[1]}`);
  assert.deepEqual([...new Set([...template.matchAll(/\bdo="([^"]+)"/g)].map((m) => m[1]))].sort(), ["chat.autopilot", "chat.autopilot-set", "db.insert", "db.update", "research-ext.compile", "research-ext.findings", "research-ext.lean"]);
});

test("the computation runs only in a container: on this computer itself it is refused", { skip: SKIP }, async (t) => {
  const rt = await import("@/plugins/notebook/runtimes");
  rt.setNotebookEnabled(true);
  rt.setModeOf("python", "host");
  if ((await rt.languageStatuses()).find((r) => r.id === "python")?.where !== "host") return t.skip("no Python on this computer");
  const { callFunction } = await import("@/plugins/notebook/functions");
  const r = await callFunction("research-ext", "compute", { code: "print(1 + 1)", purpose: "a test" });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /only in a container/);
});
