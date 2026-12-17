import { getPref, setPref } from "@/lib/prefs";
import type { Problem } from "@/lib/problems";

/**
 * What Zeff learned from its repairs (docs/rsi.md, "Repair memory"): a repair that held — kept by a person, or quiet for a week — is
 * remembered by the kind of part and the shape of its error, with what the assistant said it changed. The next repair of a similar
 * problem is told the closest ones: what worked before is tried first. Kept in the account (one pref, the newest 100), names and error
 * shapes only — never what a page or a message said. Server only (`signature` and `similarity` are pure).
 */

export const MEMORY_PREF = "rsi.repairMemory";
const MAX = 100;

export type Lesson = { at: string; kind: string; sig: string; title: string; lesson: string };

/** An error's shape: lower case, numbers, quoted names and addresses taken out — what is the same about the same mistake. */
export function signature(error: string): string {
  return error
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " url ")
    .replace(/["'“”‘’`][^"'“”‘’`]{0,80}["'“”‘’`]/g, " name ")
    .replace(/\b\d+(\.\d+)?\b/g, " n ")
    .replace(/[^a-zäöüß ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

const words = (s: string): Set<string> => new Set(s.split(" ").filter((w) => w.length > 2));

/** How alike two problems are, 0…1: the words of their error shapes (Jaccard), and the same kind of part counts more. */
export function similarity(a: { kind: string; sig: string }, b: { kind: string; sig: string }): number {
  const x = words(a.sig);
  const y = words(b.sig);
  const both = [...x].filter((w) => y.has(w)).length;
  const any = new Set([...x, ...y]).size;
  const j = any ? both / any : 0;
  return a.kind === b.kind ? j : j * 0.5;
}

export function lessons(): Lesson[] {
  return getPref<Lesson[]>(MEMORY_PREF, []);
}

/** A repair that held, remembered (the same kind and shape again: the newer one replaces it). */
export function rememberRepair(p: Pick<Problem, "kind" | "error" | "title">, lesson: string, at = new Date().toISOString()): void {
  const text = lesson.trim().slice(0, 600);
  if (!text) return;
  const sig = signature(p.error);
  const rest = lessons().filter((l) => !(l.kind === p.kind && l.sig === sig));
  setPref(MEMORY_PREF, [{ at, kind: p.kind, sig, title: p.title.slice(0, 160), lesson: text }, ...rest].slice(0, MAX));
}

/** The repairs that held for problems most like this one (at least a little alike), closest first. */
export function similarRepairs(p: Pick<Problem, "kind" | "error">, n = 3, min = 0.25): Lesson[] {
  const me = { kind: p.kind, sig: signature(p.error) };
  return lessons()
    .map((l) => ({ l, s: similarity(me, l) }))
    .filter((x) => x.s >= min)
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => x.l);
}
