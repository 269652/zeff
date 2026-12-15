import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * events.save: the calendars' counterpart of messages.save. A connector's flow hands over what it read of a range of days; Zeff keeps it
 * in its calendars (made once each, read only here), replacing what it had of those days — moved and deleted appointments go, the
 * other days stay. Only with the flow's sync permission for that source. Made-up calendars and appointments only.
 */
type Ctx = Parameters<NonNullable<ReturnType<typeof import("@/plugins/workspace/flows/actions").flowAction>>["run"]>[1];
const ctx = (sync: string[], dryRun = false) => ({ perms: { sync }, dryRun }) as unknown as Ctx;

const cals = [
  { id: "work", name: "Work", color: "#3366ff" },
  { id: "hidden", name: "Hidden", shown: false },
  { id: "bdays", name: "Birthdays", busy: false },
];
const read1 = [
  { calendar: "work", id: "e1", title: "Standup", start: "2026-12-14T09:00", end: "2026-12-14T09:15", attendees: ["a@example.com"], url: "https://cal.example.com/e1" },
  { calendar: "work", id: "e2", title: "Review", start: "2026-12-15T14:00", end: "2026-12-15T15:00" },
  { calendar: "work", id: "e3", title: "Offsite", start: "2026-12-16", end: "2026-12-18" },
  { calendar: "work", id: "e4", title: "Zoned", start: "2026-12-17T08:00:00Z", end: "2026-12-17T09:00:00Z" },
  { calendar: "hidden", id: "h1", title: "Not shown", start: "2026-12-14T10:00", end: "2026-12-14T11:00" },
  { calendar: "bdays", id: "b1", title: "Birthday", start: "2026-12-15", end: "2026-12-16", allDay: true },
  { calendar: "nowhere", id: "x1", title: "No such calendar", start: "2026-12-14T10:00", end: "2026-12-14T11:00" },
  { calendar: "work", id: "x2", title: "Ends before it starts", start: "2026-12-14T10:00", end: "2026-12-14T09:00" },
  { calendar: "work", id: "x3", title: "No time", start: "soon" },
];

test("refused without the flow's sync permission for that source, or without the days read", async () => {
  const a = (await import("@/plugins/workspace/flows/actions")).flowAction("events.save")!;
  assert.ok(a, "the action is there");
  assert.equal((await import("@/plugins/workspace/flows/declare")).classify(a), "command", "a write with the kernel's rules, not one service's glue");
  await assert.rejects(a.run({ source: "demo-cal", calendars: cals, events: read1, from: "2026-12-14", to: "2026-12-21" }, ctx(["other"])), /may not keep appointments of demo-cal/);
  await assert.rejects(a.run({ source: "demo-cal", calendars: cals, events: read1, from: "2026-12-21", to: "2026-12-14" }, ctx(["demo-cal"])), /from before to/);
  await assert.rejects(a.run({ source: "demo-cal", calendars: cals, events: read1 }, ctx(["demo-cal"])), /from and to/);
  const dry = (await a.run({ source: "demo-cal", calendars: cals, events: read1, from: "2026-12-14", to: "2026-12-21" }, ctx(["demo-cal"], true))) as { events: number; skipped: number };
  assert.deepEqual([dry.events, dry.skipped], [5, 3]);
  assert.equal((await import("@/lib/calendar/ir")).listCalendars().filter((c) => c.source === "ext").length, 0, "a dry run keeps nothing");
});

test("kept: each calendar once, the days read replaced, the other days left as they were", async () => {
  const a = (await import("@/plugins/workspace/flows/actions")).flowAction("events.save")!;
  const ir = await import("@/lib/calendar/ir");
  const first = (await a.run({ source: "demo-cal", calendars: cals, events: read1, from: "2026-12-14", to: "2026-12-21" }, ctx(["demo-cal"]))) as { calendars: number; events: number; skipped: number; what: string };
  assert.deepEqual([first.calendars, first.events, first.skipped], [3, 5, 3]);
  assert.match(first.what, /5 events in 3 calendars/);
  const mine = () => ir.listCalendars().filter((c) => c.source === "ext");
  assert.deepEqual(mine().map((c) => [c.key, c.name, c.visible, c.busy]), [
    ["ext:demo-cal:work", "Work", true, true],
    ["ext:demo-cal:hidden", "Hidden", false, true],
    ["ext:demo-cal:bdays", "Birthdays", true, false],
  ]);
  assert.equal(mine()[0].color, "#3366ff");
  assert.equal(ir.listCalendars().at(-1)?.source, "ext", "the connectors' calendars come last");
  const week = () => ir.eventsBetween("2026-12-14", "2026-12-21").filter((e) => e.calendar.source === "ext");
  const zoned = new Date("2026-12-17T08:00:00Z");
  const local = `2026-12-17T${String(zoned.getHours()).padStart(2, "0")}:${String(zoned.getMinutes()).padStart(2, "0")}`;
  assert.deepEqual(
    week().map((e) => [e.key, e.title, e.start, e.allDay]),
    [["e1", "Standup", "2026-12-14T09:00", false], ["b1", "Birthday", "2026-12-15", true], ["e2", "Review", "2026-12-15T14:00", false], ["e3", "Offsite", "2026-12-16", true], ["e4", "Zoned", local, false]].sort((x, y) => String(x[2]).localeCompare(String(y[2]))),
  );
  const standup = week().find((e) => e.key === "e1")!;
  assert.deepEqual([standup.attendees, standup.url], [["a@example.com"], "https://cal.example.com/e1"]);

  // The next week read on its own: this week stays.
  await a.run({ source: "demo-cal", calendars: cals, events: [{ calendar: "work", id: "n1", title: "Next week", start: "2026-12-22T10:00", end: "2026-12-22T11:00" }], from: "2026-12-21", to: "2026-12-28" }, ctx(["demo-cal"]));
  // This week again: the review moved, the standup gone, a calendar renamed — no calendar made twice.
  const read2 = [
    { calendar: "work", id: "e2", title: "Review", start: "2026-12-16T10:00", end: "2026-12-16T11:00" },
    { calendar: "work", id: "e3", title: "Offsite", start: "2026-12-16", end: "2026-12-18" },
  ];
  await a.run({ source: "demo-cal", calendars: [{ id: "work", name: "Work (team)" }, ...cals.slice(1)], events: read2, from: "2026-12-14", to: "2026-12-21" }, ctx(["demo-cal"]));
  assert.equal(mine().length, 3, "each calendar once");
  assert.equal(mine()[0].name, "Work (team)");
  assert.deepEqual(week().filter((e) => e.calendar.key === "ext:demo-cal:work").map((e) => [e.key, e.start]), [["e3", "2026-12-16"], ["e2", "2026-12-16T10:00"]]);
  assert.deepEqual(ir.eventsBetween("2026-12-21", "2026-12-28").filter((e) => e.calendar.source === "ext").map((e) => e.key), ["n1"], "the other week stays");
  // Read only here, like Google's.
  assert.throws(() => ir.addEvent(mine()[0].id, { title: "Mine", start: "2026-12-18T10:00", end: "2026-12-18T11:00" }), /Zeff's own calendars/);
});

test("Google Calendar's port keeps the calendars Zeff made of Google before", async () => {
  const a = (await import("@/plugins/workspace/flows/actions")).flowAction("events.save")!;
  const ir = await import("@/lib/calendar/ir");
  const before = ir.ensureCalendar("google:team@example.com", { source: "google", name: "Team" });
  await a.run({ source: "gcalendar", calendars: [{ id: "team@example.com", name: "Team" }], events: [{ calendar: "team@example.com", id: "g1", title: "Planning", start: "2026-12-14T13:00", end: "2026-12-14T14:00" }], from: "2026-12-14", to: "2026-12-21" }, ctx(["gcalendar"]));
  assert.deepEqual(ir.listCalendars().filter((c) => c.key.includes("team@example.com")).map((c) => [c.id, c.source]), [[before.id, "google"]]);
  assert.deepEqual(ir.eventsBetween("2026-12-14", "2026-12-15").filter((e) => e.calendar.id === before.id).map((e) => e.title), ["Planning"]);
});

test("the calendar app groups a connector's calendars as other calendars", async () => {
  const { calendarAppData } = await import("@/plugins/calendar/app-data");
  const ir = await import("@/lib/calendar/ir");
  const d = { view: "week", day: "2026-12-14", calendars: ir.listCalendars(), events: [], proposed: [], now: "2026-12-14T08:00", canSync: false } as never;
  const out = calendarAppData(d, { state: {}, t: (s: string) => s, today: "2026-12-14" } as never) as { groups?: { source: string; label: string; calendars: unknown[] }[] };
  const groups = out.groups ?? [];
  assert.ok(groups.length, JSON.stringify(Object.keys(out)));
  assert.deepEqual(groups.find((g) => g.source === "ext")?.label, "Other calendars");
  assert.equal(groups.find((g) => g.source === "ext")?.calendars.length, 3);
});

test("known: the calendars the source no longer has go — one not read this time stays, another source's too", async () => {
  const a = (await import("@/plugins/workspace/flows/actions")).flowAction("events.save")!;
  const ir = await import("@/lib/calendar/ir");
  const two = [{ id: "f1", name: "Feed one" }, { id: "f2", name: "Feed two" }, { id: "f3", name: "Feed three" }];
  const evs = two.map((c, n) => ({ calendar: c.id, id: `${c.id}-a`, title: c.name, start: `2026-12-1${4 + n}T10:00`, end: `2026-12-1${4 + n}T11:00` }));
  await a.run({ source: "demo-two", calendars: two, events: evs, from: "2026-12-14", to: "2026-12-21" }, ctx(["demo-two"]));
  const keys = () => ir.listCalendars().filter((c) => c.key.startsWith("ext:demo-two:")).map((c) => c.key);
  assert.deepEqual(keys(), ["ext:demo-two:f1", "ext:demo-two:f2", "ext:demo-two:f3"]);

  // Without known nothing goes (an older flow, a connector that can't tell).
  await a.run({ source: "demo-two", calendars: [two[0]], events: [evs[0]], from: "2026-12-14", to: "2026-12-21" }, ctx(["demo-two"]));
  assert.equal(keys().length, 3);
  // f3 unsubscribed; f2 still there but not read this time: f3 goes with its appointments, f2 keeps them.
  const dry = (await a.run({ source: "demo-two", calendars: [two[0]], events: [evs[0]], from: "2026-12-14", to: "2026-12-21", known: ["f1", "f2"] }, ctx(["demo-two"], true))) as { dropped: number };
  assert.equal(dry.dropped, 0, "a dry run deletes nothing");
  assert.equal(keys().length, 3);
  const r = (await a.run({ source: "demo-two", calendars: [two[0]], events: [evs[0]], from: "2026-12-14", to: "2026-12-21", known: ["f1", "f2"] }, ctx(["demo-two"]))) as { dropped: number };
  assert.equal(r.dropped, 1);
  assert.deepEqual(keys(), ["ext:demo-two:f1", "ext:demo-two:f2"]);
  const left = ir.eventsBetween("2026-12-14", "2026-12-21").filter((e) => e.calendar.key.startsWith("ext:demo-two:")).map((e) => e.key);
  assert.deepEqual(left, ["f1-a", "f2-a"], "f2's appointments stay; f3's went with it");
  assert.equal(ir.listCalendars().filter((c) => c.key.startsWith("ext:demo-cal:")).length, 3, "another source's calendars stay");

  // The last one removed: nothing handed over, nothing known — the source's calendars all go.
  await a.run({ source: "demo-two", calendars: [], events: [], from: "2026-12-14", to: "2026-12-21", known: [] }, ctx(["demo-two"]));
  assert.deepEqual(keys(), []);
});

test("a connector's calendar can be deleted by hand; Google's and Outlook's can't", async () => {
  const ir = await import("@/lib/calendar/ir");
  const ext = ir.ensureCalendar("ext:demo-three:x", { source: "ext", name: "X" });
  ir.deleteCalendar(ext.id);
  assert.equal(ir.listCalendars().some((c) => c.id === ext.id), false);
  const g = ir.listCalendars().find((c) => c.source === "google")!;
  assert.throws(() => ir.deleteCalendar(g.id), /can't be deleted here/);
});
