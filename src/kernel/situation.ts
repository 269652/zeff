import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The situation a part runs in — what it was doing and with what (a function's event and the answers its calls got, a flow's input, a
 * sync's job, a tool's arguments, a route's request) — carried along the call, so that a problem recorded anywhere inside it
 * (kernel/problems recordProblem) keeps it: the assistant that repairs it reproduces it in a test from that, red before its change and
 * green after (docs/rsi.md, "Reproduced, then repaired"). Nested runs add to it: the innermost says most. Server only.
 */

export type Situation = Record<string, unknown>;

const als = ((globalThis as { __zeffSituation?: AsyncLocalStorage<Situation> }).__zeffSituation ??= new AsyncLocalStorage<Situation>());

/** `fn` run in `s` (added to the situation around it: the outer one's keys stay unless `s` names them anew). */
export function withSituation<T>(s: Situation, fn: () => T): T {
  const outer = als.getStore();
  return als.run(outer ? { ...outer, ...s } : { ...s }, fn);
}

/** The situation now (null: none known — outside any part's run). */
export function currentSituation(): Situation | null {
  return als.getStore() ?? null;
}

/** Something learned on the way, added to the situation now (a step reached, an answer got) — nothing outside a run. */
export function noteSituation(s: Situation): void {
  const now = als.getStore();
  if (now) Object.assign(now, s);
}
