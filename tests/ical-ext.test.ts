import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

setupTempData();

/**
 * Calendar subscriptions (zeff-plugins/plugins/ical-ext): any calendar's private iCal link read into Zeff's calendar through events.save,
 * against calendars kept in memory (made-up appointments, addresses that are numbers so nothing is looked up). Repeating appointments
 * each occurrence, an excluded one left out, a moved one where it went, cancelled ones not, time zones (Outlook's Windows names too). A
 * link that fails is said by its host — never the link, a key to the calendar — and its calendar keeps what it had; a link removed on
 * the page takes its calendar with it. The page adds and removes links itself (plugin.save-setting add / drop), and only by a click.
 */
const skip = skipWithoutRepo("ical-ext");

type Appt = { calendar: string; id: string; title: string; start: string; end: string; allDay: boolean; location: string; description: string; showAs: string; organizer: string; attendees: string[] };
type Cal = { name: string; color: string; tz: string; events: unknown[] };
type Lib = {
  parseCalendar: (s: string) => Cal | null;
  appointmentsOf: (cal: Cal, id: string, from: string, to: string) => Appt[];
  feedsOf: (s: string) => { n: number; url: string | null; id: string; host: string }[];
  linkOf: (s: string) => string | null;
};
const lib = async () => (await import(pathToFileURL(path.join(repoPlugin("ical-ext"), "lambdas", "_lib.mjs")).href)) as Lib;
const ics = (lines: string[]) => lines.join("\r\n") + "\r\n";

const TEAM = ics([
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//EN",
  "X-WR-CALNAME:Team calendar",
  "X-APPLE-CALENDAR-COLOR:#3366FF",
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Berlin",
  "BEGIN:STANDARD",
  "DTSTART:19701025T030000",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "END:STANDARD",
  "END:VTIMEZONE",
  // Six Mondays; the second excluded, the third moved to the Tuesday afternoon.
  "BEGIN:VEVENT",
  "UID:weekly-1",
  "SUMMARY:Weekly sync",
  "DTSTART;TZID=Europe/Berlin:20260105T100000",
  "DTEND;TZID=Europe/Berlin:20260105T103000",
  "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=6",
  "EXDATE;TZID=Europe/Berlin:20260112T100000",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:weekly-1",
  "RECURRENCE-ID;TZID=Europe/Berlin:20260119T100000",
  "SUMMARY:Weekly sync (moved)",
  "DTSTART;TZID=Europe/Berlin:20260120T150000",
  "DTEND;TZID=Europe/Berlin:20260120T153000",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:allday-1",
  "SUMMARY:Offsite",
  "DTSTART;VALUE=DATE:20260108",
  "DTEND;VALUE=DATE:20260110",
  "TRANSP:TRANSPARENT",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:cancel-1",
  "SUMMARY:Called off",
  "DTSTART:20260107T090000Z",
  "DTEND:20260107T100000Z",
  "STATUS:CANCELLED",
  "END:VEVENT",
  // Outlook's way: a Windows zone name, an escaped comma, a folded line.
  "BEGIN:VEVENT",
  "UID:win-1",
  "SUMMARY:Outlook meeting",
  "DTSTART;TZID=W. Europe Standard Time:20260707T090000",
  "DTEND;TZID=W. Europe Standard Time:20260707T100000",
  "LOCATION:Room\\, 2",
  "DESCRIPTION:A long line that is folded over",
  "  two lines",
  "ATTENDEE;CN=Ada Example:mailto:ada@example.com",
  "ORGANIZER:mailto:boss@example.com",
  "END:VEVENT",
  // The last Friday of each month; a daily one begun years ago.
  "BEGIN:VEVENT",
  "UID:monthly-1",
  "SUMMARY:Month's end",
  "DTSTART;TZID=Europe/Berlin:20251226T160000",
  "DURATION:PT1H",
  "RRULE:FREQ=MONTHLY;BYDAY=-1FR",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:daily-1",
  "SUMMARY:Standup",
  "DTSTART;TZID=Europe/Berlin:20200101T083000",
  "DTEND;TZID=Europe/Berlin:20200101T084500",
  "RRULE:FREQ=DAILY",
  "END:VEVENT",
  "END:VCALENDAR",
]);

test("an iCal calendar read: each occurrence, one excluded left out, one moved where it went, all day, cancelled, time zones, folded lines", { skip }, async () => {
  const { parseCalendar, appointmentsOf } = await lib();
  assert.equal(parseCalendar("<html>not a calendar</html>"), null);
  const cal = parseCalendar(TEAM)!;
  assert.deepEqual([cal.name, cal.color], ["Team calendar", "#3366FF"]);
  const all = appointmentsOf(cal, "c1", "2026-01-01", "2026-08-01");
  const of = (uid: string) => all.filter((a) => a.id === uid || a.id.startsWith(`${uid}#`));

  const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(Date.UTC(y, mo - 1, d, h, mi)).toISOString();
  assert.deepEqual(
    of("weekly-1").map((a) => [a.id, a.title, a.start, a.end]),
    [
      [`weekly-1#${Date.UTC(2026, 0, 5, 9)}`, "Weekly sync", at(2026, 1, 5, 9), at(2026, 1, 5, 9, 30)],
      [`weekly-1#${Date.UTC(2026, 0, 19, 9)}`, "Weekly sync (moved)", at(2026, 1, 20, 14), at(2026, 1, 20, 14, 30)],
      [`weekly-1#${Date.UTC(2026, 0, 26, 9)}`, "Weekly sync", at(2026, 1, 26, 9), at(2026, 1, 26, 9, 30)],
      [`weekly-1#${Date.UTC(2026, 1, 2, 9)}`, "Weekly sync", at(2026, 2, 2, 9), at(2026, 2, 2, 9, 30)],
      [`weekly-1#${Date.UTC(2026, 1, 9, 9)}`, "Weekly sync", at(2026, 2, 9, 9), at(2026, 2, 9, 9, 30)],
    ],
    "six Mondays counted, the excluded one left out, the moved one on its Tuesday",
  );
  const offsite = of("allday-1")[0];
  assert.deepEqual([offsite.start, offsite.end, offsite.allDay, offsite.showAs], ["2026-01-08", "2026-01-10", true, "free"]);
  assert.equal(of("cancel-1").length, 0, "a cancelled one isn't kept");
  const win = of("win-1")[0];
  assert.deepEqual(
    [win.start, win.end, win.location, win.description, win.attendees, win.organizer],
    [at(2026, 7, 7, 7), at(2026, 7, 7, 8), "Room, 2", "A long line that is folded over two lines", ["Ada Example"], "boss@example.com"],
    "a Windows zone name read as Berlin, in summer time",
  );
  assert.deepEqual(
    of("monthly-1").map((a) => a.start.slice(0, 10)),
    ["2026-01-30", "2026-02-27", "2026-03-27", "2026-04-24", "2026-05-29", "2026-06-26", "2026-07-31"],
  );
  assert.equal(of("monthly-1")[0].end, at(2026, 1, 30, 16), "DURATION for the end");
  const daily = of("daily-1");
  assert.equal(daily.length, 212, "a daily one begun in 2020: only the days asked");
  assert.deepEqual([daily[0].start, daily.find((a) => a.start.startsWith("2026-07-01"))?.start], [at(2026, 1, 1, 7, 30), at(2026, 7, 1, 6, 30)]);
});

test("the links: webcal becomes https, only https, blank lines skipped, at most ten", { skip }, async () => {
  const { linkOf, feedsOf } = await lib();
  assert.equal(linkOf("webcal://cal.example.com/a.ics"), "https://cal.example.com/a.ics");
  assert.equal(linkOf("http://cal.example.com/a.ics"), null, "not over plain http — the link is a key");
  assert.equal(linkOf("not a link"), null);
  const feeds = feedsOf("\nwebcal://cal.example.com/a.ics\n\n  not a link \nhttps://cal.example.org/b.ics\n");
  assert.deepEqual(feeds.map((f) => [f.n, f.host, !!f.url]), [[1, "cal.example.com", true], [2, "", false], [3, "cal.example.org", true]], "numbered as the setting's lines are");
  assert.notEqual(feeds[0].id, feeds[2].id);
  assert.equal(feedsOf(Array.from({ length: 12 }, (_, i) => `https://cal${i}.example.com/x.ics`).join("\n")).length, 10);
});

// The sync, end to end: a calendar served, one refused, one line that is no link.
const GOOD = "https://93.184.215.14/team.ics";
const SECRET_PATH = "/private/s3cr3t-key.ics";
const BAD = `https://151.101.65.69${SECRET_PATH}`;
const served: Record<string, { status: number; body?: string }> = {};
const realFetch = globalThis.fetch;
const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const inDays = (n: number) => dayOf(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + n));
const tomorrow = inDays(1);
const near = ics([
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "X-WR-CALNAME:Team",
  "BEGIN:VEVENT",
  "UID:t1",
  "SUMMARY:Planning",
  `DTSTART:${tomorrow.replace(/-/g, "")}T100000`,
  `DTEND:${tomorrow.replace(/-/g, "")}T110000`,
  "END:VEVENT",
  "END:VCALENDAR",
]);

before(async () => {
  if (skip) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-ical-ext-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("ical-ext"), path.join(dir, "ical-ext"), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  await import("@/plugins/workspace/server");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("ical-ext", true);
  served[new URL(GOOD).host + new URL(GOOD).pathname] = { status: 200, body: near };
  globalThis.fetch = (async (input: string | URL) => {
    const u = new URL(String(input));
    const s = served[u.host + u.pathname];
    return s ? new Response(s.body ?? "", { status: s.status, headers: { "content-type": "text/calendar" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  // Installed and allowed what it asks (as “install and allow” does); run by hand here, not by its schedule.
  const life = await import("@/plugins/workspace/package-life");
  const pkg = await life.offeredPackage("ical-ext");
  assert.ok(pkg, "the plugin brings its package");
  await life.installTracked(pkg!, null, { allow: true });
  const flows = await import("@/plugins/workspace/flows/store");
  const f = flows.flowByName("ical.sync")!;
  assert.deepEqual([f.permissions?.sync, f.permissions?.store], [["ical-ext"], ["ical-ext.feeds"]], "its own source and its own store — nothing else");
  flows.saveFlow(f.pageId, { ...f, triggers: [] });
});
after(() => {
  globalThis.fetch = realFetch;
});

const sync = async () => {
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const r = await runFlow("ical.sync", {});
  assert.equal(r.status, "done", r.error ?? JSON.stringify(r.output));
  return r.output as { ok: boolean; message: string };
};
const mine = async () => (await import("@/lib/calendar/ir")).listCalendars().filter((c) => c.key.startsWith("ext:ical-ext:"));
const planning = async () => (await import("@/lib/calendar/ir")).eventsBetween(tomorrow, inDays(2)).filter((e) => e.calendar.key.startsWith("ext:ical-ext:")).map((e) => [e.title, e.start]);
const setting = (input: Record<string, unknown>, auto = false) => import("@/plugins/workspace/flows/view-actions").then((v) => v.doViewAction("plugin.save-setting", { plugin: "ical-ext", key: "ICAL_FEEDS", ...input }, { auto }));
const status = async () => {
  const { runLambda } = await import("@/plugins/workspace/lambdas/run");
  const { getLambda } = await import("@/plugins/workspace/lambdas/store");
  const r = await runLambda(getLambda("ical.status")!, {}, {});
  assert.ok(r.ok, JSON.stringify(r));
  return (r.ok ? r.result : null) as { count: number; full: boolean; feeds: { n: number; host: string; name: string; events: number; error: string; read: boolean }[] };
};

test("the sync: a calendar served comes into Zeff's calendar; one refused said by its host only, never the link", { skip }, async () => {
  for (const value of [GOOD.replace("https://", "webcal://"), BAD, "not a link"]) await setting({ value, add: true });
  const out = await sync();
  assert.equal(out.ok, true, "one read is enough");
  assert.match(out.message, /2 of 3 calendars couldn't be read/);
  assert.match(out.message, /151\.101\.65\.69/);
  assert.ok(!out.message.includes("s3cr3t"), "never the link");
  assert.deepEqual((await mine()).map((c) => [c.name, c.source]), [["Team", "ext"]]);
  assert.deepEqual(await planning(), [["Planning", `${tomorrow}T10:00`]]);

  const s = await status();
  assert.deepEqual([s.count, s.full], [3, false]);
  assert.deepEqual(s.feeds.map((f) => [f.n, f.name, f.events, f.read]), [[1, "Team", 1, true], [2, "151.101.65.69", 0, true], [3, "?", 0, true]]);
  assert.match(s.feeds[1].error, /refused \(404\)/);
  assert.match(s.feeds[2].error, /no calendar link/);
  assert.ok(!JSON.stringify(s).includes("s3cr3t") && !JSON.stringify(s).includes("team.ics"), "the page never gets a link");

  // The calendar down for a while: what Zeff has of it stays.
  served["93.184.215.14/team.ics"] = { status: 500 };
  assert.equal((await sync()).ok, false);
  assert.deepEqual(await planning(), [["Planning", `${tomorrow}T10:00`]], "a calendar not read keeps its appointments");
  served["93.184.215.14/team.ics"] = { status: 200, body: near };
});

test("the page's links: added once, removed by their line — the calendar removed goes with the next read; only by a click", { skip }, async () => {
  assert.equal(((await setting({ value: BAD, add: true })) as { lines: number }).lines, 3, "a link already there isn't added twice");
  assert.equal(((await setting({ drop: 1 })) as { lines: number }).lines, 2);
  const out = await sync();
  assert.equal(out.ok, false, "the two left can't be read");
  assert.deepEqual(await mine(), [], "the removed link's calendar went, though nothing else could be read");
  assert.deepEqual(await planning(), []);

  await setting({ value: ` ${GOOD} `, add: true });
  await sync();
  assert.deepEqual((await mine()).map((c) => c.name), ["Team"], "added again: back");
  assert.deepEqual((await status()).feeds.map((f) => f.n), [1, 2, 3]);

  await assert.rejects(setting({ drop: 9 }), /There is no line 9/);
  await assert.rejects(setting({ drop: "x" }), /Which line/);
  await assert.rejects(setting({ value: GOOD, add: true }, true), "not without a click");
  const { doViewAction } = await import("@/plugins/workspace/flows/view-actions");
  const state = (await doViewAction("plugin.settings-state", { plugin: "ical-ext" }, { auto: true })) as { set: Record<string, boolean>; lines: Record<string, number> };
  assert.deepEqual([state.set.ICAL_FEEDS, state.lines.ICAL_FEEDS], [true, 3], "how many — never which");
  assert.ok(!JSON.stringify(state).includes("93.184"));

  // All removed: the last calendar goes too.
  for (let n = 3; n >= 1; n--) await setting({ drop: n });
  assert.equal(((await doViewAction("plugin.settings-state", { plugin: "ical-ext" }, { auto: true })) as { set: Record<string, boolean> }).set.ICAL_FEEDS, false, "the last line removed: the setting is gone");
  assert.equal((await sync()).ok, false);
  assert.deepEqual(await mine(), []);
});

test("the page draws in each state — the wizard, the calendars, full — and only does what a view may", { skip }, async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoPlugin("ical-ext"), "ical.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const { renderView } = await import("@/plugins/workspace/view-template");
  const { viewMay } = await import("@/os/rights");
  const blocks = pkg.blocks.map((b) => ({ params: [], description: "", ...b.def }));
  const feeds = [
    { n: 1, id: "feed-1", host: "cal.example.com", name: "Team", events: 12, error: "", syncedAt: "2026-12-14T08:00:00Z", read: true },
    { n: 2, id: "feed-2", host: "cal.example.org", name: "cal.example.org", events: 0, error: "The link was refused (404)", syncedAt: "", read: true },
  ];
  const states: [string, Record<string, unknown>][] = [
    ["the wizard", { s: { count: 0, full: false, max: 10, feeds: [] } }],
    ["the calendars", { s: { count: 2, full: false, max: 10, feeds } }],
    ["full", { s: { count: 10, full: true, max: 10, feeds } }],
  ];
  for (const b of pkg.blocks) {
    for (const [what, data] of states) {
      const r = renderView(b.def.template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks: blocks as never });
      assert.deepEqual(r.errors, [], `${b.def.name}: ${what}`);
      const drawn = JSON.stringify(r.nodes ?? r);
      if (what === "the wizard") assert.match(drawn, /Paste it here/);
      else assert.doesNotMatch(drawn, /Paste it here/, `${what}: no wizard`);
      if (what === "the calendars") assert.match(drawn, /Add another calendar/);
      if (what === "full") assert.ok(/the most Zeff reads here/.test(drawn) && !/Add another calendar/.test(drawn), "full: no room for another");
    }
    for (const m of b.def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), `${b.def.name}: a view can't read ${m[1]}`);
    for (const m of b.def.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), `${b.def.name}: a button can't do ${m[1]}`);
  }
});

test("a sync may keep a connector plugin's own source (its id, …-ext) besides Zeff's — no other made-up name", async () => {
  const { cleanPermission } = await import("@/plugins/workspace/flows/permissions");
  assert.deepEqual(cleanPermission("sync", ["ical-ext", "gcalendar", "made-up", "Ical-Ext", "-ext"]), ["ical-ext", "gcalendar"]);
});
