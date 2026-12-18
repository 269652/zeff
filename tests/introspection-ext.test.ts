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
 * title) and proposes each suggestion — on its page and in the review queue, to take on, put off or dismiss, never twice; what
 * stands in the way of what is built waits there as a repair; taken on, either is a row to pitch and build; its view renders.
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

/** What waits for your word, as the Introspection page reads it (the flow behind its <data name="w">). */
type Waiting = { suggestions: { id: number; key: string; title: string; why: string; detail: string; kind: string; effort: string; href: string }[]; repairs: { id: number; key: string; title: string; why: string; detail: string; kind: string; href: string }[]; later: number };
async function waiting(): Promise<Waiting> {
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const r = await runFlow("introspection.waiting", {}, { trigger: { kind: "manual" } });
  assert.equal(r.status, "done", String(r.error));
  return r.output as Waiting;
}

/** The rows of Introspection's database: what was taken on (and what 0.2 kept). */
async function rowsNow() {
  const { findDatabase } = await import("@/plugins/workspace/api");
  const w = await import("@/plugins/workspace/store");
  const db = w.rowsOf(findDatabase("@introspection-ext.i2")!)!;
  return db.rows.map((r) => ({ id: r.id, title: r.title, key: String(r.cells.pkey ?? ""), status: db.schema.properties.find((x) => x.id === "pstatus")!.options!.find((o) => o.id === r.cells.pstatus)?.name, kind: db.schema.properties.find((x) => x.id === "pkind")!.options!.find((o) => o.id === r.cells.pkind)?.name, what: String(r.cells.pwhat ?? ""), why: String(r.cells.pwhy ?? "") }));
}

test("looking for suggestions: a hint on the slow page, the AI's suggestions waiting for your word — on the page and in the review queue; never twice, a dismissed one stays dismissed", { skip }, async () => {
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
  // (they wait for your word, their key made a plain name — no row yet: a row is what you took on)
  const w1 = await waiting();
  assert.deepEqual(w1.suggestions.map((s) => s.key).sort(), ["hide-altes-projekt", "refresh-calendar-by-clock"]);
  const refresh = w1.suggestions.find((s) => s.key === "refresh-calendar-by-clock")!;
  assert.deepEqual([refresh.title, refresh.kind, refresh.effort, refresh.detail, refresh.why], ["Titel Refresh Calendar by clock", "Automation", "Small", "Run it by the clock every hour.", "36 clicks on 6 days."]);
  assert.deepEqual(await rowsNow(), []);
  // (the hint stands on the page that waits, with the way to the overview)
  const hints = (await import("@/lib/hints")).hintsFor("/workspace/[id]", String(p.finanzen));
  assert.equal(hints.length, 1);
  assert.deepEqual([hints[0].href, hints[0].source], ["/workspace/introspection", "introspection.suggest"]);
  // (the review queue shows them, under the app's own heading; its buttons decide them as the page's do)
  const { reviewItems, reviewAct } = await import("@/lib/review");
  const queue = (await reviewItems()).items.filter((i) => i.source === "kit.introspection-ext.suggestions");
  assert.deepEqual(queue.map((i) => i.title).sort(), ["Titel Refresh Calendar by clock", "Titel hide-altes-projekt"]);
  assert.equal(queue[0].kind, "Suggestions for your Zeff");
  const hide = w1.suggestions.find((s) => s.key === "hide-altes-projekt")!;
  const act = await runFlow("introspection.decide", { id: hide.id, verdict: "dismissed" }, { trigger: { kind: "button" } });
  assert.equal(act.status, "done", String(act.error));
  await reviewAct(`kit.introspection-ext.suggestions:${refresh.id}`, "later");
  const w2 = await waiting();
  assert.deepEqual([w2.suggestions.length, w2.later], [0, 1], "one dismissed, one put off");
  // (asked again — the AI is told what was suggested, and says one of them once more: not twice, the dismissed one stays so)
  answer(["hide-altes-projekt", "start-page-finanzen"]);
  const second = await runFlow("introspection.suggest", { days: 30 }, { trigger: { kind: "manual" } });
  assert.deepEqual(second.output, { message: "1 new suggestions.", added: 1 });
  const told = fs.readFileSync(PROMPT_FILE, "utf8");
  assert.match(told, /hide-altes-projekt \[Dismissed\]/);
  assert.match(told, /refresh-calendar-by-clock \[New\]/);
  const w3 = await waiting();
  assert.deepEqual(w3.suggestions.map((s) => s.key), ["start-page-finanzen"]);
  // (“Pitch it …”: taken on, it is a row under “Accepted — still to do” — and the flow names it, for the button to open it)
  const took = await runFlow("introspection.decide", { id: w3.suggestions[0].id, verdict: "accepted" }, { trigger: { kind: "button" } });
  assert.equal(took.status, "done", String(took.error));
  const row = (await rowsNow()).find((r) => r.key === "start-page-finanzen")!;
  assert.deepEqual([row.title, row.status, row.kind, row.what], ["Titel start-page-finanzen", "Accepted", "Automation", "Run it by the clock every hour."]);
  assert.deepEqual(took.output, { message: "Taken on — it is under “Accepted — still to do”.", row: row.id });
  assert.deepEqual((await waiting()).suggestions, []);
  assert.equal((await reviewItems()).items.some((i) => i.source === "kit.introspection-ext.suggestions"), false);
});

test("what stands in the way: a flow that fails waits as a repair — with a hint on its page; taken on, it is a row to pitch; repaired, it goes by itself", { skip }, async () => {
  await world();
  const s = await import("@/plugins/workspace/flows/store");
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const failing = s.createFlow({ name: "mine.breaks", title: "Breaks", permissions: {}, nodes: [{ id: "x", kind: "fail", message: "Nope." }] });
  for (let i = 0; i < 3; i++) await runFlow(failing, {});
  const check = await runFlow("introspection.check", {}, { trigger: { kind: "manual" } });
  assert.equal(check.status, "done", String(check.error));
  const w = await waiting();
  const fix = w.repairs.find((r) => r.key === "health.flow-fails.mine.breaks")!;
  assert.ok(fix, JSON.stringify(w.repairs));
  assert.deepEqual([fix.title, fix.kind, fix.href], ["The flow “Breaks” fails", "Repair", `/studio?flow=${failing.pageId}`]);
  assert.match(fix.why, /^3 of 3 runs of mine\.breaks failed/);
  // (the offer says when the flow first failed: kit.health's observedAt, passed on by the check)
  const { getProposal, offerMetrics } = await import("@/lib/proposals");
  const { getSqlite } = await import("@/db");
  const firstFail = (getSqlite().prepare("select min(started_at) at from ws_flow_runs where name = ? and status = 'failed' and dry = 0").get("mine.breaks") as { at: string }).at;
  assert.equal(getProposal(fix.id)?.observedAt, firstFail);
  // (a hint on the flow's own page, to the review queue)
  const hints = (await import("@/lib/hints")).hintsFor("/workspace/[id]", String(failing.pageId));
  assert.deepEqual(hints.map((h) => [h.text, h.href]), [["The flow “Breaks” fails", "/heute#review"]]);
  // (taken on: a row of kind Repair — what would help, where, and the last error, for the pitch)
  const took = await runFlow("introspection.decide", { id: fix.id, verdict: "accepted" }, { trigger: { kind: "button" } });
  assert.equal(took.status, "done", String(took.error));
  const row = (await rowsNow()).find((r) => r.key === "health.flow-fails.mine.breaks")!;
  assert.deepEqual([row.kind, row.status], ["Repair", "Accepted"]);
  assert.match(row.what, new RegExp(`Where: /studio\\?flow=${failing.pageId}`));
  assert.match(row.why, /The last error: Nope\./);
  assert.equal((await import("@/lib/hints")).hintsFor("/workspace/[id]", String(failing.pageId)).length, 0, "decided: its hint is gone");
  // (another one that went away by itself — the flow switched off — goes from the page at the next look)
  const waits = s.createFlow({ name: "mine.waits", title: "Waits", permissions: {}, requested: { ai: true }, nodes: [{ id: "r", kind: "return", value: 1 }] });
  await runFlow("introspection.check", {}, { trigger: { kind: "manual" } });
  const waitsOffer = (await waiting()).repairs.find((r) => r.key === "health.flow-waits.mine.waits");
  assert.ok(waitsOffer);
  assert.equal(getProposal(waitsOffer.id)?.observedAt, null, "waiting for a permission: no time known, none made up");
  // (the repair taken on, the flow still failing: the next look found it again — persisting, not resolved)
  assert.equal(offerMetrics().afterAccept.persisting, 1);
  s.saveFlow(waits.pageId, { ...s.flowByName("mine.waits")!, permissions: { ai: true } });
  await runFlow("introspection.check", {}, { trigger: { kind: "manual" } });
  assert.equal((await waiting()).repairs.some((r) => r.key === "health.flow-waits.mine.waits"), false);
});

test("a suggestion 0.2 kept as a row: carried to the review queue at the next look — taken on, it is that row", { skip }, async () => {
  await world();
  const { findDatabase } = await import("@/plugins/workspace/api");
  const w = await import("@/plugins/workspace/store");
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const dbId = findDatabase("@introspection-ext.i2")!;
  const schema = w.rowsOf(dbId)!.schema;
  const opt = (prop: string, name: string) => schema.properties.find((x) => x.id === prop)!.options!.find((o) => o.name === name)!.id;
  const old = w.addRow(dbId, { title: "Put Finanzen first", cells: { pstatus: opt("pstatus", "New"), pkind: opt("pkind", "Setting"), pkey: "finanzen-first", pwhat: "Move it to the top of the menu.", pwhy: "Opened every morning." } });
  process.env.FAKE_CLAUDE_OUTPUT = JSON.stringify({ suggestions: [] });
  const look = await runFlow("introspection.suggest", { days: 30 }, { trigger: { kind: "manual" } });
  assert.equal(look.status, "done", String(look.error));
  const carried = (await waiting()).suggestions.find((x) => x.key === "finanzen-first")!;
  assert.deepEqual([carried.title, carried.kind, carried.detail], ["Put Finanzen first", "Setting", "Move it to the top of the menu."]);
  assert.equal((await rowsNow()).find((r) => r.id === old)!.status, "Proposed", "the row stays, out of the page's lists");
  const took = await runFlow("introspection.decide", { id: carried.id, verdict: "accepted" }, { trigger: { kind: "button" } });
  assert.deepEqual(took.output, { message: "Taken on — it is under “Accepted — still to do”.", row: old });
  assert.equal((await rowsNow()).find((r) => r.id === old)!.status, "Accepted");
  assert.equal((await rowsNow()).filter((r) => r.key === "finanzen-first").length, 1, "no second row");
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
  const waits: Waiting = {
    suggestions: [{ id: 41, key: "refresh-calendar-by-clock", title: "Titel Refresh Calendar by clock", why: "36 clicks on 6 days.", detail: "Run it by the clock every hour.", kind: "Automation", effort: "Small", href: "" }],
    repairs: [{ id: 42, key: "health.flow-fails.mine.breaks", title: "The flow “Breaks” fails", why: "3 of 3 runs of mine.breaks failed in the last 14 days.", detail: "Open its last failed run.", kind: "Repair", href: "/studio?flow=7" }],
    later: 2,
  };
  const render = (dataO: unknown) => renderView(template, { rows: db.rows, props: db.schema.properties, titleName: db.schema.titleName, state: {}, app: {}, db: { id: dbId, title: "Introspection" }, now: new Date(), data: { o: dataO, w: waits } } as never);
  const full = render(o);
  assert.deepEqual(full.errors, []);
  const text = full.nodes.map((n) => vnodeToString(n)).join(" ");
  for (const word of ["Finanzen", "Altes Projekt", "mail.sync", "finance.balances", "calendar.refresh", "Titel Refresh Calendar by clock", "What stands in the way", "The flow “Breaks” fails", "2 put off for later"]) assert.ok(text.includes(word), `the view shows ${word}`);
  // (its buttons decide through the app's own flow; “Pitch it …” and “Have it repaired …” open the row it becomes)
  const flat: { t: string; a: Record<string, string> }[] = [];
  const walk = (ns: unknown[]) => ns.forEach((n) => typeof n !== "string" && (flat.push(n as never), walk((n as { c: unknown[] }).c)));
  walk(full.nodes);
  // (what it found is an adaptive slot — docs/adaptive-slots.md: each part a candidate that arranges itself; what Zeff can make better first)
  const slot = flat.find((n) => n.t === "adaptive");
  assert.equal(slot?.a.name, "self-improvement.insights");
  assert.deepEqual(flat.filter((n) => n.t === "candidate").map((n) => [n.a.id, n.a.weight]), [["improve", "3"], ["hurts", "2"], ["used", "1"], ["unused", "1"], ["routines", "1"], ["ways", "1"], ["hours", "1"], ["repairs", "1"]]);
  // (the repairs of real problems as a benchmark to download — rsi.report, <download>)
  assert.ok(flat.some((n) => n.t === "download" && n.a.type === "json"), "a benchmark to download");
  assert.ok(flat.some((n) => n.t === "improve"), "<improve/> among them");
  const pitch = flat.find((n) => n.t === "button" && n.a.label === "Pitch it …" && n.a.run === "introspection.decide")!;
  assert.deepEqual([pitch.a.with, pitch.a.fill, pitch.a.emit, pitch.a.row], ["id=41, verdict=accepted", "selected=row", "decided", undefined]);
  assert.ok(flat.some((n) => n.t === "button" && n.a.label === "Have it repaired …" && n.a.with === "id=42, verdict=accepted" && n.a.fill === "selected=row"));
  assert.ok(flat.some((n) => n.t === "button" && n.a.label === "Later" && n.a.with === "id=41, verdict=later"));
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
  // (the kit as it is here, read off — not described from memory: the actions by group, the permissions, this computer)
  assert.match(first, /THE KIT ON THIS COMPUTER[\s\S]*cli\.run[\s\S]*PERMISSIONS a flow asks for[\s\S]*THIS COMPUTER \(/);
  assert.ok(first.length < 40_000, `the prompt stays short enough: ${first.length}`);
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
  assert.deepEqual([loose.status, loose.error], ["failed", "Start this from a suggestion on the Self Improvement page."]);
  process.env.FAKE_CLAUDE_OUTPUT = JSON.stringify({ pitch: "", asks: [], brief: "" });
  const empty = await runFlow("introspection.pitch", {}, { trigger: { kind: "button" }, row: mine.id });
  assert.equal(empty.status, "failed");
  assert.equal((await suggestions()).find((s) => s.id === mine.id)!.pitch, "A lending list for books only.");
  // Pitching builds nothing: no page was made but the suggestion's own row.
  assert.equal(w.tree().length, pagesBefore);
});

test("tried by Zeff's assistant on your click only — on trial, steered into the same trial, what it changed shown and rolled back as one", { skip }, async () => {
  await world();
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const { flowByName } = await import("@/plugins/workspace/flows/store");
  const w = await import("@/plugins/workspace/store");

  // What the plugin asks for is said before it is switched on — the assistant among it; granted, the build flow has it.
  const { packagePermissions } = await import("@/plugins/workspace/package-life");
  assert.ok(packagePermissions(pkgFile()).flows.some((x) => /^Try a suggestion: assistant; ai; write: @introspection-ext\.i2$/.test(x)), packagePermissions(pkgFile()).flows.join(" | "));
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
  fs.writeFileSync(
    path.join(dir, "steps.json"),
    JSON.stringify([
      { calls: [{ tool: "workspace_create_page", args: { title: "Lending", markdown: "Who has which book." } }], reply: "" },
      { calls: [], reply: "I built the page “Lending”." },
      // (steered: the second run)
      { calls: [{ tool: "workspace_create_page", args: { title: "Lending dates", markdown: "When each book went." } }], reply: "" },
      { calls: [], reply: "I added a page for the dates." },
    ]),
  );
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
    assert.deepEqual(build.output, { message: "On trial — try it; what changed is listed below." });
  } finally {
    process.env.CLAUDE_CLI = realCli;
  }
  // (the assistant got the order, word for word — and nothing else of the row)
  assert.match(fs.readFileSync(path.join(dir, "prompt-0.txt"), "utf8"), /Nutzer: Build a page “Lending” that says who has which book\./);
  const built = (await suggestions()).find((s) => s.id === mine.id)!;
  assert.equal(built.status, "On trial");
  assert.equal(built.result, "I built the page “Lending”.");
  assert.ok(built.undo > 0);
  assert.match(built.made, /^\/workspace\/\d+$/);
  const page = Number(built.made.split("/").pop());
  assert.equal(w.getPage(page)!.title, "Lending");
  // On trial: its entry of the undo history is held — not dropped among the last 40 — until it is kept or rolled back.
  const undoMod = await import("@/plugins/workspace/undo");
  assert.equal(undoMod.undoEntries().find((e) => e.id === built.undo)!.held, true);

  // Steered: the assistant hears what should be different and changes what it built — into the same entry.
  process.env.CLAUDE_CLI = cli;
  try {
    const steer = await runFlow("introspection.build", { steer: "Add a page for the dates as well." }, { trigger: { kind: "button" }, row: mine.id });
    assert.equal(steer.status, "done", String(steer.error));
    assert.deepEqual(steer.output, { message: "Steered — still on trial; what changed is listed below." });
  } finally {
    process.env.CLAUDE_CLI = realCli;
  }
  const asked = fs.readFileSync(path.join(dir, "prompt-2.txt"), "utf8");
  assert.match(asked, /Add a page for the dates as well\./);
  assert.match(asked, /do not build it anew/);
  const steered = (await suggestions()).find((s) => s.id === mine.id)!;
  assert.deepEqual([steered.status, steered.undo, steered.made, steered.result], ["On trial", built.undo, built.made, "I added a page for the dates."]);
  assert.match(steered.notes, /Steered: Add a page for the dates as well\./);
  const dates = w.tree().find((x) => x.title === "Lending dates")!;

  // The change card's content: the page it made, under the suggestion's name — and Undo takes the build back, not the suggestion.
  const { undoChanges } = await import("@/plugins/workspace/undo-changes");
  const set = (await undoChanges(built.undo))!;
  assert.equal(set.label, "Self Improvement: A lending page for my books");
  assert.deepEqual(set.changes.map((c) => [c.kind, c.how, c.title]).sort(), [["page", "made", "Lending"], ["page", "made", "Lending dates"]], "the build and what was steered into it");
  await undoMod.undo(built.undo);
  assert.ok(w.getPage(page)!.archivedAt);
  assert.ok(w.getPage(dates.id)!.archivedAt, "rolled back as one");
  assert.equal(undoMod.undoEntries().find((e) => e.id === built.undo)!.held, false, "rolled back: no longer held");
  assert.equal((await suggestions()).find((s) => s.id === mine.id)!.pitch.length > 0, true, "the pitch stays");

  // Nothing pitched: nothing to build.
  const { findDatabase } = await import("@/plugins/workspace/api");
  const bare = w.addRow(findDatabase("@introspection-ext.i2")!, { title: "Bare" });
  const none = await runFlow("introspection.build", {}, { trigger: { kind: "button" }, row: bare });
  assert.deepEqual([none.status, none.error], ["failed", "There is no pitch yet — pitch it first."]);
});

test("kept: the trial ends — its entry of the history no longer held, the change as it is; the flow asks for nothing (an update gives it no permission)", { skip }, async () => {
  await world();
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const { findDatabase } = await import("@/plugins/workspace/api");
  const w = await import("@/plugins/workspace/store");
  const undoMod = await import("@/plugins/workspace/undo");
  const scratch = w.createPage({ title: "Scratch" });
  const { undoId } = await undoMod.undoable("A trial", () => w.updatePage(scratch, { title: "Scratch on trial" }), "ai", { hold: true });
  assert.ok(undoId);
  const row = w.addRow(findDatabase("@introspection-ext.i2")!, { title: "Kept one" });
  // (s9: “On trial”)
  w.setCell(row, "pstatus", "s9");
  w.setCell(row, "pundo", undoId);
  const kept = await runFlow("introspection.keep", {}, { trigger: { kind: "button" }, row });
  assert.equal(kept.status, "done", String(kept.error));
  assert.deepEqual(kept.output, { message: "Kept — it stays as it is." });
  assert.equal(undoMod.undoEntries().find((e) => e.id === undoId)!.held, false);
  assert.equal(w.getPage(scratch)!.title, "Scratch on trial");
  // (the page marks it done — <on event="kept"> — so the flow needs no permission an update would have to give it)
  const { packagePermissions } = await import("@/plugins/workspace/package-life");
  assert.ok(!packagePermissions(pkgFile()).flows.some((x) => x.startsWith("Keep a change on trial")), packagePermissions(pkgFile()).flows.join(" | "));
});

test("in the menu: Self Improvement opens its page", { skip }, async () => {
  await world();
  const { allApps } = await import("@/plugins/tabs");
  const { packagePage } = await import("@/plugins/workspace/package-refs");
  const app = allApps().find((a) => a.label === "Self Improvement")!;
  assert.ok(app, allApps().map((a) => a.label).join(", "));
  assert.deepEqual([app.href, app.place, app.short], [`/workspace/${packagePage("@introspection-ext.i1")}`, "menu", "Improve"]);
});

test("the workbench: a pitched suggestion shows its pitch, the order and “Try it”; one on trial what changed, Keep, Steer and Roll back", { skip }, async () => {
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
  const builtRow = all.find((s) => s.status === "On trial")!;
  const o = await overview();
  const draw = (selected: number) => {
    const db = w.rowsOf(dbId)!;
    const r = renderView(template, { rows: db.rows, props: db.schema.properties, titleName: db.schema.titleName, state: { selected: String(selected), note: "", steer: "" }, app: {}, db: { id: dbId, title: "Introspection" }, now: new Date(), data: { o, w: { suggestions: [], repairs: [], later: 0 } } } as never);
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
  assert.match(build.a.confirm, /Hand this to Zeff's assistant to try it out\?/);
  assert.equal(build.a.label, "Try it");
  const refine = buttons.find((b) => b.a.run === "introspection.pitch" && b.a.row === String(pitchedRow.id))!;
  assert.equal(refine.a.label, "Refine the pitch");
  assert.equal(refine.a.with, '{"note": ""}');
  assert.ok(!p.flat.some((n) => n.t === "changes"));
  // (no button of the view hands a row's text to the assistant itself: that is the flow's, behind its permission)
  assert.ok(!buttons.some((b) => b.a.action === "assistant"));

  const b = draw(builtRow.id);
  for (const word of ["On trial", "I added a page for the dates.", "Steer it — what should be different?", "Keep, steer or roll back …"]) assert.ok(b.text.includes(word), `on trial it shows “${word}”`);
  const card = b.flat.find((n) => n.t === "changes")!;
  assert.deepEqual([card.a.undo, card.a.undone, card.a.label], [String(builtRow.undo), "unbuilt", "Roll back"]);
  // (the status is kept by its option: s5 is “Pitched”)
  assert.ok(b.flat.some((n) => n.t === "on" && n.a.event === "unbuilt" && n.a.action === "set" && n.a.prop === "pstatus" && n.a.value === "s5" && n.a.row === String(builtRow.id)), "taken back: the suggestion is pitched again");
  const again = b.flat.filter((n) => n.t === "button" && n.a.run === "introspection.build");
  assert.deepEqual(again.map((n) => [n.a.label, n.a.with]), [["Steer", '{"steer": ""}']], "on trial it is steered, not built twice");
  assert.ok(b.flat.some((n) => n.t === "button" && n.a.run === "introspection.keep" && n.a.emit === "kept" && n.a.row === String(builtRow.id)), "and kept");
  // (kept: the suggestion is done — s4 is “Done”)
  assert.ok(b.flat.some((n) => n.t === "on" && n.a.event === "kept" && n.a.action === "set" && n.a.prop === "pstatus" && n.a.value === "s4" && n.a.row === String(builtRow.id)), "kept: done");
});

test("the trail: routines done by hand, back and forth, what is taken back soon after, what fails and is started again", { skip }, async () => {
  const { pathToFileURL } = await import("node:url");
  const { patterns, sittings } = (await import(pathToFileURL(path.join(repoPlugin("introspection-ext"), "lambdas", "introspection.overview", "trail.mjs")).href)) as typeof import("./trail-types");
  const trail: { at: string; day: string; kind: string; name: string; ref: string; via: string; ok: number }[] = [];
  const add = (day: number, min: number, kind: string, name: string, extra: { ref?: string; via?: string; ok?: number } = {}) => {
    const at = new Date(Date.UTC(2026, 0, day, 9, 0) + min * 60_000).toISOString();
    trail.push({ at, day: at.slice(0, 10), kind, name, ref: extra.ref ?? "", via: extra.via ?? (kind === "page" ? "" : "click"), ok: extra.ok ?? 1 });
  };
  for (let d = 1; d <= 4; d++) {
    // (every morning by hand: the inbox, a ticket, its button — then a long pause: the next sitting)
    add(d, 0, "page", "/todos");
    add(d, 1, "page", "/workspace/[id]", { ref: "7" });
    add(d, 1.5, "page", "/workspace/[id]", { ref: "7" });
    add(d, 2, "action", "jira.assign");
    // (a flow a view runs by itself is not you)
    add(d, 2.2, "flow", "finance.balances", { via: "view" });
    // (back and forth between two pages)
    add(d, 20, "page", "/kalender");
    add(d, 20.5, "page", "/todos");
    add(d, 21, "page", "/kalender");
    add(d, 21.5, "page", "/todos");
    // (a button whose result is taken back at once)
    add(d, 22, "action", "todos.archive");
    add(d, 22.5, "undo", "todo");
    // (a flow that fails, started again)
    add(d, 23, "flow", "mail.sync", { ok: 0 });
    add(d, 23.5, "flow", "mail.sync");
  }
  assert.equal(sittings(trail).length, 8, "a pause of more than five minutes starts the next sitting");
  const p = patterns(trail);
  assert.deepEqual(p.routines.map((r) => [r.steps.map((s) => `${s.name}${s.ref ? `#${s.ref}` : ""}`).join(" > "), r.times, r.days]), [
    ["/kalender > /todos > todos.archive > mail.sync", 4, 4],
    ["/todos > /workspace/[id]#7 > jira.assign", 4, 4],
  ], "the same page twice in a row is one step; a view's own flow isn't; each step once — a shorter one inside a longer one is that one");
  assert.deepEqual(p.backForth.map((b) => [b.a.name, b.b.name, b.times]), [["/kalender", "/todos", 4]]);
  assert.deepEqual(p.undone.map((u) => [u.name, u.times]), [["todos.archive", 4]]);
  assert.deepEqual(p.retried.map((u) => [u.name, u.times]), [["mail.sync", 4]]);

  // the overview hands them on — on the page and to the AI
  await world();
  const o = (await overview()) as Overview & { routines: unknown[]; backForth: unknown[] };
  assert.ok(Array.isArray(o.routines) && Array.isArray(o.backForth));
  assert.match(o.brief, /ROUTINES[\s\S]*BACK AND FORTH[\s\S]*TAKEN BACK[\s\S]*FAILED AND STARTED AGAIN/);
});
