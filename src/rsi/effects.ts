import { getPref, setPref } from "@/lib/prefs";

/**
 * Whether what the RSI layer did helped (docs/rsi.md, "Effects"): each intent carried out — an offer taken, a repair Zeff started by
 * itself — is noted with its rule, its subject and the situation it was for. Later the situation is looked at again: gone → it helped;
 * still there → it didn't; too early (less than three days) → not known yet. Per rule that gives tries, helped and a weight (helped + 1
 * over decided + 2: a rule with no record starts at ½). A rule that keeps not helping is said to be weak (rsi.effects, rsi.check) and
 * its offers come last. "Gone" means the situation isn't seen any more — not proof that the intent made it go. Server only (`effectsOf`
 * is pure).
 */

export const EFFECTS_PREF = "rsi.effects";
const MAX = 500;
const DAY = 864e5;
/** How long after an intent its situation is looked at again. */
export const SETTLE_DAYS = 3;

export type Intervention = { at: string; rule: string; intent: string; subject: string; situation: string };
export type Effect = { rule: string; tries: number; helped: number; persisting: number; unknown: number; weight: number; weak: boolean };

export function interventions(): Intervention[] {
  return getPref<Intervention[]>(EFFECTS_PREF, []);
}

/** An intent carried out, noted (the same rule, intent and subject on the same day: once). */
export function noteIntervention(x: Omit<Intervention, "at">, at = new Date().toISOString()): void {
  const list = interventions();
  if (list.some((y) => y.rule === x.rule && y.intent === x.intent && y.subject === x.subject && y.at.slice(0, 10) === at.slice(0, 10))) return;
  setPref(EFFECTS_PREF, [{ ...x, at }, ...list].slice(0, MAX));
}

/** Weak: decided at least four times, and it helped in fewer than a quarter (by its weight). */
export const isWeak = (e: Pick<Effect, "helped" | "persisting" | "weight">): boolean => e.helped + e.persisting >= 4 && e.weight < 0.25;

/** Per rule: what came of its intents, given the situations going on now (`now`: their subject and kind). */
export function effectsOf(list: Intervention[], now: { subject: string; kind: string }[], at = Date.now()): Effect[] {
  const holding = new Set(now.map((s) => `${s.kind} ${s.subject}`));
  const by = new Map<string, Effect>();
  for (const x of list) {
    const e = by.get(x.rule) ?? { rule: x.rule, tries: 0, helped: 0, persisting: 0, unknown: 0, weight: 0.5, weak: false };
    e.tries++;
    if (at - Date.parse(x.at) < SETTLE_DAYS * DAY) e.unknown++;
    else if (holding.has(`${x.situation} ${x.subject}`)) e.persisting++;
    else e.helped++;
    by.set(x.rule, e);
  }
  return [...by.values()].map((e) => {
    const weight = (e.helped + 1) / (e.helped + e.persisting + 2);
    return { ...e, weight, weak: isWeak({ ...e, weight }) };
  });
}

/** The effects of the rules now (the situations read anew). */
export async function ruleEffects(): Promise<Effect[]> {
  const { situations } = await import("./situations");
  const { situations: now } = await situations();
  return effectsOf(interventions(), now);
}
