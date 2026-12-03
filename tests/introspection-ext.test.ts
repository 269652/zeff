import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ROOT, setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

const data = setupTempData();
// (the AI that answers is a stand-in: tests/fake-claude-json.mjs — what it is sent is kept to look at)
const PROMPT_FILE = path.join(data, "prompt.txt");
process.env.CLAUDE_CLI = path.join(ROOT, "tests", "fake-claude-json.mjs");
process.env.FAKE_CLAUDE_PROMPT_FILE = PROMPT_FILE;

/**
 * The Introspection plugin (zeff-plugins/plugins/introspection-ext), built from the kit: its function reads what Zeff notes about
 * its use — names and counts — and says what is used, what never is, what fails, what is slow, what is clicked again and again;
 * its flow leaves a hint on the page where something is slow, asks the AI (given names and numbers only — never a row's own
 * title) and keeps each suggestion as a row to accept or dismiss, never twice; the review queue shows them; its view renders.
 */
const skip = skipWithoutRepo("introspection-ext");
const pkgFile = () => JSON.parse(fs.readFileSync(path.join(repoPlugin("introspection-ext"), "introspection.package.json"), "utf8"));

type Overview = {
  empty: boolean;
  figures: { views: number; minutes: number; activeDays: number; runs: number; fails: number; failRate: number };
  used: { label: string; route: string; ref: string; n: number; minutes: number }[];
  unused: { label: string; href: string; kind: string }[];
  failing: { kind: string; name: string; n: number; fails: number; rate: number }[];
  slow: { name: string; n: number; seconds: number }[];
  repeated: { name: string; clicks: number; days: number; perDay: number }[];
  ways: { from: string; to: string; n: number }[];
  hours: { hour: string; n: number }[];
  hints: { key: string; page: string; ref: string; text: string }[];
  known: string[];
  brief: string;
};

let made: { finanzen: number; altes: number; anna: number; db: number } | null = null;

async function world() {
  if (!made) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-introspection-ext-"));
    process.env.ZEFF_PLUGINS_DIR = dir;
    fs.cpSync(repoPlugin("introspection-ext"), path.join(dir, "introspection-ext"), { recursive: true });
    const { setInstalled } = await import("@/plugins/state");
    for (const id of ["workspace", "todos", "llm", "claude-cli"]) setInstalled(id as never, true);
    (await import("@/lib/ai")).updateAppSettings({ aiProvider: "claude" });
    await import("@/plugins/contributions");
    const reg = await import("@/lib/ext/registry");
    reg.scanPlugins(true);
    reg.setEnabled("introspection-ext", true);
    const installed = await (await import("@/plugins/workspace/package-life")).installTracked(pkgFile(), null, { allow: true });
    assert.deepEqual(installed.tests.filter((t) => !t.ok), [], "the package's own tests pass");
    const w = await import("@/plugins/workspace/store");
    const finanzen = w.createPage({ title: "Finanzen" });
    const altes = w.createPage({ title: "Altes Projekt" });
    const db = w.createPage({ title: "Leute", kind: "database" });
    const anna = w.addRow(db, { title: "Anna Beispiel" });
    made = { finanzen, altes, anna, db };
    await seed(made);
  }
  return made;
}

/** A month of use, made up: two pages opened often, one way gone often, a view that waits for a slow flow, a flow that fails, a button clicked all day. */
async function seed(p: { finanzen: number; anna: number }) {
  const usage = await import("@/lib/usage");
  usage.setRecording(true);
  usage.clearUsage();
  const at = (daysAgo: number, hour: number, minute = 0) => {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, minute, 0, 0);
    return d;
  };
  for (let day = 1; day <= 6; day++) {
    // (each morning: the Todos page, then the Finanzen page within a minute — a way often gone)
    const todos = usage.recordUse({ kind: "page", name: "/todos" }, at(day, 9, 0))!;
    usage.pageSeen(todos, 5 * 60_000);
    const fin = usage.recordUse({ kind: "page", name: "/workspace/[id]", ref: String(p.finanzen) }, at(day, 9, 1))!;
    usage.pageSeen(fin, 12 * 60_000);
    // (the Finanzen page waits for a flow each time; it fails now and then)
    usage.recordUse({ kind: "flow", name: "finance.balances", via: "view", ref: String(p.finanzen), ms: 4200, ok: day !== 2 }, at(day, 9, 1));
    // (a flow by the clock that fails half the time)
    usage.recordUse({ kind: "flow", name: "mail.sync", via: "schedule", ms: 900, ok: day % 2 === 0 }, at(day, 8, 0));
    // (the same button, six times a day)
    for (let i = 0; i < 6; i++) usage.recordUse({ kind: "flow", name: "calendar.refresh", via: "click", ms: 300 }, at(day, 10, i));
  }
  usage.recordUse({ kind: "page", name: "/workspace/[id]", ref: String(p.anna) }, at(1, 15, 0));
  usage.recordUse({ kind: "tool", name: "search_context", via: "agent", ms: 120 }, at(1, 11, 0));
}

async function overview(days = 30): Promise<Overview> {
  const { invokeLambda } = await import("@/plugins/workspace/lambdas/run");
  const r = await invokeLambda("introspection.overview", { days });
  assert.equal(r.ok, true, r.ok ? "" : r.error);
  return (r.ok ? r.result : null) as Overview;
}

test("the overview: what is used, what never is, what fails, what is slow, what is clicked again and again", { skip }, async () => {
  const p = await world();
  const o = await overview();
  assert.equal(o.empty, false);
  assert.deepEqual([o.figures.views, o.figures.activeDays, o.figures.minutes], [13, 6, 6 * 17]);
  assert.deepEqual([o.figures.runs, o.figures.fails], [6 + 6 + 36 + 1, 1 + 3]);
  // (a page by its title — read now, never kept with the use; a route by the menu's name for it)
  const fin = o.used.find((u) => u.ref === String(p.finanzen));
  assert.deepEqual([fin?.label, fin?.n, fin?.minutes], ["Finanzen", 6, 72]);
  assert.ok(o.used.some((u) => u.route === "/todos" && u.n === 6));
  // (never opened: the Workspace page nobody looked at — not the ones that were)
  assert.ok(o.unused.some((u) => u.label === "Altes Projekt" && u.kind === "page"));
  assert.ok(!o.unused.some((u) => u.label === "Finanzen"));
  assert.deepEqual(o.failing.map((f) => [f.name, f.n, f.fails, f.rate]), [["mail.sync", 6, 3, 50]]);
  assert.deepEqual(o.slow.map((s) => [s.name, s.n, s.seconds]), [["finance.balances", 6, 4.2]]);
  assert.deepEqual(o.repeated.map((r) => [r.name, r.clicks, r.days, r.perDay]), [["calendar.refresh", 36, 6, 6]]);
  assert.deepEqual(o.ways.map((w) => [w.from, w.to, w.n]).find((w) => w[1] === "Finanzen"), [o.used.find((u) => u.route === "/todos")!.label, "Finanzen", 6]);
  assert.equal(o.hours.find((h) => h.hour === "09")?.n, 12);
  // (the hint is for the page that waits)
  assert.deepEqual(o.hints.map((h) => [h.page, h.ref]), [["/workspace/[id]", String(p.finanzen)]]);
  assert.match(o.hints[0].text, /waits about 4\.2 s for “finance\.balances”/);
  // (a shorter look sees less)
  assert.equal((await overview(1)).figures.views, 0);
});

test("what the AI is given: names and numbers — a row's own title never, a page's title yes", { skip }, async () => {
  await world();
  const o = await overview();
  assert.match(o.brief, /“Finanzen”: 6 views, 72 min, 6 days/);
  assert.match(o.brief, /flow mail\.sync: 6 runs, 3 failed \(50 %\)/);
  assert.match(o.brief, /flow calendar\.refresh: 36 clicks on 6 days \(6 a day\)/);
  assert.match(o.brief, /a row of “Leute”/);
  assert.ok(!o.brief.includes("Anna"), "a row's title is somebody's name: not said");
});

test("looking for suggestions: a hint on the slow page, the AI's suggestions as rows — never twice, a dismissed one stays dismissed", { skip }, async () => {
  const p = await world();
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const answer = (keys: string[]) =>
    (process.env.FAKE_CLAUDE_OUTPUT = JSON.stringify({
      suggestions: keys.map((key) => ({ key, title: `Titel ${key}`, kind: "Automation", why: "36 clicks on 6 days.", what: "Run it by the clock every hour.", effort: "Small" })),
    }));
  answer(["Refresh Calendar by clock", "hide-altes-projekt"]);
  const first = await runFlow("introspection.suggest", { days: 30 }, { trigger: { kind: "manual" } });
  assert.equal(first.status, "done", String(first.error));
  assert.deepEqual(first.output, { message: "2 new suggestions.", added: 2 });
  // (what went to the AI: the brief — and nothing of a row)
  const prompt = fs.readFileSync(PROMPT_FILE, "utf8");
  assert.match(prompt, /calendar\.refresh: 36 clicks/);
  assert.ok(!prompt.includes("Anna"));
  // (the suggestions are rows, their key made a plain name)
  const { findDatabase } = await import("@/plugins/workspace/api");
  const w = await import("@/plugins/workspace/store");
  const db = w.rowsOf(findDatabase("@introspection-ext.i2")!)!;
  const rows = () => w.rowsOf(findDatabase("@introspection-ext.i2")!)!.rows.map((r) => ({ id: r.id, title: r.title, key: String(r.cells.pkey ?? ""), status: db.schema.properties.find((x) => x.id === "pstatus")!.options!.find((o) => o.id === r.cells.pstatus)?.name }));
  assert.deepEqual(rows().map((r) => [r.key, r.status]).sort(), [["hide-altes-projekt", "New"], ["refresh-calendar-by-clock", "New"]]);
  // (the hint stands on the page that waits, with the way to the overview)
  const hints = (await import("@/lib/hints")).hintsFor("/workspace/[id]", String(p.finanzen));
  assert.equal(hints.length, 1);
  assert.deepEqual([hints[0].href, hints[0].source], ["/workspace/introspection", "introspection.suggest"]);
  // (the review queue shows the new ones; its buttons decide)
  const { invokeLambda } = await import("@/plugins/workspace/lambdas/run");
  const queue = await invokeLambda("introspection.review", {});
  assert.equal(queue.ok && (queue.result as unknown[]).length, 2);
  const one = rows().find((r) => r.key === "hide-altes-projekt")!;
  const act = await runFlow("introspection.review-act", { item: String(one.id), action: "dismiss" }, { trigger: { kind: "manual" } });
  assert.deepEqual([act.status, act.output], ["done", { message: "Dismissed." }], String(act.error));
  // (asked again — the AI is told what was suggested, and says one of them once more: no second row, the dismissed one stays so)
  answer(["hide-altes-projekt", "start-page-finanzen"]);
  const second = await runFlow("introspection.suggest", { days: 30 }, { trigger: { kind: "manual" } });
  assert.deepEqual(second.output, { message: "1 new suggestions.", added: 1 });
  assert.match(fs.readFileSync(PROMPT_FILE, "utf8"), /hide-altes-projekt \[Dismissed\]/);
  assert.deepEqual(rows().map((r) => [r.key, r.status]).sort(), [["hide-altes-projekt", "Dismissed"], ["refresh-calendar-by-clock", "New"], ["start-page-finanzen", "New"]]);
});

test("the overview's view renders — with what the function gives, and with nothing noted", { skip }, async () => {
  await world();
  const { renderView } = await import("@/plugins/workspace/view-template");
  const { vnodeToString } = await import("@/plugins/workspace/card-template");
  const { findDatabase } = await import("@/plugins/workspace/api");
  const w = await import("@/plugins/workspace/store");
  const dbId = findDatabase("@introspection-ext.i2")!;
  const db = w.rowsOf(dbId)!;
  const template = db.schema.views.find((v) => v.type === "app")!.template!;
  const o = await overview();
  const render = (dataO: unknown) => renderView(template, { rows: db.rows, props: db.schema.properties, titleName: db.schema.titleName, state: {}, app: {}, db: { id: dbId, title: "Introspection" }, now: new Date(), data: { o: dataO } } as never);
  const full = render(o);
  assert.deepEqual(full.errors, []);
  const text = full.nodes.map((n) => vnodeToString(n)).join(" ");
  for (const word of ["Finanzen", "Altes Projekt", "mail.sync", "finance.balances", "calendar.refresh", "Titel Refresh Calendar by clock"]) assert.ok(text.includes(word), `the view shows ${word}`);
  const none = render({ ...o, empty: true });
  assert.deepEqual(none.errors, []);
  assert.match(none.nodes.map((n) => vnodeToString(n)).join(" "), /Nothing noted yet/);
});

/** The suggestions as the tests read them: each row with its fields by name. */
async function suggestions() {
  const { findDatabase } = await import("@/plugins/workspace/api");
  const w = await import("@/plugins/workspace/store");
  const dbId = findDatabase("@introspection-ext.i2")!;
  const db = w.rowsOf(dbId)!;
  const name = (prop: string, v: unknown) => db.schema.properties.find((x) => x.id === prop)?.options?.find((o) => o.id === v)?.name ?? "";
  return db.rows.map((r) => ({ id: r.id, title: r.title, kind: name("pkind", r.cells.pkind), status: name("pstatus", r.cells.pstatus), what: String(r.cells.pwhat ?? ""), pitch: String(r.cells.ppitch ?? ""), asks: String(r.cells.pasks ?? ""), notes: String(r.cells.pnotes ?? ""), brief: String(r.cells.pbrief ?? ""), result: String(r.cells.presult ?? ""), undo: Number(r.cells.pundo) || 0, made: String(r.cells.pmade ?? "") }));
}

const WISH = "A place to keep which books I lent to whom";
const pitched = (brief: string, pitch = "A small lending list.\n\n**You see:** who has which book.\n\n**It asks for:** nothing") =>
  (process.env.FAKE_CLAUDE_OUTPUT = JSON.stringify({ pitch, asks: ["Should films go in too?", "  "], brief }));

test("what you need, pitched — and pitched again with what you said; nothing is built", { skip }, async () => {
  await world();
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const w = await import("@/plugins/workspace/store");
  const pagesBefore = w.tree().length;

  pitched("Build a page “Lending” with a database “Loans” (Book: text, To: text, Since: date).");
  const wish = await runFlow("introspection.wish", { wish: `${WISH}\nwith a reminder after four weeks` }, { trigger: { kind: "button" } });
  assert.equal(wish.status, "done", String(wish.error));
  const mine = (await suggestions()).find((s) => s.title === WISH)!;
  assert.deepEqual([mine.kind, mine.status], ["New app", "Pitched"]);
  assert.match(mine.what, /with a reminder after four weeks/);
  assert.match(mine.pitch, /\*\*You see:\*\* who has which book/);
  assert.equal(mine.asks, "• Should films go in too?");
  assert.match(mine.brief, /^Build a page “Lending”/);
  // (what the AI was given: the wish in the person's words, the kit, the names and counts — never a row's own title)
  const first = fs.readFileSync(PROMPT_FILE, "utf8");
  assert.match(first, /What \(the person's own words\): A place to keep which books I lent to whom/);
  assert.match(first, /Zeff is built from a kit/);
  assert.match(first, /calendar\.refresh: 36 clicks/);
  assert.ok(!first.includes("Anna"));

  // Refined: what you said is kept with the suggestion and goes to the AI with the pitch so far (a comma and a "=" in it stay yours).
  pitched("Build a page “Lending” with a database “Loans” (Book: text, To: text, Since: date). Books only.", "A lending list for books only.");
  const again = await runFlow("introspection.pitch", { note: "Books only, color=blue" }, { trigger: { kind: "button" }, row: mine.id });
  assert.equal(again.status, "done", String(again.error));
  assert.deepEqual(again.output, { message: "Here is the pitch." });
  const refined = (await suggestions()).find((s) => s.id === mine.id)!;
  assert.equal(refined.pitch, "A lending list for books only.");
  assert.equal(refined.notes, "Books only, color=blue");
  assert.match(refined.brief, /Books only\.$/);
  const second = fs.readFileSync(PROMPT_FILE, "utf8");
  assert.match(second, /THE PITCH SO FAR \(change it as the person says\):\nA small lending list\./);
  assert.match(second, /WHAT THE PERSON SAID ABOUT IT[^\n]*\nBooks only, color=blue/);
  const third = await runFlow("introspection.pitch", { note: "And the date it is due back" }, { trigger: { kind: "button" }, row: mine.id });
  assert.equal(third.status, "done", String(third.error));
  assert.equal((await suggestions()).find((s) => s.id === mine.id)!.notes, "Books only, color=blue\nAnd the date it is due back");

  // Not from a suggestion: it says so. An answer without a pitch: nothing is overwritten.
  const loose = await runFlow("introspection.pitch", {}, { trigger: { kind: "manual" } });
  assert.deepEqual([loose.status, loose.error], ["failed", "Start this from a suggestion on the Introspection page."]);
  process.env.FAKE_CLAUDE_OUTPUT = JSON.stringify({ pitch: "", asks: [], brief: "" });
  const empty = await runFlow("introspection.pitch", {}, { trigger: { kind: "button" }, row: mine.id });
  assert.equal(empty.status, "failed");
  assert.equal((await suggestions()).find((s) => s.id === mine.id)!.pitch, "A lending list for books only.");
  // Pitching builds nothing: no page was made but the suggestion's own row.
  assert.equal(w.tree().length, pagesBefore);
});

test("built by Zeff's assistant on your click only — what it changed is shown, and taken back as one", { skip }, async () => {
  await world();
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const { flowByName } = await import("@/plugins/workspace/flows/store");
  const w = await import("@/plugins/workspace/store");

  // What the plugin asks for is said before it is switched on — the assistant among it; granted, the build flow has it.
  const { packagePermissions } = await import("@/plugins/workspace/package-life");
  assert.ok(packagePermissions(pkgFile()).flows.some((x) => /^Build a suggestion: assistant; ai; write: @introspection-ext\.i2$/.test(x)), packagePermissions(pkgFile()).flows.join(" | "));
  assert.equal(flowByName("introspection.build")!.permissions.assistant, true);
  assert.equal(flowByName("introspection.pitch")!.permissions.assistant, undefined, "pitching can't build");

  pitched("Build a page “Lending” that says who has which book.");
  const wish = await runFlow("introspection.wish", { wish: "A lending page for my books" }, { trigger: { kind: "button" } });
  assert.equal(wish.status, "done", String(wish.error));
  const mine = (await suggestions()).find((s) => s.title === "A lending page for my books")!;

  // The assistant, with a stand-in for the AI that answers round by round: make the page, then say so.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-introspection-build-"));
  const cli = path.join(dir, "fake-rounds.mjs");
  fs.writeFileSync(
    cli,
    `import fs from "node:fs";\nimport path from "node:path";\nconst dir = ${JSON.stringify(dir)};\nlet prompt = "";\nprocess.stdin.on("data", (d) => (prompt += d));\nprocess.stdin.on("end", () => {\n  const steps = JSON.parse(fs.readFileSync(path.join(dir, "steps.json"), "utf8"));\n  const nFile = path.join(dir, "n.txt");\n  const n = fs.existsSync(nFile) ? Number(fs.readFileSync(nFile, "utf8")) : 0;\n  fs.writeFileSync(nFile, String(n + 1));\n  fs.writeFileSync(path.join(dir, "prompt-" + n + ".txt"), prompt);\n  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", structured_output: steps[Math.min(n, steps.length - 1)], total_cost_usd: 0.001 }));\n});\n`,
  );
  fs.writeFileSync(path.join(dir, "steps.json"), JSON.stringify([{ calls: [{ tool: "workspace_create_page", args: { title: "Lending", markdown: "Who has which book." } }], reply: "" }, { calls: [], reply: "I built the page “Lending”." }]));
  const realCli = process.env.CLAUDE_CLI;
  process.env.CLAUDE_CLI = cli;
  try {
    // A dry run hands nothing to the assistant.
    const dry = await runFlow("introspection.build", {}, { trigger: { kind: "button" }, row: mine.id, dry: true });
    assert.equal(dry.status, "done", String(dry.error));
    assert.ok(!fs.existsSync(path.join(dir, "n.txt")), "the AI wasn't asked");
    assert.equal((await suggestions()).find((s) => s.id === mine.id)!.status, "Pitched");

    const build = await runFlow("introspection.build", {}, { trigger: { kind: "button" }, row: mine.id });
    assert.equal(build.status, "done", String(build.error));
    assert.deepEqual(build.output, { message: "Built — what changed is listed below." });
  } finally {
    process.env.CLAUDE_CLI = realCli;
  }
  // (the assistant got the order, word for word — and nothing else of the row)
  assert.match(fs.readFileSync(path.join(dir, "prompt-0.txt"), "utf8"), /Nutzer: Build a page “Lending” that says who has which book\./);
  const built = (await suggestions()).find((s) => s.id === mine.id)!;
  assert.equal(built.status, "Built");
  assert.equal(built.result, "I built the page “Lending”.");
  assert.ok(built.undo > 0);
  assert.match(built.made, /^\/workspace\/\d+$/);
  const page = Number(built.made.split("/").pop());
  assert.equal(w.getPage(page)!.title, "Lending");

  // The change card's content: the page it made, under the suggestion's name — and Undo takes the build back, not the suggestion.
  const { undoChanges } = await import("@/plugins/workspace/undo-changes");
  const set = (await undoChanges(built.undo))!;
  assert.equal(set.label, "Introspection: A lending page for my books");
  assert.deepEqual(set.changes.map((c) => [c.kind, c.how, c.title]), [["page", "made", "Lending"]]);
  await (await import("@/plugins/workspace/undo")).undo(built.undo);
  assert.ok(w.getPage(page)!.archivedAt);
  assert.equal((await suggestions()).find((s) => s.id === mine.id)!.pitch.length > 0, true, "the pitch stays");

  // Nothing pitched: nothing to build.
  const { findDatabase } = await import("@/plugins/workspace/api");
  const bare = w.addRow(findDatabase("@introspection-ext.i2")!, { title: "Bare" });
  const none = await runFlow("introspection.build", {}, { trigger: { kind: "button" }, row: bare });
  assert.deepEqual([none.status, none.error], ["failed", "There is no pitch yet — pitch it first."]);
});

test("the workbench: a pitched suggestion shows its pitch, the order and “Build it”; a built one what changed", { skip }, async () => {
  await world();
  const { renderView, parseView } = await import("@/plugins/workspace/view-template");
  const { vnodeToString } = await import("@/plugins/workspace/card-template");
  const { findDatabase } = await import("@/plugins/workspace/api");
  const w = await import("@/plugins/workspace/store");
  const dbId = findDatabase("@introspection-ext.i2")!;
  const template = w.rowsOf(dbId)!.schema.views.find((v) => v.type === "app")!.template!;
  assert.deepEqual(parseView(template).warnings, [], "nothing in the view is ignored");
  const all = await suggestions();
  const pitchedRow = all.find((s) => s.title === WISH)!;
  const builtRow = all.find((s) => s.status === "Built")!;
  const o = await overview();
  const draw = (selected: number) => {
    const db = w.rowsOf(dbId)!;
    const r = renderView(template, { rows: db.rows, props: db.schema.properties, titleName: db.schema.titleName, state: { selected: String(selected), note: "" }, app: {}, db: { id: dbId, title: "Introspection" }, now: new Date(), data: { o } } as never);
    assert.deepEqual(r.errors, []);
    const flat: { t: string; a: Record<string, string> }[] = [];
    const walk = (ns: unknown[]) => ns.forEach((n) => typeof n !== "string" && (flat.push(n as never), walk((n as { c: unknown[] }).c)));
    walk(r.nodes);
    return { text: r.nodes.map((n) => vnodeToString(n)).join(" "), flat };
  };
  const p = draw(pitchedRow.id);
  for (const word of ["The pitch", "A lending list for books only.", "Open questions", "Should films go in too?", "What you said so far", "The order for the assistant", "In the works", "Something you need?"]) assert.ok(p.text.includes(word), `the workbench shows “${word}”`);
  const buttons = p.flat.filter((n) => n.t === "button");
  const build = buttons.find((b) => b.a.run === "introspection.build")!;
  assert.equal(build.a.row, String(pitchedRow.id));
  assert.match(build.a.confirm, /Hand this to Zeff's assistant to build\?/);
  const refine = buttons.find((b) => b.a.run === "introspection.pitch" && b.a.row === String(pitchedRow.id))!;
  assert.equal(refine.a.label, "Refine the pitch");
  assert.equal(refine.a.with, '{"note": ""}');
  assert.ok(!p.flat.some((n) => n.t === "changes"));
  // (no button of the view hands a row's text to the assistant itself: that is the flow's, behind its permission)
  assert.ok(!buttons.some((b) => b.a.action === "assistant"));

  const b = draw(builtRow.id);
  assert.ok(b.text.includes("I built the page “Lending”."));
  const card = b.flat.find((n) => n.t === "changes")!;
  assert.deepEqual([card.a.undo, card.a.undone], [String(builtRow.undo), "unbuilt"]);
  // (the status is kept by its option: s5 is “Pitched”)
  assert.ok(b.flat.some((n) => n.t === "on" && n.a.event === "unbuilt" && n.a.action === "set" && n.a.prop === "pstatus" && n.a.value === "s5" && n.a.row === String(builtRow.id)), "taken back: the suggestion is pitched again");
  assert.ok(!b.flat.some((n) => n.t === "button" && n.a.run === "introspection.build"), "a built one isn't built twice");
});
