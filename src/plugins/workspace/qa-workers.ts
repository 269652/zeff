import type { TeamAgent } from "./model/schema";
import type { StepState } from "./after-stages";
import { currentAccountId } from "@/db/accounts";
import { warmBrowsers } from "@/lib/web/warm-browser";
import { JOB } from "./jobs";
import { getDatabase, rawRows } from "./store";

/**
 * The QA workers of a jobs board's team (agents.workers — the "QA-Tester (Testsystem)" in the team form): who takes the agent work of
 * the stages after review. A worker has places (`count`): a step takes a free one — all taken, it waits its turn, first come first served.
 * With `browser`, each place keeps a browser of its own, signed in to the test system (qa-browser.ts) — the agent on that place takes it
 * over. Which place is whose is read off the steps themselves (their `worker`/`slot`), nothing kept besides. Server only.
 */

export type Place = { slot: number; rowId?: number; title?: string; run?: number; since?: string; state: "working" | "asked" | "idle"; browser: "on" | "off" | "none" };
export type WorkerView = { id: string; title: string; count: number; browser: boolean; places: Place[]; queue: { rowId: number; title: string; since: string }[] };

/** The board's QA worker (its first — one per board). */
export function workerOf(dbId: number): TeamAgent | null {
  return getDatabase(dbId)?.schema.agents?.workers?.[0] ?? null;
}

/** A place's own browser (warm-browser.ts key) — kept per worker place, across projects (each host its own sign-in). */
export function placeKey(account: string, dbId: number, workerId: string, slot: number): string {
  return `qa-${account}-${dbId}-${workerId}-${slot}`.toLowerCase();
}

type Held = { rowId: number; key: string; title: string; st: StepState };

/** Every step of the board's rows that is with this worker — on a place, or waiting for one. */
function held(dbId: number, workerId: string): Held[] {
  const out: Held[] = [];
  for (const row of rawRows(dbId)) {
    let steps: Record<string, StepState> = {};
    try {
      const v = JSON.parse(String(row.props[JOB.steps] ?? "{}")) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) steps = v as Record<string, StepState>;
    } catch {
      continue;
    }
    for (const [key, st] of Object.entries(steps)) if (st?.worker === workerId) out.push({ rowId: row.id, key, title: row.title, st });
  }
  return out;
}

const onPlace = (st: StepState) => !!st.slot && (st.s === "running" || !!st.asked);
const waiting = (st: StepState) => !!st.queued && st.s === "waiting";

/**
 * The place this step may take now: a free one, when no step waits longer — else null (it waits). A step that holds one already keeps it.
 */
export function placeFor(dbId: number, w: TeamAgent, rowId: number, key: string): { slot: number } | { wait: number } {
  const all = held(dbId, w.id);
  const mine = all.find((h) => h.rowId === rowId && h.key === key && onPlace(h.st));
  if (mine) return { slot: mine.st.slot! };
  const taken = new Set(all.filter((h) => onPlace(h.st)).map((h) => h.st.slot!));
  const line = all.filter((h) => waiting(h.st)).sort((a, b) => String(a.st.since ?? a.st.at).localeCompare(String(b.st.since ?? b.st.at)));
  const ahead = line.findIndex((h) => h.rowId === rowId && h.key === key);
  const before = ahead >= 0 ? ahead : line.length;
  const free = Array.from({ length: w.count ?? 1 }, (_, i) => i + 1).filter((s) => !taken.has(s));
  return free.length > before ? { slot: free[before] } : { wait: before + 1 };
}

/** The worker as the board shows it: each place — working on what since when, or idle — its browser, and who waits. */
export function workerView(dbId: number): WorkerView | null {
  const w = workerOf(dbId);
  if (!w) return null;
  const warm = new Set(warmBrowsers().map((x) => x.key));
  const all = held(dbId, w.id);
  const count = w.count ?? 1;
  const places: Place[] = Array.from({ length: count }, (_, i) => {
    const slot = i + 1;
    const h = all.find((x) => onPlace(x.st) && x.st.slot === slot);
    const browser = !w.browser ? "none" : warm.has(placeKey(currentAccountId(), dbId, w.id, slot)) ? "on" : "off";
    return h ? { slot, rowId: h.rowId, title: h.title, run: h.st.run, since: h.st.at, state: h.st.asked ? "asked" : "working", browser } : { slot, state: "idle", browser };
  });
  const queue = all
    .filter((h) => waiting(h.st))
    .sort((a, b) => String(a.st.since ?? a.st.at).localeCompare(String(b.st.since ?? b.st.at)))
    .map((h) => ({ rowId: h.rowId, title: h.title, since: String(h.st.since ?? h.st.at ?? "") }));
  return { id: w.id, title: w.title ?? w.name, count, browser: !!w.browser, places, queue };
}
