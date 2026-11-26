import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// A database of its own (nothing of the real data is touched).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-reminders-"));
process.env.DATABASE_PATH = path.join(dir, "zeff.db");

test("parseWhen: full times, a bare time (today), a bare date, and what isn't a time", async () => {
  const { parseWhen } = await import("@/lib/reminders");
  const now = new Date(2026, 10, 26, 10, 0);
  assert.equal(parseWhen("2026-11-27T15:00", now), "2026-11-27T15:00");
  assert.equal(parseWhen("2026-11-27 9:05", now), "2026-11-27T09:05");
  assert.equal(parseWhen("14:30", now), "2026-11-26T14:30");
  assert.equal(parseWhen("14.30", now), "2026-11-26T14:30");
  assert.equal(parseWhen("2026-11-28", now), "2026-11-28T09:00");
  for (const bad of ["", "soon", "25:00", "14:75", "2026-13-40T10:00"]) assert.throws(() => parseWhen(bad, now), bad);
});

test("a reminder is in the Reminders calendar, falls due once, is announced once, and snoozing moves it", async () => {
  const { createReminder, dueReminders, announceDueReminders, doneReminder, snoozeReminder, listReminders, deleteReminder } = await import("@/lib/reminders");
  const { getDb, schema } = await import("@/db");
  const past = new Date(Date.now() - 5 * 60000);
  const p = (n: number) => String(n).padStart(2, "0");
  const at = `${past.getFullYear()}-${p(past.getMonth() + 1)}-${p(past.getDate())}T${p(past.getHours())}:${p(past.getMinutes())}`;
  const r = createReminder({ at, text: "Check on test", by: "test" });
  const cal = getDb().select().from(schema.calendars).all().find((c) => c.key === "zeff:reminders");
  assert.ok(cal, "the Reminders calendar exists");
  assert.equal(cal.todos, false);
  assert.equal(getDb().select().from(schema.calendarEvents).all().filter((e) => e.calendarId === cal.id).length, 1);
  assert.deepEqual(dueReminders().map((x) => x.id), [r.id]);
  assert.equal(announceDueReminders(), 1);
  assert.equal(announceDueReminders(), 0, "announced once");
  snoozeReminder(r.id, 30);
  assert.equal(dueReminders().length, 0, "snoozed: not due");
  assert.equal(announceDueReminders(), 0);
  doneReminder(r.id);
  assert.equal(listReminders().length, 0, "done: not open any more");
  deleteReminder(r.id);
  assert.equal(getDb().select().from(schema.calendarEvents).all().filter((e) => e.calendarId === cal.id).length, 0, "its appointment goes with it");
});
