/**
 * Signals: how every layer says that something happened — a run ended, a part was used, it failed, it took long — without knowing who
 * makes something of it. The kernel and the OS only signal; the RSI layer (src/rsi, docs/rsi.md) listens and decides what follows
 * (a situation, an offer, a repair). So self-improvement is one layer above the OS, and the layers below never import it.
 *
 * A listener runs at once, in the code that signalled (its account is the current one); one that throws is skipped, never the signaller.
 * One bus per server (on globalThis: the server's bundles are separate module copies). Server only.
 */

export type Signal = {
  /** What happened, "<area>.<what>" ("run.ended", "use.action", "task.hung"). */
  kind: string;
  /** What it is about, "<kind>:<id>" ("run:12", "flow:34", "tool:browser-mcp/click") — the RSI layer's subject. */
  subject?: string;
  /** Whether it went well (left out: not a question of that). */
  ok?: boolean;
  /** How long it took. */
  ms?: number;
  /** Anything more, small (names and numbers — never content). */
  data?: Record<string, unknown>;
};

type Listener = (s: Signal) => void;

const state = globalThis as { __zeffSignalListeners?: Set<Listener> };
const listeners = (state.__zeffSignalListeners ??= new Set<Listener>());

/** Say that something happened. Never throws, never waits. */
export function signal(s: Signal): void {
  for (const l of [...listeners]) {
    try {
      l(s);
    } catch (e) {
      console.error(`[signals] a listener of ${s.kind} failed:`, e instanceof Error ? e.message : e);
    }
  }
}

/** Listen to every signal (or those of the kinds given). Returns how to stop. */
export function onSignal(fn: Listener, kinds?: string[]): () => void {
  const l: Listener = kinds?.length ? (s) => (kinds.includes(s.kind) ? fn(s) : undefined) : fn;
  listeners.add(l);
  return () => void listeners.delete(l);
}
