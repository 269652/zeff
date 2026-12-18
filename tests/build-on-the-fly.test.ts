import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Building on the fly: what the AI needs to make an app while you watch, and what you need to stay in charge of it. A function
 * (lambda) the AI writes is kept switched off, with versions, and can be undone; a flow may hand a request to the assistant when
 * you allowed it to; what an answer changed can be read — what it was, what it is — before it is kept or taken back; and an app
 * wraps into a plugin with its functions, checked, versioned, switched off.
 */

type Res = { isError?: boolean; content: { text: string }[] };
const text = (r: Res) => r.content.map((c) => c.text).join("\n");

async function setup() {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const w = await import("@/plugins/workspace/store");
  const { registerWorkspaceTools } = await import("@/plugins/workspace/mcp");
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  const server = { registerTool: (name: string, _def: unknown, h: (...a: unknown[]) => unknown) => void handlers.set(name, h) };
  const ok = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });
  const run = async (fn: () => unknown) => {
    try {
      return await fn();
    } catch (e) {
      return fail(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  registerWorkspaceTools(server as never, { run, ok, fail } as never);
  const call = (name: string, args: unknown) => handlers.get(name)!(args, {}) as Promise<Res>;
  return { call, w };
}

const fn = (name: string, body = 'return { result: "hi" };') => ({
  manifest: { name, label: "Totals", what: "Adds up the month.", kind: "function", web: ["api.example.org"], sql: ["todos"], output: { type: "object" } },
  files: { "index.mjs": `export async function handler(event, context) {\n  ${body}\n}\n` },
});

test("a function the AI writes is kept switched off: nothing runs it until you switch it on", async () => {
  const { call } = await setup();
  const store = await import("@/plugins/workspace/lambdas/store");
  const { runLambda } = await import("@/plugins/workspace/lambdas/run");

  const docs = text(await call("workspace_lambda_docs", {}));
  assert.match(docs, /export async function handler\(event, context\)/);
  assert.match(docs, /STAYS SWITCHED OFF/);

  // What doesn't parse, or has no handler, is not saved.
  const broken = await call("workspace_save_lambda", { manifest: fn("lab.totals").manifest, files: { "index.mjs": "export async function handler( {" } });
  assert.ok(broken.isError);
  assert.match(text(broken), /Not saved — index\.mjs, line 1/);
  const none = await call("workspace_save_lambda", { manifest: fn("lab.totals").manifest, files: { "index.mjs": "export const x = 1;\n" } });
  assert.match(text(none), /exports no handler/);
  assert.equal(store.getLambda("lab.totals"), null);
  // The AI writes no driver: that runs outside the sandbox.
  assert.match(text(await call("workspace_save_lambda", { manifest: { ...fn("lab.driver").manifest, kind: "driver" }, files: fn("lab.driver").files })), /doesn't write one here/);

  // No change without its test first: a new function's test is saved before it is there (red), then it is written.
  const refused = await call("workspace_save_lambda", fn("lab.totals"));
  assert.ok(refused.isError);
  assert.match(text(refused), /No test first/);
  assert.equal(store.getLambda("lab.totals"), null);
  const red = await call("workspace_repro_test", { part: { kind: "lambda", name: "lab.totals" }, name: "it works", expect: { ok: true } });
  assert.ok(!red.isError, text(red));
  const saved = await call("workspace_save_lambda", fn("lab.totals"));
  assert.ok(!saved.isError, text(saved));
  assert.match(text(saved), /SWITCHED OFF until the user switches it on/);
  assert.match(text(saved), /It may reach: web: api\.example\.org; reads the tables: todos/);
  const l = store.getLambda("lab.totals")!;
  assert.equal(l.held, true);
  const r = await runLambda(l, {});
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /written by the AI and is switched off/);
  assert.match(text(await call("workspace_lambdas", {})), /lab\.totals \(function, yours\) — SWITCHED OFF/);

  // Your switch: from now on it is like any function of yours.
  assert.equal(store.setLambdaHeld("lab.totals", false), true);
  assert.equal(store.getLambda("lab.totals")!.held, undefined);
  // The AI changes it again: off again — and what it was is a version.
  await call("workspace_save_lambda", fn("lab.totals", 'return { result: "changed" };'));
  assert.equal(store.getLambda("lab.totals")!.held, true);
  const versions = store.lambdaVersions("lab.totals");
  assert.equal(versions.length, 1);
  assert.match(store.lambdaVersion(versions[0].id)!.files["index.mjs"], /"hi"/);
  const source = text(await call("workspace_lambda_source", { name: "lab.totals" }));
  assert.match(source, /"changed"/);
  assert.match(source, new RegExp(`Earlier states \\(newest first\\): ${versions[0].id} `));
  assert.match(text(await call("workspace_lambda_source", { name: "lab.totals", version: versions[0].id })), /"hi"/);
  // Saved by you (the Studio): on — you looked at it.
  store.saveLambda(fn("lab.totals", 'return { result: "mine" };'));
  assert.equal(store.getLambda("lab.totals")!.held, undefined);
  // An earlier state brought back by the AI: held like any change of its.
  const back = await call("workspace_restore_lambda", { name: "lab.totals", version: versions[0].id });
  assert.ok(!back.isError, text(back));
  assert.match(store.getLambda("lab.totals")!.files["index.mjs"], /"hi"/);
  assert.equal(store.getLambda("lab.totals")!.held, true);
  assert.equal(store.lambdaVersions("lab.totals").length, 3);
});

test("what an action changed can be read — what it was, what it is — and taken back as one", async () => {
  const { w } = await setup();
  const m = await import("@/plugins/workspace/model");
  const { undoable, undo } = await import("@/plugins/workspace/undo");
  const { undoChanges } = await import("@/plugins/workspace/undo-changes");
  const lambdas = await import("@/plugins/workspace/lambdas/store");
  const para = (t: string) => ({ type: "paragraph", content: [{ type: "text", text: t }] });

  const note = w.createPage({ title: "Plan", content: { type: "doc", content: [para("First line."), para("Second line.")] } });
  const view = { ...m.newView("Cards"), type: "app" as const, app: "template" as const, template: "<list><b>{{ title }}</b></list>" };
  const db = w.createPage({ kind: "database", title: "Deals", schema: { titleName: "Deal", properties: [{ id: "amt", name: "Amount", type: "number" }], views: [view] } });
  const row = w.addRow(db, { title: "Alpha", cells: { amt: 100 } });
  lambdas.saveLambda(fn("deals.sum"));

  const { undoId } = await undoable(
    "AI chat: tidy the deals",
    async () => {
      w.updatePage(note, { title: "Plan 2027", content: { type: "doc", content: [para("First line."), para("Second line, rewritten.")] } });
      const cur = w.getDatabase(db)!;
      w.updateSchema(db, { ...cur.schema, properties: [...cur.schema.properties, { id: "own", name: "Owner", type: "text" }], views: cur.schema.views.map((v) => ({ ...v, template: "<list><b>{{ title }}</b> <muted>{{ Amount }}</muted></list>" })) });
      w.setCell(row, "amt", 250);
      w.addRow(db, { title: "Beta", cells: { amt: 5 } });
      w.createPage({ title: "Deal notes", content: { type: "doc", content: [para("Made by the assistant.")] } });
      lambdas.saveLambda(fn("deals.sum", 'return { result: "more" };'), { by: "ai" });
      lambdas.saveLambda(fn("deals.new"), { by: "ai" });
    },
    "ai",
  );
  assert.ok(undoId);
  const set = (await undoChanges(undoId!))!;
  assert.equal(set.undone, false);
  assert.equal(set.undoable, true);
  assert.equal(set.actor, "ai");
  const by = (title: string) => set.changes.find((c) => c.title.includes(title))!;

  // Code first: the functions, each with what it may reach — and still switched off.
  assert.deepEqual(set.changes.slice(0, 2).map((c) => c.kind), ["lambda", "lambda"]);
  const changedFn = by("deals.sum");
  assert.equal(changedFn.how, "changed");
  assert.match(changedFn.diffs[0].before, /"hi"/);
  assert.match(changedFn.diffs[0].after, /"more"/);
  assert.deepEqual(changedFn.held, { what: "lambda", name: "deals.sum", reach: ["web: api.example.org", "reads the tables: todos"] });
  assert.equal(by("deals.new").how, "made");
  assert.equal(by("deals.new").diffs[0].before, "");

  const page = by("Plan 2027");
  assert.equal(page.how, "changed");
  assert.deepEqual(page.parts, ["title", "text"]);
  assert.deepEqual(page.diffs.find((d) => d.label === "title"), { label: "title", before: "Plan", after: "Plan 2027" });
  assert.match(page.diffs.find((d) => d.label === "text")!.after, /Second line, rewritten\./);
  assert.equal(page.href, `/workspace/${note}`);

  const deals = set.changes.find((c) => c.kind === "database" && c.title === "Deals")!;
  assert.ok(deals.parts.includes("field added: Owner"), deals.parts.join(" | "));
  assert.ok(deals.parts.includes("view “Cards”: its template"), deals.parts.join(" | "));
  const tpl = deals.diffs.find((d) => d.label === "view “Cards”")!;
  assert.equal(tpl.before, "<list><b>{{ title }}</b></list>");
  assert.match(tpl.after, /<muted>\{\{ Amount \}\}<\/muted>/);

  const rowsChanged = set.changes.find((c) => c.kind === "rows" && c.how === "changed")!;
  assert.equal(rowsChanged.title, "1 row in “Deals”");
  assert.match(rowsChanged.diffs[0].after, /Alpha — Amount: 100 → 250/);
  assert.equal(set.changes.find((c) => c.kind === "rows" && c.how === "made")!.title, "1 row in “Deals”");
  assert.equal(by("Deal notes").how, "made");
  assert.match(by("Deal notes").diffs[0].after, /Made by the assistant\./);

  // Taken back as one: the pages as they were, what it made in the trash, the functions as they were (the new one gone).
  await undo(undoId!);
  assert.equal(w.getPage(note)!.title, "Plan");
  assert.equal(w.getDatabase(db)!.schema.views[0].template, "<list><b>{{ title }}</b></list>");
  assert.match(lambdas.getLambda("deals.sum")!.files["index.mjs"], /"hi"/);
  assert.equal(lambdas.getLambda("deals.sum")!.held, undefined, "it was on before the answer: on again");
  assert.equal(lambdas.getLambda("deals.new"), null);
  const after = (await undoChanges(undoId!))!;
  assert.equal(after.undone, true);
  assert.equal(after.undoable, false);
  assert.equal(await undoChanges(99999), null);
});

test("a database made under a page is seen there — and what was made and then shaped is listed once", async () => {
  const { call, w } = await setup();
  const { undoable } = await import("@/plugins/workspace/undo");
  const { undoChanges } = await import("@/plugins/workspace/undo-changes");
  const blocks = (id: number) => w.getPage(id)!.content.content.map((n) => n.type);
  const dbIn = (page: number) => w.tree().find((x) => x.parentId === page && x.kind === "database")!.id;

  const written = w.createPage({ title: "Written", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Mine." }] }] } });
  const { undoId } = await undoable(
    "AI: lending",
    async () => {
      await call("workspace_create_page", { title: "Lending" });
      const page = w.tree().find((x) => x.title === "Lending")!.id;
      const made = await call("workspace_create_database", { title: "Loans", parent: page, titleName: "Book", properties: [{ name: "To", type: "text" }] });
      assert.ok(!made.isError, text(made));
      assert.match(text(made), new RegExp(`It is shown on page ${page}`));
    },
    "ai",
  );
  const page = w.tree().find((x) => x.title === "Lending")!.id;
  assert.deepEqual(blocks(page), ["databaseView", "paragraph"]);
  assert.equal(w.getPage(page)!.content.content[0].attrs!.dbId, dbIn(page));
  // The page and the database: made. Not once more as "changed" for the fields it was given after it was there.
  const set = (await undoChanges(undoId!))!;
  assert.deepEqual(set.changes.map((c) => [c.kind, c.how, c.title]), [["page", "made", "Lending"], ["database", "made", "Loans"]]);
  assert.match(set.changes[1].parts[0], /^fields: Book, To$/);

  // A field that "title" or the title column's name would mean could never be addressed: not made, and said so.
  const twice = await call("workspace_create_database", { title: "Books", titleName: "Book", properties: [{ name: "Title", type: "text" }] });
  assert.ok(twice.isError);
  assert.match(text(twice), /"Title" means the title column \("Book"\) — name that column/);
  assert.ok(!w.tree().some((x) => x.title === "Books"), "nothing half made is left");

  // A page with text of its own stays as it is; how to show the database there is said.
  const other = await call("workspace_create_database", { title: "More", parent: written });
  assert.match(text(other), new RegExp(`not shown on page ${written} yet: a line \`:::database ${dbIn(written)}\``));
  assert.deepEqual(blocks(written), ["paragraph"]);
});

test("a flow hands a request to the assistant only when you allowed it — and what the assistant did is one thing to undo", async () => {
  const { w } = await setup();
  await import("@/plugins/workspace/flows/actions");
  const { ASSISTANT_ACTIONS } = await import("@/plugins/workspace/flows/assistant-actions");
  const { runAssistantRequest } = await import("@/plugins/workspace/agent-run");
  const { agentScope } = await import("@/plugins/workspace/agent-scope");
  const { undoChanges } = await import("@/plugins/workspace/undo-changes");
  const run = ASSISTANT_ACTIONS[0].run;
  const ctx = (perms: object, dryRun = false) => ({ flow: "t.build", runId: null, dryRun, perms, web: async () => new URL("https://x.invalid"), canWrite: () => undefined, may: (need: string) => { if (!(perms as Record<string, unknown>)[need]) throw new Error(`This flow may not use ${need}`); }, log: () => undefined }) as never;

  await assert.rejects(async () => run({ request: "Build a page" }, ctx({ ai: true })), /may not hand requests to the assistant — grant it under the flow's permissions \(assistant\)/);
  await assert.rejects(async () => run({ request: "Build a page" }, ctx({ assistant: true })), /may not use ai/);
  assert.deepEqual(await run({ request: "Build a page" }, ctx({ assistant: true, ai: true }, true)), { dryRun: true, reply: "", changed: false, undo: null, steps: 0, failed: 0, made: [] });

  // The assistant, with a stand-in for the AI: two rounds — make a page, then say so.
  let round = 0;
  const prompts: string[] = [];
  const ask = async (prompt: string) => {
    prompts.push(prompt);
    return ++round === 1 ? { calls: [{ tool: "workspace_create_page", args: { title: "Reading list", markdown: "Books to read." } }, { tool: "workspace_no_such_tool", args: {} }], reply: "" } : { calls: [], reply: "I made the page “Reading list”." };
  };
  const r = await runAssistantRequest("Build me a reading list.", { ask, label: "Build: reading list" });
  assert.equal(r.reply, "I made the page “Reading list”.");
  assert.equal(r.changed, true);
  assert.equal(r.steps, 2);
  assert.equal(r.failed, 1);
  assert.ok(r.undo);
  assert.equal(r.made.length, 1);
  assert.equal(r.made[0].title, "Reading list");
  assert.match(r.made[0].href, /^\/workspace\/\d+$/);
  assert.match(prompts[0], /Nutzer: Build me a reading list\./);
  // (a flow's order says nothing about your language: Zeff's is what the answer comes in)
  assert.match(prompts[0], /# Sprache\nreply schreibst du in dieser Sprache: English\./);
  const set = (await undoChanges(r.undo!))!;
  assert.equal(set.label, "Build: reading list");
  assert.equal(set.actor, "ai");
  const made = Number(r.made[0].href.split("/").pop());
  assert.ok(w.getPage(made));
  await (await import("@/plugins/workspace/undo")).undo(r.undo!);
  assert.ok(w.getPage(made)!.archivedAt, "taken back: what it made is in the trash");

  await assert.rejects(() => runAssistantRequest("   ", { ask }), /request: what the assistant should do/);
  await assert.rejects(() => runAssistantRequest("x".repeat(4001), { ask }), /too long \(4001 characters\)/);
  // The assistant can't start itself.
  await assert.rejects(() => agentScope.run(true, () => runAssistantRequest("Again.", { ask })), /can't hand a request to itself/);

  // The permission is one a flow can ask for, and it is told to whoever writes a flow.
  const { normalizeFlow } = await import("@/plugins/workspace/flows/types");
  assert.deepEqual(normalizeFlow({ name: "t.build", nodes: [], permissions: { assistant: true, ai: true } }).permissions, { ai: true, assistant: true });
  const { flowReference } = await import("@/plugins/workspace/flows/reference");
  assert.match(flowReference(), /assistant: true — may hand a request to the Workspace assistant/);
});

test("a view: the change card, and the assistant's button that says what it did", async () => {
  const { renderView, parseView, viewReference } = await import("@/plugins/workspace/view-template");
  const base = { rows: [{ id: 7, title: "Alpha", icon: "", cells: {}, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }], props: [], titleName: "Name", app: {}, db: { id: 1, title: "T" } };
  const src = '<input bind="wish"/><button action="assistant" request="{{ state.wish }}" into="built" label="Build it"/>{{#if data.built}}<text>{{ data.built.reply }}</text><changes undo="{{ data.built.undo }}" title="What was built" undone="back"/>{{/if}}';
  assert.deepEqual(parseView(src).errors, []);
  assert.deepEqual(parseView(src).warnings, []);
  const before = renderView(src, { ...base, state: { wish: "A reading list" }, data: {} } as never);
  assert.deepEqual(before.errors, []);
  const button = before.nodes.find((n) => typeof n !== "string" && n.t === "button") as { a: Record<string, string> };
  assert.deepEqual([button.a.action, button.a.request, button.a.into], ["assistant", "A reading list", "built"]);
  assert.ok(!before.nodes.some((n) => typeof n !== "string" && n.t === "changes"));
  const after = renderView(src, { ...base, state: { wish: "" }, data: { built: { reply: "Done.", undo: 12, changed: true, steps: 3 } } } as never);
  const card = after.nodes.find((n) => typeof n !== "string" && n.t === "changes") as { a: Record<string, string> };
  assert.deepEqual(card.a, { undo: "12", title: "What was built", undone: "back" });
  // No number (nothing was changed): nothing is drawn.
  const none = renderView('<changes undo="{{ data.built.undo }}"/>', { ...base, state: {}, data: { built: { undo: "" } } } as never);
  assert.deepEqual(none.errors, []);
  assert.equal(none.nodes.length, 0);
  // A row's text still can't become a request.
  const inRow = renderView('<list><button action="assistant" request="{{ title }}" label="Do it"/></list>', { ...base, state: {}, data: {} } as never);
  assert.match(inRow.errors.map((e) => e.message).join(" "), /“assistant” can't stand in a row/);
  assert.match(viewReference(), /changes[^\n]*the change card/);
});

test("a plugin the assistant writes — manifest, translations — is checked, kept as a version, switched off; Undo and an earlier state bring it back; no exec", async () => {
  const { call } = await setup();
  process.env.ZEFF_PLUGINS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
  const { undoable, undo } = await import("@/plugins/workspace/undo");
  const { isEnabled, setEnabled, pluginsRoot } = await import("@/lib/ext/registry");
  const { metaRun } = await import("@/plugins/workspace/meta");
  const dir = path.join(pluginsRoot(), "lab-notes");
  const de = () => JSON.parse(fs.readFileSync(path.join(dir, "i18n", "de.json"), "utf8")) as Record<string, string>;
  const manifest = { id: "lab-notes", name: "Lab notes", version: "1.0.0", apiVersion: 1, contributes: { locales: { de: "i18n/de.json" } } };

  // exec isn't the AI's to write
  const exec = await call("workspace_save_plugin", { id: "lab-notes", manifest: { ...manifest, permissions: ["exec"] } });
  assert.equal(exec.isError, true);
  assert.match(text(exec), /isn't the AI's to write/);
  assert.ok(!fs.existsSync(dir));

  // new: checked, switched off
  const first = await undoable("AI chat: a plugin", async () => text(await call("workspace_save_plugin", { id: "lab-notes", manifest, files: { "i18n/de.json": '{ "Hello": "Hallo" }', "README.md": "# Lab notes" } })), "ai");
  assert.match(first.value, /Saved the plugin “lab-notes” 1\.0\.0 \(new\)[\s\S]*SWITCHED OFF/);
  assert.equal(de().Hello, "Hallo");
  assert.equal(isEnabled("lab-notes"), false);

  // a translation changed without the rest: the README stays; one that was on goes off
  setEnabled("lab-notes", true);
  const second = await undoable("AI chat: a word", async () => text(await call("workspace_save_plugin", { id: "lab-notes", manifest, files: { "i18n/de.json": '{ "Hello": "Servus" }' } })), "ai");
  assert.match(second.value, /changed — what it was is kept as a version[\s\S]*\(it was on\)/);
  // what the answer changed, on its card: the file that differs, what it was, what it is
  const { undoChanges } = await import("@/plugins/workspace/undo-changes");
  const card = (await undoChanges(second.undoId!))!.changes.find((c) => c.kind === "plugin")!;
  assert.equal(card.how, "changed");
  assert.deepEqual(card.diffs.map((d) => d.label), ["i18n/de.json"]);
  assert.match(card.diffs[0].before, /Hallo/);
  assert.match(card.diffs[0].after, /Servus/);
  assert.ok(card.parts.some((x) => /switched off/.test(x)), card.parts.join(" | "));
  assert.equal((await undoChanges(first.undoId!))!.changes.find((c) => c.kind === "plugin")!.how, "made");
  assert.equal(de().Hello, "Servus");
  assert.ok(fs.existsSync(path.join(dir, "README.md")), "keep: what isn't sent stays");
  assert.equal(isEnabled("lab-notes"), false);
  const src = text(await call("workspace_plugin_source", { id: "lab-notes" }));
  assert.match(src, /--- zeff-plugin\.json ---[\s\S]*--- i18n\/de\.json ---\n\{ "Hello": "Servus" \}/);
  const versions = /Earlier states \(newest first\): (\d+)/.exec(src);
  assert.ok(versions, src);
  assert.match(text(await call("workspace_plugin_source", { id: "lab-notes", version: Number(versions![1]) })), /"Hello": "Hallo"/, "the state before, readable");

  // Undo: the word back, then the plugin gone
  await undo(second.undoId!);
  assert.equal(de().Hello, "Hallo");
  await undo(first.undoId!);
  assert.ok(!fs.existsSync(dir), "undoing the new one takes it away");

  // an earlier state brought back; a delete undone
  const back = text(await call("workspace_restore_plugin", { id: "lab-notes", version: Number(versions![1]) }));
  assert.match(back, /as it was in state/);
  assert.equal(de().Hello, "Hallo");
  const del = await undoable("a flow: away with it", () => metaRun("plugin.delete", { id: "lab-notes" }), "ai");
  assert.ok(!fs.existsSync(dir));
  await undo(del.undoId!);
  assert.equal(de().Hello, "Hallo", "a deleted plugin comes back with Undo");
});

test("an app wrapped as a plugin: its package, the functions of yours it calls, what it asks for — checked, versioned, switched off", async () => {
  const { w } = await setup();
  process.env.ZEFF_PLUGINS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
  const m = await import("@/plugins/workspace/model");
  const lambdas = await import("@/plugins/workspace/lambdas/store");
  const { createFlow } = await import("@/plugins/workspace/flows/store");
  const { appAsPlugin, appPluginVersions, lambdasNamedIn } = await import("@/plugins/workspace/app-plugin");
  const { scanPlugins, isEnabled } = await import("@/lib/ext/registry");

  const app = w.createPage({ title: "Reading Room", icon: "📚" });
  const view = { ...m.newView("Shelf"), type: "app" as const, app: "template" as const, template: '<data name="t" lambda="reading.totals"/><list><b>{{ title }}</b></list>' };
  const books = w.createPage({ parentId: app, kind: "database", title: "Books", schema: { titleName: "Book", properties: [{ id: "st", name: "Status", type: "text" }], views: [view] } });
  createFlow({ name: "reading.fetch", title: "Fetch a book", nodes: [{ id: "get", kind: "action", action: "lambda.invoke", input: { name: "reading.lookup", event: { q: "{{ input.q }}" } } }], permissions: { web: ["openlibrary.org"] }, triggers: [{ kind: "manual" }] }, app);
  lambdas.saveLambda({ ...fn("reading.totals"), manifest: { ...fn("reading.totals").manifest, web: [], sql: ["ws_pages"] } });
  lambdas.saveLambda({ ...fn("reading.lookup"), manifest: { ...fn("reading.lookup").manifest, web: ["openlibrary.org"], sql: [] } });
  lambdas.saveLambda(fn("reading.unused"));

  const first = appAsPlugin(app);
  assert.equal(first.id, "app-reading-room");
  assert.equal(first.version, "1.0.0");
  assert.equal(first.isNew, true);
  assert.equal(first.enabled, false);
  assert.deepEqual(first.lambdas, ["reading.lookup", "reading.totals"]);
  assert.ok(first.asks.some((x) => /^flow Fetch a book: web: openlibrary\.org$/.test(x)), first.asks.join(" | "));
  assert.ok(first.asks.includes("function reading.lookup: web: openlibrary.org"), first.asks.join(" | "));
  assert.ok(first.asks.includes("function reading.totals: reads the tables: ws_pages"), first.asks.join(" | "));
  const dir = first.dir;
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "zeff-plugin.json"), "utf8"));
  assert.deepEqual(manifest.contributes, { workspacePackages: ["app.json"], lambdas: "lambdas" });
  assert.equal(manifest.icon, "📚");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "app.json"), "utf8"));
  assert.deepEqual([pkg.id, pkg.version], ["app-reading-room", "1.0.0"]);
  assert.deepEqual(lambdasNamedIn(pkg), ["reading.lookup", "reading.totals"]);
  assert.ok(fs.existsSync(path.join(dir, "lambdas", "reading.totals", "index.mjs")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "lambdas", "reading.lookup", "lambda.json"), "utf8")).name, "reading.lookup");
  assert.ok(!fs.existsSync(path.join(dir, "lambdas", "reading.unused")));
  const readme = fs.readFileSync(path.join(dir, "README.md"), "utf8");
  assert.match(readme, /^# Reading Room/);
  assert.match(readme, /## What it asks for\n\n- flow Fetch a book: web: openlibrary\.org/);
  assert.match(readme, /It is switched off until then\./);
  const found = scanPlugins(true);
  assert.deepEqual(found.problems, []);
  assert.equal(isEnabled("app-reading-room"), false, "a new plugin is off until you switch it on");

  // Saved again: one version up, the version before kept beside it; a function no longer called is gone from it.
  const book = w.getDatabase(books)!;
  w.updateSchema(books, { ...book.schema, views: book.schema.views.map((v) => ({ ...v, template: "<list><b>{{ title }}</b></list>" })) });
  fs.writeFileSync(path.join(dir, "NOTES.md"), "kept");
  const second = appAsPlugin(app);
  assert.equal(second.version, "1.0.1");
  assert.equal(second.isNew, false);
  assert.deepEqual(second.lambdas, ["reading.lookup"]);
  assert.ok(!fs.existsSync(path.join(dir, "lambdas", "reading.totals")));
  assert.equal(fs.readFileSync(path.join(dir, "NOTES.md"), "utf8"), "kept", "what was put beside it stays");
  assert.deepEqual(appPluginVersions("app-reading-room"), ["1.0.0"]);
  assert.ok(fs.existsSync(path.join(dir, ".versions", "1.0.0", "lambdas", "reading.totals", "index.mjs")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".versions", "1.0.0", "zeff-plugin.json"), "utf8")).version, "1.0.0");
  assert.ok(!fs.existsSync(`${dir}.bak`));
  const third = appAsPlugin(app);
  assert.deepEqual(appPluginVersions("app-reading-room").sort(), ["1.0.0", "1.0.1"]);
  assert.equal(third.version, "1.0.2");
  assert.ok(!fs.existsSync(path.join(dir, ".versions", "1.0.1", ".versions")), "no versions inside a version");
});
