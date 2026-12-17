/**
 * The RSI language: how Zeff says what it does about itself — one rule a line, read by people and the AI alike (docs/rsi.md):
 *
 *   when flow:* fails 3 times in 7 days => repair
 *   if tool:* doesnt-work => make-it-work
 *   when action:* slow over 3s => look, propose
 *   when routine 4 times => automate
 *   when facing obstacle => build-tool
 *   when undone 2 times => learn
 *   goal flow:* fails < 10%
 *
 * `compile()` turns the text into rules (and says where it is wrong: line, column, what); `evaluate()` (the interpreter) matches the
 * rules against what is going on — the situations — and gives the offers: what could be done, with how safe it is. Nothing here does
 * anything: the intents are done by the engine (engine.ts), each within its safety. No imports: it runs anywhere, also in a test.
 */

// ---- the words

/** What can be going on with a part. Aliases: `doesnt-work`, `broken` = fails; `stuck`, `facing obstacle` = obstacle. */
export const SITUATIONS = ["fails", "hangs", "slow", "tool-fails", "step-failed", "obstacle", "routine", "back-and-forth", "undone", "retried", "off-goal", "ignored", "favoured", "closed"] as const;
export type SituationKind = (typeof SITUATIONS)[number];

const SITUATION_ALIASES: Record<string, SituationKind> = { "doesnt-work": "fails", "doesn't-work": "fails", broken: "fails", failing: "fails", fail: "fails", stuck: "obstacle", blocked: "obstacle", hung: "hangs", "back-forth": "back-and-forth" };

/**
 * What can be done about it. `make-it-work` and `improve` are made of the others: make-it-work tries again, then the fallback, then
 * repairs (attempt.ts); improve picks the intent that fits the situation (IMPROVE_BY).
 */
export const INTENTS = ["look", "notify", "promote", "demote", "retry", "fallback", "repair", "propose", "automate", "build-tool", "learn", "escalate", "make-it-work", "improve"] as const;
export type IntentName = (typeof INTENTS)[number];

/**
 * How far an intent may go by itself:
 * - none: shows or tells only (look, notify), or moves a candidate up or down in an adaptive slot (promote, demote);
 * - trial: changes what was built in Zeff (a view, a flow, a function) as one undo entry, rolled back when it fails again (repair);
 * - review: a proposal in the review queue — nothing changes until a person takes it (propose, automate, build-tool, learn);
 * - click: only on a person's click (escalate — a report for the developer; retry and fallback of a recorded situation).
 * Writing to the outside (Jira, Teams, mail) is never an intent: it stays a draft for a person's click (<draft>).
 */
export type Safety = "none" | "trial" | "review" | "click";
export const SAFETY: Record<IntentName, Safety> = {
  look: "none",
  notify: "none",
  // (an adaptive slot's order — worked out each time it is read, your pins and hides over it: docs/adaptive-slots.md)
  promote: "none",
  demote: "none",
  retry: "click",
  fallback: "click",
  repair: "trial",
  propose: "review",
  automate: "review",
  "build-tool": "review",
  learn: "review",
  escalate: "click",
  "make-it-work": "trial",
  improve: "review",
};

/** improve: the intent that fits each situation. */
export const IMPROVE_BY: Record<SituationKind, IntentName> = {
  fails: "repair",
  hangs: "repair",
  slow: "propose",
  "tool-fails": "repair",
  "step-failed": "repair",
  obstacle: "build-tool",
  routine: "automate",
  "back-and-forth": "propose",
  undone: "learn",
  retried: "repair",
  "off-goal": "repair",
  ignored: "demote",
  favoured: "promote",
  closed: "demote",
};

/** The kinds of part a rule may be about ("flow:*"). `*` alone: any part. */
export const SUBJECT_KINDS = ["flow", "lambda", "view", "widget", "page", "action", "tool", "task", "job", "step", "plugin", "probe", "sync", "routine", "pages", "slot"] as const;

// ---- what the compiler makes

export type Intent = { name: IntentName; arg?: string };

export type Rule = {
  /** The line as written (the rule's name in the offers). */
  text: string;
  /** Where it comes from: "zeff" (the defaults), "you", "plugin:<id>". */
  from: string;
  line: number;
  situation: SituationKind;
  /** "flow:*", "tool:browser-mcp/*", "*". */
  subject: string;
  /** At least so many times (default 1). */
  times?: number;
  /** Within so many days (default: what the situation was read over). */
  days?: number;
  /** slow: at least so long, in ms. */
  overMs?: number;
  /** At least this share of its uses failed (0–1). */
  share?: number;
  intents: Intent[];
};

export type Goal = { text: string; from: string; line: number; subject: string; metric: "fails" | "slow"; /** fails: a share (0–1); slow: ms. */ below: number };

export type CompileError = { line: number; col: number; message: string; text: string };

export type Compiled = { rules: Rule[]; goals: Goal[]; errors: CompileError[] };

// ---- the compiler

type Tok = { v: string; col: number };

function tokens(line: string): Tok[] {
  const out: Tok[] = [];
  const re = /=>|[(),<]|"[^"]*"|[^\s(),<"]+/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push({ v: m[0].startsWith('"') ? m[0].slice(1, -1) : m[0], col: m.index + 1 });
  return out;
}

const isSubject = (v: string) => v === "*" || /^[a-z-]+:[^\s]*$/i.test(v);

/** "3s", "500ms", "2m", "1h" → ms; a bare number: ms. */
function duration(v: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|min|h)?$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "ms").toLowerCase();
  return Math.round(n * (unit === "ms" ? 1 : unit === "s" ? 1000 : unit === "h" ? 3600_000 : 60_000));
}

function situationOf(v: string, next?: string): { kind: SituationKind; used: number } | null {
  const w = v.toLowerCase();
  if (w === "facing" && next?.toLowerCase() === "obstacle") return { kind: "obstacle", used: 2 };
  if (w === "doesnt" || w === "does" || w === "doesn't") return next && /^(work|not)$/i.test(next) ? { kind: "fails", used: 2 } : null;
  if ((SITUATIONS as readonly string[]).includes(w)) return { kind: w as SituationKind, used: 1 };
  if (SITUATION_ALIASES[w]) return { kind: SITUATION_ALIASES[w], used: 1 };
  return null;
}

/** The text of rules, one a line (`#` starts a note), into rules and goals — and what is wrong where. */
export function compile(text: string, from = "you"): Compiled {
  const out: Compiled = { rules: [], goals: [], errors: [] };
  const lines = String(text ?? "").split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) return;
    const err = (col: number, message: string) => out.errors.push({ line: i + 1, col, message, text: raw.trim() });
    const ts = tokens(line);
    const head = ts[0].v.toLowerCase();
    if (head === "goal") return goal(ts, i + 1, line, from, out, err);
    if (head !== "when" && head !== "if") return err(ts[0].col, `A rule starts with “when” (or “if”), a goal with “goal” — not “${ts[0].v}”.`);
    let at = 1;
    let subject = "*";
    if (ts[at] && isSubject(ts[at].v)) {
      subject = ts[at].v;
      const kind = subject.split(":")[0].toLowerCase();
      if (subject !== "*" && !(SUBJECT_KINDS as readonly string[]).includes(kind)) return err(ts[at].col, `“${kind}” is no kind of part — one of: ${SUBJECT_KINDS.join(", ")}.`);
      at++;
    }
    if (!ts[at]) return err(line.length + 1, "What is going on? A situation follows: " + SITUATIONS.join(", ") + ".");
    const sit = situationOf(ts[at].v, ts[at + 1]?.v);
    if (!sit) return err(ts[at].col, `“${ts[at].v}” is no situation — one of: ${SITUATIONS.join(", ")} (or doesnt-work, stuck, facing obstacle).`);
    at += sit.used;
    const rule: Rule = { text: line, from, line: i + 1, situation: sit.kind, subject, intents: [] };
    // qualifiers, up to =>
    while (ts[at] && ts[at].v !== "=>") {
      const v = ts[at].v.toLowerCase();
      const n = Number(v);
      if (Number.isFinite(n) && /^(times|x|mal)$/i.test(ts[at + 1]?.v ?? "")) {
        rule.times = Math.max(1, Math.round(n));
        at += 2;
      } else if (v === "in" && Number.isFinite(Number(ts[at + 1]?.v)) && /^days?$/i.test(ts[at + 2]?.v ?? "")) {
        rule.days = Math.max(1, Math.round(Number(ts[at + 1].v)));
        at += 3;
      } else if (v === "over" && ts[at + 1] && duration(ts[at + 1].v) != null) {
        rule.overMs = duration(ts[at + 1].v)!;
        at += 2;
      } else if ((v === "share" || v === "rate") && /^\d+(\.\d+)?%$/.test(ts[at + 1]?.v ?? "")) {
        rule.share = Math.min(1, Number(ts[at + 1].v.slice(0, -1)) / 100);
        at += 2;
      } else if (/^\d+(\.\d+)?%$/.test(v)) {
        rule.share = Math.min(1, Number(v.slice(0, -1)) / 100);
        at += 1;
      } else return err(ts[at].col, `“${ts[at].v}” isn't understood here — after the situation: “3 times”, “in 7 days”, “over 3s”, “20%”, then “=>”.`);
    }
    if (!ts[at]) return err(line.length + 1, "“=>” and what to do follow: " + INTENTS.join(", ") + ".");
    at++;
    // intents: name[(arg)] , …
    while (ts[at]) {
      const name = ts[at].v.toLowerCase() as IntentName;
      if (!(INTENTS as readonly string[]).includes(name)) return err(ts[at].col, `“${ts[at].v}” is nothing Zeff can do about it — one of: ${INTENTS.join(", ")}.`);
      const intent: Intent = { name };
      at++;
      if (ts[at]?.v === "(") {
        const close = ts.findIndex((x, k) => k > at && x.v === ")");
        if (close < 0) return err(ts[at].col, "“(” isn't closed.");
        intent.arg = ts
          .slice(at + 1, close)
          .map((x) => x.v)
          .join(" ")
          .trim();
        at = close + 1;
      }
      rule.intents.push(intent);
      if (ts[at]?.v === ",") at++;
      else if (ts[at]) return err(ts[at].col, `Between two things to do a comma — not “${ts[at].v}”.`);
    }
    if (!rule.intents.length) return err(line.length + 1, "Nothing to do after “=>”.");
    out.rules.push(rule);
  });
  return out;
}

function goal(ts: Tok[], line: number, text: string, from: string, out: Compiled, err: (col: number, m: string) => void): void {
  const [, s, metric, op, value] = ts;
  if (!s || !isSubject(s.v)) return err(s?.col ?? text.length + 1, "A goal names its part: goal flow:* fails < 5%.");
  const m = metric?.v.toLowerCase();
  if (m !== "fails" && m !== "slow") return err(metric?.col ?? text.length + 1, "A goal is about “fails” (a share: < 5%) or “slow” (a time: < 2s).");
  if (op?.v !== "<") return err(op?.col ?? text.length + 1, "A goal says “<” and its limit.");
  const v = value?.v ?? "";
  const below = m === "fails" ? (/^\d+(\.\d+)?%$/.test(v) ? Number(v.slice(0, -1)) / 100 : null) : duration(v);
  if (below == null) return err(value?.col ?? text.length + 1, m === "fails" ? "The limit of fails is a share: 5%." : "The limit of slow is a time: 2s, 500ms.");
  out.goals.push({ text, from, line, subject: s.v, metric: m, below });
}

// ---- the interpreter

/** What is going on with a part (situations.ts reads them from what Zeff keeps). */
export type Situation = {
  kind: SituationKind;
  /** "flow:12", "tool:browser-mcp/click", "routine:…" */
  subject: string;
  /** In words, for a person (no content: names and numbers). */
  title: string;
  /** How many times. */
  n: number;
  /** Of how many uses (for the share). */
  of?: number;
  /** On how many days. */
  days?: number;
  /** How long it takes (slow), in ms. */
  ms?: number;
  /** The problem it is, when it is one (repair needs one). */
  problemId?: number;
  /** Where it is seen. */
  href?: string;
  /** Since when (ISO). */
  since?: string;
  /** What more an intent needs (the routine's steps …). */
  data?: Record<string, unknown>;
};

export type Offer = {
  /** Stable: the same situation and intent is the same offer. */
  key: string;
  situation: Situation;
  intent: Intent;
  safety: Safety;
  /** The rule it came from. */
  rule: string;
  from: string;
};

/** "flow:*" matches "flow:12"; "tool:browser-mcp/*" matches "tool:browser-mcp/click"; "*" matches all. */
export function subjectMatches(pattern: string, subject: string): boolean {
  if (pattern === "*" || pattern === "") return true;
  const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");
  return re.test(subject);
}

/** improve and make-it-work as the intents they stand for, here. */
function resolve(i: Intent, s: Situation): Intent[] {
  if (i.name === "improve") return [{ name: IMPROVE_BY[s.kind] }];
  // (make-it-work of a situation already there: tried again it failed already — repaired, else looked at)
  if (i.name === "make-it-work") return [{ name: s.problemId != null ? "repair" : "look" }];
  return [i];
}

const offerKey = (s: Situation, i: Intent) => `${s.kind}|${s.subject}|${i.name}${i.arg ? `|${i.arg}` : ""}`;

/** Whether a rule holds for a situation: its situation, its part, its numbers. */
export function holds(r: Rule, s: Situation): boolean {
  if (r.situation !== s.kind || !subjectMatches(r.subject, s.subject)) return false;
  if ((r.times ?? 1) > s.n) return false;
  if (r.overMs != null && (s.ms ?? 0) < r.overMs) return false;
  if (r.share != null && (!s.of || s.n / s.of < r.share)) return false;
  if (r.days != null && s.days != null && s.days > r.days && (r.times ?? 1) > 1) return false;
  return true;
}

/** The goals not held, as situations (off-goal) — from the uses' totals the situations were read from. */
export function offGoals(goals: Goal[], totals: { subject: string; n: number; fails: number; ms: number }[]): Situation[] {
  const out: Situation[] = [];
  for (const g of goals)
    for (const t of totals) {
      if (!subjectMatches(g.subject, t.subject) || t.n < 3) continue;
      const share = t.fails / t.n;
      const avg = t.ms / t.n;
      if (g.metric === "fails" ? share >= g.below : avg >= g.below)
        out.push({ kind: "off-goal", subject: t.subject, title: g.metric === "fails" ? `${t.subject} fails ${Math.round(share * 100)}% (goal: < ${Math.round(g.below * 100)}%)` : `${t.subject} takes ${Math.round(avg)} ms (goal: < ${g.below} ms)`, n: t.n, of: t.n, ms: avg, data: { goal: g.text } });
    }
  return out;
}

/** The interpreter: every rule that holds for a situation gives its intents as offers — once each (the first rule that says it). */
export function evaluate(rules: Rule[], situations: Situation[]): Offer[] {
  const out = new Map<string, Offer>();
  for (const s of situations)
    for (const r of rules) {
      if (!holds(r, s)) continue;
      for (const i0 of r.intents)
        for (const i of resolve(i0, s)) {
          const key = offerKey(s, i);
          if (!out.has(key)) out.set(key, { key, situation: s, intent: i, safety: SAFETY[i.name], rule: r.text, from: r.from });
        }
    }
  return [...out.values()];
}
