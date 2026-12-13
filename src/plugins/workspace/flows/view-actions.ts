import { AUTO_ACTIONS, USER_ACTIONS, shapeInput } from "./user-actions";

/**
 * One of Zeff's own actions done as you — what a view's button does (<button do="…">), what a view reads by itself (<data do="…">,
 * `auto`), and what a plugin's stored contribution names: a setup step's check and start, a Today card's check (lib/setup/steps.ts,
 * lib/today/cards.ts). Only the actions the kernel lets a view do (user-actions.ts), with your authority — no flow permission is asked,
 * as the built-in screens' own buttons act. Its answer. Server only.
 */
export async function doViewAction(name: string, input: Record<string, unknown> = {}, opts: { auto?: boolean; /** The page it was asked from (lib/usage); none: not noted (the kernel's own checks). */ ref?: string } = {}): Promise<unknown> {
  const n = String(name);
  if (opts.auto === true && !AUTO_ACTIONS.has(n)) throw new Error(`A view can't do “${n}” by itself — only ${[...AUTO_ACTIONS].join(", ")}; the rest takes a click (a button's do=).`);
  if (!USER_ACTIONS.has(n)) throw new Error(`A button can't do “${n}” — only ${[...USER_ACTIONS].join(", ")}.`);
  const { flowAction, checkedUrl } = await import("./actions");
  const a = flowAction(n);
  if (!a) throw new Error(`There is no action “${n}”.`);
  const perms = { web: ["*"], write: "all" as const, ai: true, send: true };
  const go = () => a.run(shapeInput(input, a.input), { flow: "button", runId: null, dryRun: false, perms, web: (u: string) => checkedUrl(u, perms), canWrite: () => undefined, may: () => undefined, log: () => undefined });
  if (opts.ref === undefined) return go();
  const { noted } = await import("@/lib/usage");
  // (noted by its name: a click of yours, or what the view did by itself)
  return noted({ kind: "action", name: a.name, via: opts.auto === true ? "view" : "click", ref: opts.ref }, go);
}

/** The value at a dotted path of an answer ("board.href"). */
export function valueAt(answer: unknown, at: string): unknown {
  let v: unknown = answer;
  for (const k of at.trim().split(".").filter(Boolean)) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return v;
}

/**
 * Whether an answer holds what a check says (`is`): a dotted path whose value is there — true, a text, a number other than 0, a list
 * with something in it —, `!path` its opposite, several joined by && ("team && !seen").
 */
export function holds(answer: unknown, is: string): boolean {
  const terms = is.split("&&").map((x) => x.trim()).filter(Boolean);
  return (
    terms.length > 0 &&
    terms.every((term) => {
      const not = term.startsWith("!");
      const v = valueAt(answer, not ? term.slice(1) : term);
      const there = Array.isArray(v) ? v.length > 0 : !!v;
      return not ? !there : there;
    })
  );
}

/** A check a plugin declared (a setup step's done, a Today card's show): the kernel action asked by itself, its answer held to `is`. A check that fails says no. */
export async function checkHolds(check: { do: string; with?: Record<string, unknown>; is: string }, label: string): Promise<boolean> {
  try {
    return holds(await doViewAction(check.do, check.with ?? {}, { auto: true }), check.is);
  } catch (e) {
    console.error(`[${label}] ${check.do}:`, e instanceof Error ? e.message : e);
    return false;
  }
}
