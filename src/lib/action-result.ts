import { errorMessage } from "@/lib/errors";
import { isInstalled } from "@/plugins/state";

/** What a server action answers: ok with its own fields, or not ok with the error message. */
export type Result<T = unknown> = ({ ok: true } & T) | { ok: false; error: string };

/** `fn`'s fields after `ok: true` — or, when it throws, `{ ok: false, error }` with the error's message. */
export async function run<T extends object>(fn: () => T | Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (e) {
    noteBug(e);
    return { ok: false, error: errorMessage(e) };
  }
}

/**
 * A mistake in the code behind a click (not a message for you — "say what the AI should do" is no problem of Zeff's): kept as a problem
 * (lib/problems) with its stack, for the Problems page and the AI's repair. Never fails the answer.
 */
function noteBug(e: unknown): void {
  if (!(e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || e instanceof SyntaxError)) return;
  void import("@/lib/problems")
    .then(({ recordProblem }) => {
      const frame = /at (?:async )?([\w$.<>]+) \(/.exec(e.stack ?? "")?.[1] ?? "";
      recordProblem({ kind: "action", ref: frame, title: `A server call failed${frame ? ` (${frame})` : ""}`, error: `${e.name}: ${e.message}`, detail: { ...(e.stack ? { stack: e.stack } : {}) } });
    })
    .catch(() => undefined);
}

/**
 * `run` for a plugin's actions: when the plugin is not installed, the answer is `{ ok: false, error: notInstalled() }`
 * (a function, so its text is translated when the action runs).
 */
export function pluginAction(id: string, notInstalled: () => string) {
  return <T extends object>(fn: () => T | Promise<T>): Promise<Result<T>> =>
    run(() => {
      if (!isInstalled(id)) throw new Error(notInstalled());
      return fn();
    });
}
