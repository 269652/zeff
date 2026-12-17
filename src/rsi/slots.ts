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
export type SlotItem = { slot: string; id: string; block: string; when?: string; weight?: number; why?: string; about?: string; at?: string; days?: string; plugin: string };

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
