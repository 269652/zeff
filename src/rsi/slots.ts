import { getPref, setPref } from "@/lib/prefs";
import type { Situation } from "./language";

/**
 * Adaptive slots (docs/adaptive-slots.md): a named place on a page whose candidates arrange themselves. What a slot shows, what
 * you open in it and what you close is noted as uses of kind "slot" (`<slot>/<candidate>`, via shown | used | closed — names only);
 * from them come the situations `ignored`, `favoured` and `closed`, and the rules say what follows (promote, demote). What a slot
 * learned is not stored: it is worked out from the rules each time it is read — so it never runs away, and a reset is one line.
 * Your own say (📌 pinned, hidden) is kept per account and always wins. Server only.
 */

export const SLOTS_PREF = "rsi.slots";

export type SlotOwn = { pinned: string[]; hidden: string[]; /** What it learned counts only from then (a reset). */ since?: string };

/** What a plugin offers for a slot (contributes.slotItems). */
export type SlotItem = { slot: string; id: string; block: string; show?: { do: string; with?: Record<string, unknown>; is: string }; when?: string; weight?: number; why?: string; about?: string; at?: string; days?: string; plugin: string };

/** Zeff's own adaptive slots — the places its pages have, filled by plugins (contributes.slotItems; todayCards and ticketPanels as before). */
export const HOST_SLOTS = { today: "today.cards", ticket: "ticket.panels" } as const;

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
function fitsTime(it: { at?: string; days?: string }, now: Date): boolean {
  const d = (it.days ?? "").trim().toLowerCase();
  if (d) {
    const idx = (w: string) => DAYS.findIndex((x) => x.startsWith(w.trim().slice(0, 2)));
    const today = now.getDay();
    const on = d.split(",").some((part) => {
      const [a, b] = part.split("-").map(idx);
      if (a < 0) return false;
      if (b === undefined || b < 0) return a === today;
      return a <= b ? today >= a && today <= b : today >= a || today <= b;
    });
    if (!on) return false;
  }
  const m = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(it.at ?? "");
  if (!m) return true;
  const t = now.getHours() * 60 + now.getMinutes();
  const from = Number(m[1]) * 60 + Number(m[2]);
  const to = Number(m[3]) * 60 + Number(m[4]);
  return from <= to ? t >= from && t < to : t >= from || t < to;
}

/** A candidate of one of Zeff's own slots, ready to draw: its block, how much it weighs, why it is there, whose it is. */
export type HostCandidate = { id: string; block: string; weight: number; why: string; plugin: string };

/**
 * The candidates of one of Zeff's own slots now: what plugins offer for it (slotItems; for today.cards also their todayCards, for
 * ticket.panels their ticketPanels — the same, as before) — those whose check (show) holds, in their hours and days. One whose check
 * fails is left out: the page is never broken by a candidate.
 */
export async function hostCandidates(slot: string, now = new Date()): Promise<HostCandidate[]> {
  const { enabledPlugins } = await import("@/lib/ext/registry");
  const items: SlotItem[] = enabledPlugins().flatMap((p) => [
    ...(p.manifest.contributes.slotItems ?? []).filter((x) => x.slot === slot).map((x) => ({ ...x, plugin: p.id })),
    ...(slot === HOST_SLOTS.today ? p.manifest.contributes.todayCards.map((c) => ({ slot, id: c.id, block: c.block, ...(c.show ? { show: c.show } : {}), plugin: p.id })) : []),
    ...(slot === HOST_SLOTS.ticket ? (p.manifest.contributes.ticketPanels ?? []).map((c) => ({ slot, id: c.id, block: c.block, plugin: p.id })) : []),
  ]);
  if (!items.length) return [];
  const { checkHolds } = await import("@/plugins/workspace/flows/view-actions");
  const seen = new Set<string>();
  const out = await Promise.all(
    items.map(async (it) => {
      const id = `${it.plugin}.${it.id}`;
      if (seen.has(id) || !fitsTime(it, now)) return null;
      seen.add(id);
      if (it.show && !(await checkHolds(it.show as never, `${slot} ${it.id}`, it.plugin).catch(() => false))) return null;
      return { id, block: it.block, weight: it.weight ?? 1, why: it.why ?? "", plugin: it.plugin };
    }),
  );
  return out.filter((x): x is HostCandidate => !!x);
}

const clean = (s: unknown, n = 80) =>
  String(s ?? "")
    .replace(/[^\w.:/-]+/g, "-")
    .slice(0, n);

const cleanId = (s: unknown) => clean(s, 60).replace(/\//g, "-");

const all = (): Record<string, SlotOwn> => {
  const v = getPref<Record<string, SlotOwn>>(SLOTS_PREF, {});
  return v && typeof v === "object" ? v : {};
};

export function slotOwn(slot: string): SlotOwn {
  const x = all()[clean(slot)];
  return { pinned: Array.isArray(x?.pinned) ? x.pinned : [], hidden: Array.isArray(x?.hidden) ? x.hidden : [], ...(x?.since ? { since: x.since } : {}) };
}

function setOwn(slot: string, fn: (o: SlotOwn) => SlotOwn): SlotOwn {
  const map = all();
  const next = fn(slotOwn(slot));
  map[clean(slot)] = next;
  setPref(SLOTS_PREF, map);
  return next;
}

const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));

/** 📌: shown first, always (on: false takes it off). */
export const pinSlotItem = (slot: string, id: string, on = true) => setOwn(slot, (o) => ({ ...o, pinned: toggle(o.pinned, cleanId(id), on), hidden: o.hidden.filter((x) => x !== cleanId(id)) }));

/** Hidden here: never shown in this slot (on: false shows it again). */
export const hideSlotItem = (slot: string, id: string, on = true) => setOwn(slot, (o) => ({ ...o, hidden: toggle(o.hidden, cleanId(id), on), pinned: o.pinned.filter((x) => x !== cleanId(id)) }));

/** Forget: no pins, nothing hidden, and what it learned counts from now. */
export const resetSlot = (slot: string) => setOwn(slot, () => ({ pinned: [], hidden: [], since: new Date().toISOString() }));

export type SlotUse = { at: string; name: string; via: string };

/** The situations of the slots' candidates, from their uses (each counted from its slot's reset). Pure. */
export function slotSituations(uses: SlotUse[], own: (slot: string) => SlotOwn = slotOwn): Situation[] {
  const by = new Map<string, { shown: number; used: number; closed: number; days: Set<string> }>();
  for (const u of uses) {
    const i = u.name.lastIndexOf("/");
    if (i <= 0) continue;
    const since = own(u.name.slice(0, i)).since;
    if (since && u.at < since) continue;
    const c = by.get(u.name) ?? { shown: 0, used: 0, closed: 0, days: new Set<string>() };
    if (u.via === "shown") c.shown++;
    else if (u.via === "used") c.used++;
    else if (u.via === "closed") c.closed++;
    c.days.add(u.at.slice(0, 10));
    by.set(u.name, c);
  }
  const out: Situation[] = [];
  for (const [name, c] of by) {
    const subject = `slot:${name}`;
    const base = { days: c.days.size, data: { shown: c.shown, used: c.used, closed: c.closed } };
    if (c.shown >= 5 && c.used === 0) out.push({ kind: "ignored", subject, title: `${name}: shown ${c.shown} times, never used`, n: c.shown, of: c.shown, ...base });
    if (c.shown >= 3 && c.used / c.shown >= 0.6) out.push({ kind: "favoured", subject, title: `${name}: used ${c.used} of ${c.shown} times`, n: c.used, of: c.shown, ...base });
    if (c.closed >= 2) out.push({ kind: "closed", subject, title: `${name}: closed ${c.closed} times`, n: c.closed, ...base });
  }
  return out;
}

/** What learning makes of a candidate's place: ×2 promoted, ×½ demoted (each once), between ¼ and 4. */
export function learnedFactors(offers: { subject: string; intent: string }[], slot: string): Record<string, number> {
  const out: Record<string, number> = {};
  const head = `slot:${slot}/`;
  for (const o of offers) {
    if (!o.subject.startsWith(head)) continue;
    const id = o.subject.slice(head.length);
    const f = out[id] ?? 1;
    if (o.intent === "promote") out[id] = Math.min(4, f * 2);
    if (o.intent === "demote") out[id] = Math.max(0.25, f / 2);
  }
  return out;
}

/** What a slot shows from here: its own say, what it learned, and why — rsi.slot. */
export async function slotView(slot: string): Promise<{ slot: string; pinned: string[]; hidden: string[]; learned: Record<string, number>; why: Record<string, string[]> }> {
  const { offers } = await import("./engine");
  const list = (await offers(`slot:${clean(slot)}/*`)).filter((o) => o.intent.name === "promote" || o.intent.name === "demote");
  const learned = learnedFactors(
    list.map((o) => ({ subject: o.situation.subject, intent: o.intent.name })),
    clean(slot),
  );
  const why: Record<string, string[]> = {};
  for (const o of list) {
    const id = o.situation.subject.slice(`slot:${clean(slot)}/`.length);
    (why[id] ??= []).push(`${o.intent.name === "promote" ? "↑" : "↓"} ${o.situation.title} (${o.rule})`);
  }
  const own = slotOwn(slot);
  return { slot: clean(slot), pinned: own.pinned, hidden: own.hidden, learned, why };
}

/** What the plugins offer for slots (contributes.slotItems), for the views to draw. */
export async function slotItems(): Promise<SlotItem[]> {
  try {
    const { enabledPlugins } = await import("@/lib/ext/registry");
    return enabledPlugins().flatMap((p) => (p.manifest.contributes.slotItems ?? []).map((x) => ({ ...x, plugin: p.id })));
  } catch {
    return [];
  }
}

/** A slot's note from the page: shown, used or closed (names only). */
export async function noteSlot(slot: string, id: string, via: "shown" | "used" | "closed"): Promise<void> {
  const { recordUse } = await import("@/lib/usage");
  recordUse({ kind: "slot", name: `${clean(slot)}/${cleanId(id)}`, via });
}
