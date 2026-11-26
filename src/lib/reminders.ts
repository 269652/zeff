/**
 * Reminders: something to be told at a time, optionally about a todo. Each one is also an appointment in
 * its own "Reminders" calendar (so it shows in the calendar), and, when it falls due, an attention item
 * (lib/attention.ts) — which the page turns into a browser notification and the launcher into a desktop one.
 * Times are local, "YYYY-MM-DDTHH:MM". Server only.
 */
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { addEvent, deleteEvent, ensureCalendar, updateEvent } from "@/lib/calendar/ir";
import { localDay, localStamp } from "@/lib/dates";
import { ValidationError } from "@/lib/errors";
import { emitChange } from "@/lib/events";
import { t } from "@/lib/i18n/server";
import { getTodo } from "@/lib/todos/store";

const { reminders } = schema;

export const REMINDERS_CALENDAR = "zeff:reminders";

export type ReminderView = { id: number; ref: string; todoId: number | null; text: string; at: string; by: string; announced: boolean; done: boolean };

export const reminderRef = (id: number) => `R-${id}`;

const view = (r: typeof reminders.$inferSelect): ReminderView => ({ id: r.id, ref: reminderRef(r.id), todoId: r.todoId, text: r.text, at: r.at, by: r.by, announced: !!r.announcedAt, done: !!r.doneAt });

const two = (n: number) => String(n).padStart(2, "0");

/**
 * A time as people and agents write it → "YYYY-MM-DDTHH:MM" (local): that, with a space, a date and a time,
 * or a bare "14:30" (today — tomorrow when it has passed already is NOT assumed: a past time is an error).
 */
export function parseWhen(input: string, now = new Date()): string {
  const v = String(input ?? "").trim().replace(" ", "T");
  let at: string | null = null;
  const full = /^(\d{4}-\d{2}-\d{2})T(\d{1,2}):(\d{2})$/.exec(v);
  const bare = /^(\d{1,2})[:.](\d{2})$/.exec(v);
  if (full) at = `${full[1]}T${two(Number(full[2]))}:${full[3]}`;
  else if (bare) at = `${localDay(now)}T${two(Number(bare[1]))}:${bare[2]}`;
  else if (/^\d{4}-\d{2}-\d{2}$/.test(v)) at = `${v}T09:00`;
  const m = at && /T(\d{2}):(\d{2})$/.exec(at);
  if (!at || !m || Number(m[1]) > 23 || Number(m[2]) > 59 || Number.isNaN(Date.parse(at))) throw new ValidationError(t("A time as YYYY-MM-DDTHH:MM (or HH:MM for today)."));
  return at;
}

/** The Reminders calendar: Zeff's own, off the busy times and not turned into todos. */
function calendarId(): number {
  return ensureCalendar(REMINDERS_CALENDAR, { source: "zeff", name: t("Reminders"), busy: false, todos: false, book: false }).id;
}

/** The appointment (15 minutes from its time) a reminder is in the calendar. */
function eventTimes(at: string): { start: string; end: string } {
  const d = new Date(`${at}:00`);
  d.setMinutes(d.getMinutes() + 15);
  return { start: at, end: localStamp(d) };
}

export function createReminder(v: { at: string; text?: string; todoId?: number | null; by?: string }): ReminderView {
  const at = parseWhen(v.at);
  const todoId = v.todoId ?? null;
  const todo = todoId != null ? getTodo(todoId) : undefined;
  if (todoId != null && !todo) throw new ValidationError(t("T-{id} doesn't exist.", { id: todoId }));
  const text = (v.text ?? "").trim() || (todo ? todo.text : "");
  if (!text) throw new ValidationError(t("A reminder needs a text (or a todo)."));
  const title = `🔔 ${text.slice(0, 120)}`;
  const ev = addEvent(calendarId(), { title, ...eventTimes(at), description: todo ? `T-${todo.id}` : "", showAs: "free", todoId });
  const row = getDb().insert(reminders).values({ todoId, text: text.slice(0, 500), at, eventId: ev.id, by: v.by ?? "", createdAt: new Date().toISOString() }).returning().get();
  emitChange("attention");
  return view(row);
}

/** Moved to another time (and told again then), or its text changed. */
export function updateReminder(id: number, patch: { at?: string; text?: string }): ReminderView {
  const cur = getDb().select().from(reminders).where(eq(reminders.id, id)).get();
  if (!cur) throw new ValidationError(t("{ref} doesn't exist.", { ref: reminderRef(id) }));
  const at = patch.at ? parseWhen(patch.at) : cur.at;
  const text = patch.text?.trim() || cur.text;
  const moved = at !== cur.at;
  const row = getDb()
    .update(reminders)
    .set({ at, text, ...(moved ? { announcedAt: null, doneAt: null } : {}) })
    .where(eq(reminders.id, id))
    .returning()
    .get();
  if (cur.eventId) {
    try {
      updateEvent(cur.eventId, { title: `🔔 ${text.slice(0, 120)}`, ...eventTimes(at) });
    } catch {
      // its appointment was deleted in the calendar: the reminder goes on
    }
  }
  emitChange("attention");
  return view(row);
}

/** Seen: it stops being asked for (its appointment stays in the calendar). */
export function doneReminder(id: number): void {
  getDb().update(reminders).set({ doneAt: new Date().toISOString() }).where(eq(reminders.id, id)).run();
  emitChange("attention");
}

/** Told again in `minutes` minutes. */
export function snoozeReminder(id: number, minutes: number): ReminderView {
  const d = new Date();
  d.setMinutes(d.getMinutes() + Math.max(1, Math.min(1440, Math.round(minutes))));
  return updateReminder(id, { at: localStamp(d) });
}

export function deleteReminder(id: number): void {
  const cur = getDb().select().from(reminders).where(eq(reminders.id, id)).get();
  if (!cur) return;
  getDb().delete(reminders).where(eq(reminders.id, id)).run();
  if (cur.eventId) {
    try {
      deleteEvent(cur.eventId);
    } catch {
      // already gone from the calendar
    }
  }
  emitChange("attention");
}

/** The reminders still to come or not yet seen: of one todo, or all (soonest first). */
export function listReminders(opts: { todoId?: number; pending?: boolean } = {}): ReminderView[] {
  const where = [opts.todoId != null ? eq(reminders.todoId, opts.todoId) : undefined, opts.pending === false ? undefined : isNull(reminders.doneAt)].filter((x) => !!x);
  return getDb().select().from(reminders).where(where.length ? and(...where) : undefined).orderBy(asc(reminders.at)).all().map(view);
}

/** The open reminders of these todos: the soonest of each (what a todo row's bell shows). */
export function nextRemindersOf(todoIds: number[]): Map<number, ReminderView> {
  const out = new Map<number, ReminderView>();
  if (!todoIds.length) return out;
  const wanted = new Set(todoIds);
  for (const r of listReminders()) if (r.todoId != null && wanted.has(r.todoId) && !out.has(r.todoId)) out.set(r.todoId, r);
  return out;
}

/** Due now (their time has come) and not seen yet. */
export function dueReminders(now = new Date()): ReminderView[] {
  return getDb().select().from(reminders).where(and(isNull(reminders.doneAt), lte(reminders.at, localStamp(now)))).orderBy(asc(reminders.at)).all().map(view);
}

/** The minute tick: reminders that just fell due tell the open pages (attention) once. */
export function announceDueReminders(): number {
  const fresh = getDb().select().from(reminders).where(and(isNull(reminders.doneAt), isNull(reminders.announcedAt), lte(reminders.at, localStamp()))).all();
  if (!fresh.length) return 0;
  const now = new Date().toISOString();
  for (const r of fresh) getDb().update(reminders).set({ announcedAt: now }).where(eq(reminders.id, r.id)).run();
  emitChange("attention");
  return fresh.length;
}
