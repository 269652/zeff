import { sittings, TRAIL, type TrailEvent } from "./trail";

/**
 * What you are likely to do next — read from the trail (names and numbers only: docs/usage.md), nothing asked of an AI:
 * - next:   the pages that followed this one in your sittings, the recent ones counting more, those at this time of day more still;
 * - resume: at the start of a sitting, where the last one ended (pick up where you left off);
 * - often:  the pages you use most (oftenPages) — what a small model may pick from besides (proactive-ext);
 * Pure: `nextSteps` can be tried with any trail. The view action `trail.next` (flow-actions.ts) gives it the person's.
 */

export type Here = { name: string; ref: string };
export type NextStep = {
  kind: "next" | "resume" | "often";
  /** The page's route as the trail has it ("/workspace/[id]") and its number — what it is. */
  name: string;
  ref: string;
  /** Where a click goes (null: a route Zeff can't build an address for — not offered). */
  href: string | null;
  /** How much it stands out: its share of what followed here (0–1; often: of all you opened); resume: 1. */
  share: number;
  /** How often it came after here (often: how often you opened it). */
  n: number;
};

/** The route of an address as the trail names it — the first of `known` it matches ("/workspace/12" → "/workspace/[id]", ref "12"). */
export function hereOf(path: string, known: string[]): Here {
  const p = (path.split(/[?#]/)[0] || "/").replace(/\/+$/, "") || "/";
  for (const name of [...new Set(known)].sort((a, b) => b.length - a.length)) {
    if (!name.includes("[")) {
      if (name === p) return { name, ref: "" };
      continue;
    }
    const re = new RegExp(`^${name.replace(/[.+?^${}()|\\]/g, "\\$&").replace(/\\?\[[^\]]+\]/g, "([^/]+)")}$`);
    const m = re.exec(p);
    if (m) return { name, ref: /^\d{1,12}$/.test(m[1] ?? "") ? m[1] : "" };
  }
  return { name: p, ref: "" };
}

/** The address of a page step: its route with its number in it — none for a route with other parts Zeff doesn't know. */
export function hrefOf(name: string, ref: string): string | null {
  const parts = name.match(/\[[^\]]+\]/g) ?? [];
  if (!parts.length) return name.startsWith("/") ? name : null;
  if (parts.length === 1 && ref) return name.replace(/\[[^\]]+\]/, ref);
  return null;
}

const same = (a: { name: string; ref?: string | null }, b: Here) => a.name === b.name && (a.ref ?? "") === b.ref;
const recent = (now: Date, at: string) => Math.pow(0.5, (now.getTime() - Date.parse(at)) / (14 * 864e5));
const within = (trail: TrailEvent[], now: Date, days: number) =>
  trail.filter((e) => e.kind === "page" && Date.parse(e.at) >= now.getTime() - days * 864e5 && Date.parse(e.at) <= now.getTime()).sort((a, b) => a.at.localeCompare(b.at));

/** The pages you open most — twice or more, the recent counting more (half after two weeks) — but not where you are (at most `max`). */
export function oftenPages(trail: TrailEvent[], here: Here, now = new Date(), opts: { max?: number; days?: number } = {}): NextStep[] {
  const weights = new Map<string, { name: string; ref: string; w: number; n: number }>();
  let total = 0;
  for (const e of within(trail, now, opts.days ?? 30)) {
    const key = `${e.name}#${e.ref ?? ""}`;
    const had = weights.get(key) ?? { name: e.name, ref: e.ref ?? "", w: 0, n: 0 };
    const w = recent(now, e.at);
    had.w += w;
    had.n += 1;
    total += w;
    weights.set(key, had);
  }
  const out: NextStep[] = [];
  for (const x of [...weights.values()].sort((a, b) => b.w - a.w)) {
    const href = hrefOf(x.name, x.ref);
    if (!href || x.n < 2 || same(x, here)) continue;
    out.push({ kind: "often", name: x.name, ref: x.ref, href, share: Math.round((x.w / total) * 100) / 100, n: x.n });
  }
  return out.slice(0, opts.max ?? 6);
}

/** What usually comes next here, the most likely first (at most `max`). */
export function nextSteps(trail: TrailEvent[], here: Here, now = new Date(), opts: { max?: number; days?: number } = {}): NextStep[] {
  const max = opts.max ?? 4;
  const days = opts.days ?? 30;
  const pages = within(trail, now, days);
  const runs = sittings(pages).map((s) => s.filter((e, i) => i === 0 || !(e.name === s[i - 1].name && (e.ref ?? "") === (s[i - 1].ref ?? ""))));
  const out: NextStep[] = [];

  // Pick up where you left off: this sitting has only just begun, and the one before ended elsewhere
  const last = runs[runs.length - 1];
  const fresh = !last || now.getTime() - Date.parse(last[last.length - 1].at) > TRAIL.sittingGapMs || last.length <= 1;
  const before = fresh ? (last && now.getTime() - Date.parse(last[last.length - 1].at) > TRAIL.sittingGapMs ? last : runs[runs.length - 2]) : undefined;
  const end = before?.[before.length - 1];
  if (end && !same(end, here)) {
    const href = hrefOf(end.name, end.ref ?? "");
    if (href) out.push({ kind: "resume", name: end.name, ref: end.ref ?? "", href, share: 1, n: 1 });
  }

  // What followed here: weighed by how recent (half after two weeks) and by the time of day (within two hours: half as much again)
  const hour = now.getHours();
  const weights = new Map<string, { name: string; ref: string; w: number; n: number }>();
  let total = 0;
  for (const run of runs)
    for (let i = 0; i < run.length - 1; i++) {
      if (!same(run[i], here)) continue;
      const next = run[i + 1];
      const at = new Date(next.at);
      const w = recent(now, next.at) * (Math.abs(at.getHours() - hour) <= 2 ? 1.5 : 1);
      const key = `${next.name}#${next.ref ?? ""}`;
      const had = weights.get(key) ?? { name: next.name, ref: next.ref ?? "", w: 0, n: 0 };
      had.w += w;
      had.n += 1;
      weights.set(key, had);
      total += w;
    }
  for (const x of [...weights.values()].sort((a, b) => b.w - a.w)) {
    const href = hrefOf(x.name, x.ref);
    if (!href || out.some((o) => o.name === x.name && o.ref === x.ref)) continue;
    // (once is chance: twice or more)
    if (x.n < 2) continue;
    out.push({ kind: "next", name: x.name, ref: x.ref, href, share: Math.round((x.w / total) * 100) / 100, n: x.n });
  }
  return out.slice(0, max);
}
