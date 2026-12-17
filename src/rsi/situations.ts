import type { Problem } from "@/lib/problems";
import type { UseTotal } from "@/lib/usage";
import type { Situation } from "./language";
import { patterns, type TrailEvent } from "./trail";

/**
 * What is going on — the situations of the RSI layer (docs/rsi.md), read from what Zeff keeps already, nothing recorded anew:
 * - the problems that need someone: a part that fails (its kind: flow, lambda, view …), a clock job that hangs, an agent's tool that
 *   keeps failing, a job's step that failed — or an obstacle (an agent was blocked: it had no way to do it);
 * - the uses' totals (docs/usage.md): a part that fails often though no problem says it, one that is slow;
 * - the trail: routines, back and forth, taken back soon after, started again after failing (trail.ts).
 * Names and numbers only — never what a page or a message said. Server only (the readers are pure: `fromProblems`, `fromTotals`,
 * `fromTrail` — tests give them their own lists).
 */

const OBSTACLE = /\b(blocked|blockiert|no access|kein zugriff|not allowed|nicht erlaubt|no tool|kein werkzeug|can't reach|cannot reach|nicht erreichbar)\b/i;

/** The kinds of problem that are a part of what was built: its subject is "<kind>:<ref>". */
export function fromProblems(list: Problem[]): Situation[] {
  const out: Situation[] = [];
  for (const p of list) {
    if (p.status !== "open" && p.status !== "developer") continue;
    const base = { n: Math.max(1, p.count), problemId: p.id, href: p.href || `/problems#problem-${p.id}`, since: p.firstAt };
    if (p.kind === "tool") out.push({ kind: "tool-fails", subject: `tool:${p.ref}`, title: p.title, ...base });
    else if (p.kind === "task" && /hangs$/.test(p.title)) out.push({ kind: "hangs", subject: `task:${p.ref}`, title: p.title, ...base });
    else if (p.kind === "job") out.push({ kind: OBSTACLE.test(`${p.error} ${p.title}`) ? "obstacle" : "step-failed", subject: `job:${p.ref}`, title: p.title, ...base });
    else out.push({ kind: "fails", subject: `${p.kind}:${p.ref}`, title: p.title, ...base });
  }
  return out;
}

/** What the uses' totals show: failing often (a fifth of its uses or more, three times or more), slow (on average 3 s or more, three uses or more). */
export function fromTotals(totals: UseTotal[], known: Set<string> = new Set()): Situation[] {
  const out: Situation[] = [];
  for (const t of totals) {
    if (t.kind === "page" || t.kind === "undo" || t.kind === "error" || t.kind === "slot") continue;
    const subject = `${t.kind}:${t.ref || t.name}`;
    if (t.fails >= 3 && t.fails / Math.max(1, t.n) >= 0.2 && !known.has(subject)) out.push({ kind: "fails", subject, title: `${t.name} failed ${t.fails} of ${t.n} times`, n: t.fails, of: t.n, days: t.days, data: { name: t.name } });
    const avg = t.n ? t.ms / t.n : 0;
    // (slow is what someone waits for — an action, a click's; what runs in the background by the clock may take its time)
    if (t.kind === "action" && t.n >= 3 && avg >= 3000) out.push({ kind: "slow", subject, title: `${t.name} takes ${(avg / 1000).toFixed(1)} s on average`, n: t.n, of: t.n, ms: Math.round(avg), days: t.days, data: { name: t.name } });
  }
  return out;
}

const stepName = (s: { kind: string; name: string }) => `${s.kind === "page" ? "" : `${s.kind} `}${s.name}`;

/** The trail's patterns as situations. */
export function fromTrail(trail: TrailEvent[]): Situation[] {
  const p = patterns(trail);
  return [
    ...p.routines.map((r) => ({ kind: "routine" as const, subject: `routine:${r.steps.map((s) => `${s.kind}/${s.name}${s.ref ? `#${s.ref}` : ""}`).join(">")}`, title: `${r.steps.map(stepName).join(" → ")} (${r.times}×, on ${r.days} days)`, n: r.times, days: r.days, data: { steps: r.steps } })),
    ...p.backForth.map((b) => ({ kind: "back-and-forth" as const, subject: `pages:${b.a.name}${b.a.ref ? `#${b.a.ref}` : ""}<>${b.b.name}${b.b.ref ? `#${b.b.ref}` : ""}`, title: `${b.a.name} ⇄ ${b.b.name} (${b.times}×)`, n: b.times, data: { a: b.a, b: b.b } })),
    ...p.undone.map((u) => ({ kind: "undone" as const, subject: `${u.kind}:${u.name}`, title: `${u.name} taken back soon after (${u.times}×)`, n: u.times, data: { name: u.name } })),
    ...p.retried.map((u) => ({ kind: "retried" as const, subject: `${u.kind}:${u.name}`, title: `${u.name} started again after it failed (${u.times}×)`, n: u.times, data: { name: u.name } })),
  ];
}

/** Everything going on now in this account (each source on its own: one that fails leaves the others). */
export async function situations(opts: { days?: number } = {}): Promise<{ situations: Situation[]; totals: { subject: string; n: number; fails: number; ms: number }[] }> {
  const days = opts.days ?? 14;
  const out: Situation[] = [];
  let totals: UseTotal[] = [];
  try {
    const { listProblems } = await import("@/lib/problems");
    out.push(...fromProblems(listProblems({ limit: 300 })));
  } catch (e) {
    console.error("[rsi] the problems:", e instanceof Error ? e.message : e);
  }
  try {
    const usage = await import("@/lib/usage");
    totals = usage.usageTotals({ days, limit: 2000 });
    out.push(...fromTotals(totals, new Set(out.map((s) => s.subject))));
    const recent = usage.usesSince(Math.max(days, 30));
    out.push(...fromTrail(recent.filter((u) => u.at >= new Date(Date.now() - days * 864e5).toISOString())));
    out.push(...(await import("./slots")).slotSituations(recent.filter((u) => u.kind === "slot")));
  } catch (e) {
    console.error("[rsi] the uses:", e instanceof Error ? e.message : e);
  }
  return { situations: out, totals: totals.filter((t) => t.kind !== "page").map((t) => ({ subject: `${t.kind}:${t.ref || t.name}`, n: t.n, fails: t.fails, ms: t.ms })) };
}
