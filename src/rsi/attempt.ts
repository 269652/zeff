import { signal } from "@/kernel/signals";

/**
 * if (doesntWork) makeItWork(): the RSI layer's way to run something that may fail (docs/rsi.md) — for the code above it (the app
 * runtime's flows, a plugin's server) and, as the flow action rsi.attempt, for flows:
 *
 *   const page = await attempt("tool:browser-mcp/open", () => open(url), { retries: 2, fallback: () => openWithoutJs(url) });
 *   await makeItWork("flow:42:sync", () => runFlow(42));   // tried again, then a problem the repair takes up
 *
 * It runs `fn`; failed, it tries again (`retries`, waiting a little longer each time), then the `fallback`; still failing, it records
 * a problem of the part — the rules say what follows (by default: the repair, on trial when you let Zeff repair by itself) — and
 * throws the last error (or, with `otherwise: "value"`, gives `value`). Each outcome is signalled (how long, whether it went well), so
 * a part that is slow or fails often becomes a situation by itself. Server only.
 */

export type AttemptOptions<T> = {
  /** Tries after the first (default 1). */
  retries?: number;
  /** Waited before the first retry, doubled for each next (default 200 ms). */
  backoffMs?: number;
  /** What to do when every try failed — another way to the same result. */
  fallback?: () => T | Promise<T>;
  /** Still failing: "throw" (default) the last error, or give `value`. */
  otherwise?: "throw" | "value";
  value?: T;
  /** Recorded as a problem when it never worked (default true) — that is what lets the rules repair it. */
  record?: boolean;
  /** The problem's title (default: "<subject> doesn't work"). */
  title?: string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The parts whose problem this process recorded — the next time they work, it is over. */
const recorded: Set<string> = ((globalThis as { __zeffAttemptRecorded?: Set<string> }).__zeffAttemptRecorded ??= new Set());

const PROBLEM_KINDS = new Set(["flow", "lambda", "view", "widget", "sync", "page", "action", "job", "task", "probe", "tool"]);

export async function attempt<T>(subject: string, fn: () => T | Promise<T>, o: AttemptOptions<T> = {}): Promise<T> {
  const tries = 1 + Math.max(0, Math.min(5, o.retries ?? 1));
  let last: unknown;
  const started = Date.now();
  for (let i = 0; i < tries; i++) {
    if (i) await sleep((o.backoffMs ?? 200) * 2 ** (i - 1));
    const t0 = Date.now();
    try {
      const r = await fn();
      signal({ kind: "attempt.ok", subject, ok: true, ms: Date.now() - t0, data: { tries: i + 1 } });
      if (recorded.has(subject)) ended(subject);
      return r;
    } catch (e) {
      last = e;
      signal({ kind: "attempt.failed", subject, ok: false, ms: Date.now() - t0, data: { try: i + 1 } });
    }
  }
  if (o.fallback) {
    try {
      const r = await o.fallback();
      signal({ kind: "attempt.fallback", subject, ok: true, ms: Date.now() - started });
      return r;
    } catch (e) {
      last = e;
    }
  }
  if (o.record !== false) await record(subject, o.title, last, tries);
  if (o.otherwise === "value") return o.value as T;
  throw last;
}

/** attempt with what makes it work: tried twice more, then a problem the repair takes up (by the rules: `when fails => repair`). */
export function makeItWork<T>(subject: string, fn: () => T | Promise<T>, o: AttemptOptions<T> = {}): Promise<T> {
  return attempt(subject, fn, { retries: 2, ...o });
}

async function record(subject: string, title: string | undefined, e: unknown, tries: number): Promise<void> {
  try {
    const { recordProblem } = await import("@/lib/problems");
    recorded.add(subject);
    const [kind, ...rest] = subject.split(":");
    recordProblem({
      kind: (PROBLEM_KINDS.has(kind) ? kind : "other") as never,
      ref: rest.join(":") || subject,
      title: title ?? `${subject} doesn't work`,
      error: e instanceof Error ? e.message : String(e),
      detail: { tries, ...(e instanceof Error && e.stack ? { stack: e.stack } : {}) } as never,
    });
  } catch {
    // (recording must never be what fails)
  }
}

/** It worked again after a retry: a problem it had is over. */
function ended(subject: string): void {
  recorded.delete(subject);
  void import("@/lib/problems")
    .then(({ partWentWell }) => {
      const [kind, ...rest] = subject.split(":");
      if (PROBLEM_KINDS.has(kind)) partWentWell(kind as never, rest.join(":") || subject);
    })
    .catch(() => undefined);
}
