/**
 * The trail: what you did in order (usage_events — names and numbers, never what a page said: docs/usage.md), cut into sittings, and
 * what it shows that counts alone don't — situations of the RSI layer:
 *  - routines:  the same 3 to 5 steps one after another (pages you open, buttons, flows you start), on 3 days or more, 4 times or more
 *               — a candidate for one click or for the clock;
 *  - backForth: two pages switched between again and again (A → B → A → B) — what you need is on two pages;
 *  - undone:    something you did and took back within two minutes, twice or more — it does what you didn't want;
 *  - retried:   something that failed and you started again within two minutes, twice or more — it fails on you.
 * Pure: it can be tried with any trail. (Self Improvement's function read it with its own copy before; it reads this one now.)
 */

export const TRAIL = { sittingGapMs: 5 * 60_000, soonMs: 2 * 60_000, routineMin: 3, routineMax: 5, routineTimes: 4, routineDays: 3, backForthTimes: 3, undoneTimes: 2, retriedTimes: 2 };

export type TrailEvent = { at: string; day?: string; kind: string; name: string; ref?: string | null; via?: string | null; ok?: boolean | number | null };
export type TrailStep = { kind: string; name: string; ref: string };
export type Routine = { steps: TrailStep[]; times: number; days: number };
export type BackForth = { a: { name: string; ref: string }; b: { name: string; ref: string }; times: number };
export type Repeated = { kind: string; name: string; times: number };
export type Patterns = { sittings: number; routines: Routine[]; backForth: BackForth[]; undone: Repeated[]; retried: Repeated[] };

/** What you did yourself — not what a view did by itself, the clock or an agent. */
const byYou = (e: TrailEvent) => e.kind === "page" || e.kind === "undo" || ["click", "manual", "", null, undefined].includes(e.via as string);
const keyOf = (e: TrailEvent) => `${e.kind}|${e.name}|${e.ref ?? ""}`;
const ms = (at: string) => Date.parse(at);
const failed = (e: TrailEvent) => e.ok === 0 || e.ok === false;

/** The trail (oldest first) in sittings: steps by you, a pause of more than five minutes starts the next; the same step twice in a row is one. */
export function sittings(trail: TrailEvent[]): TrailEvent[][] {
  const out: TrailEvent[][] = [];
  let cur: TrailEvent[] | null = null;
  let last = 0;
  for (const e of trail) {
    if (!byYou(e)) continue;
    const t = ms(e.at);
    if (!Number.isFinite(t)) continue;
    if (!cur || t - last > TRAIL.sittingGapMs) out.push((cur = []));
    last = t;
    const prev = cur.at(-1);
    // (but started again after it failed: two — retried says it)
    if (prev && keyOf(prev) === keyOf(e) && e.kind !== "undo" && !failed(prev)) continue;
    cur.push(e);
  }
  return out;
}

export function patterns(trail: TrailEvent[]): Patterns {
  const ss = sittings(trail);
  const steps = (s: TrailEvent[]) => s.filter((e) => e.kind === "page" || e.kind === "action" || e.kind === "flow" || e.kind === "lambda");

  // routines: n steps in a row, the same again and again
  const seen = new Map<string, { steps: TrailStep[]; times: number; days: Set<string> }>();
  for (const s of ss) {
    const list = steps(s);
    for (let n = TRAIL.routineMin; n <= TRAIL.routineMax; n++)
      for (let i = 0; i + n <= list.length; i++) {
        const part = list.slice(i, i + n);
        // (each step once: going back and forth is not a routine — backForth says it)
        if (new Set(part.map(keyOf)).size < n) continue;
        const k = part.map(keyOf).join(" > ");
        const r = seen.get(k) ?? { steps: part.map(({ kind, name, ref }) => ({ kind, name, ref: ref ?? "" })), times: 0, days: new Set<string>() };
        r.times++;
        r.days.add(part[0].day ?? String(part[0].at).slice(0, 10));
        seen.set(k, r);
      }
  }
  let routines = [...seen.entries()].map(([k, r]) => ({ k, steps: r.steps, times: r.times, days: r.days.size })).filter((r) => r.times >= TRAIL.routineTimes && r.days >= TRAIL.routineDays);
  // (a routine inside a longer one gone about as often is that one)
  routines = routines.filter((r) => !routines.some((o) => o !== r && o.k.length > r.k.length && o.k.includes(r.k) && o.times >= r.times * 0.8));
  routines.sort((a, b) => b.times * b.steps.length - a.times * a.steps.length);

  // back and forth: A → B → A → B
  const bf = new Map<string, BackForth>();
  for (const s of ss) {
    const pages = s.filter((e) => e.kind === "page");
    for (let i = 0; i + 3 < pages.length; i++) {
      const [a, b, c, d] = pages.slice(i, i + 4);
      if (keyOf(a) === keyOf(c) && keyOf(b) === keyOf(d) && keyOf(a) !== keyOf(b)) {
        const pair = [a, b].sort((x, y) => keyOf(x).localeCompare(keyOf(y)));
        const k = pair.map(keyOf).join(" <> ");
        const r = bf.get(k) ?? { a: { name: pair[0].name, ref: pair[0].ref ?? "" }, b: { name: pair[1].name, ref: pair[1].ref ?? "" }, times: 0 };
        r.times++;
        bf.set(k, r);
        i += 1;
      }
    }
  }
  const backForth = [...bf.values()].filter((r) => r.times >= TRAIL.backForthTimes).sort((a, b) => b.times - a.times);

  // taken back soon after, and started again after failing
  const undoneBy = new Map<string, Repeated>();
  const retriedBy = new Map<string, Repeated>();
  for (const s of ss)
    for (let i = 0; i < s.length; i++) {
      const e = s[i];
      if (e.kind === "page" || e.kind === "undo") continue;
      const later = s.slice(i + 1).filter((x) => ms(x.at) - ms(e.at) <= TRAIL.soonMs);
      const k = `${e.kind}|${e.name}`;
      if (later.some((x) => x.kind === "undo")) undoneBy.set(k, { kind: e.kind, name: e.name, times: (undoneBy.get(k)?.times ?? 0) + 1 });
      if (failed(e) && later.some((x) => keyOf(x) === keyOf(e))) retriedBy.set(k, { kind: e.kind, name: e.name, times: (retriedBy.get(k)?.times ?? 0) + 1 });
    }
  const undone = [...undoneBy.values()].filter((r) => r.times >= TRAIL.undoneTimes).sort((a, b) => b.times - a.times);
  const retried = [...retriedBy.values()].filter((r) => r.times >= TRAIL.retriedTimes).sort((a, b) => b.times - a.times);

  return { sittings: ss.length, routines: routines.slice(0, 10).map((r) => ({ steps: r.steps, times: r.times, days: r.days })), backForth: backForth.slice(0, 8), undone: undone.slice(0, 8), retried: retried.slice(0, 8) };
}
