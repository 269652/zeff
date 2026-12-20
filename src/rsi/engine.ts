import { t } from "@/lib/i18n/server";
import { evaluate, offGoals, subjectMatches, type Offer, type Situation } from "./language";
import { rulesInForce } from "./rules";
import { situations } from "./situations";

/**
 * The engine of the RSI layer (docs/rsi.md): what is going on (situations.ts), the rules in force (rules.ts) and the interpreter
 * (language.ts) give the offers; `act` does one, within its safety:
 * - look: where it is seen; notify: it is in the 🔔 (nothing more);
 * - repair: the repair assistant (repair.ts) on its problem — one recorded first when the situation has none; what it changes is one
 *   undo entry;
 * - propose, automate, build-tool, learn: a proposal in the review queue (source "rsi") — on Apply, the Workspace assistant builds it
 *   (an automation, a tool — saved switched off —, one page for two …), as one undo entry;
 * - escalate: the problem goes to the developer.
 * retry and fallback are attempt()'s (attempt.ts): a recorded situation is not tried again blindly. Nothing writes to the outside.
 */

/** What an offer looks like where it is shown (the 🔔, <improve>, rsi.offers). */
export type OfferView = { key: string; kind: Offer["situation"]["kind"]; subject: string; title: string; intent: string; arg?: string; safety: Offer["safety"]; label: string; href?: string; rule: string; from: string };

const LABELS: Record<string, () => string> = {
  look: () => t("Look"),
  notify: () => t("Note it"),
  repair: () => t("🩹 Repair"),
  propose: () => t("Propose a change"),
  automate: () => t("Automate it"),
  "build-tool": () => t("Build a tool for it"),
  learn: () => t("Learn from it"),
  escalate: () => t("To the developer"),
};

export const viewOf = (o: Offer): OfferView => ({
  key: o.key,
  kind: o.situation.kind,
  subject: o.situation.subject,
  title: o.situation.title,
  intent: o.intent.name,
  ...(o.intent.arg ? { arg: o.intent.arg } : {}),
  safety: o.safety,
  label: (LABELS[o.intent.name] ?? (() => o.intent.name))(),
  ...(o.situation.href ? { href: o.situation.href } : {}),
  rule: o.rule,
  from: o.from,
});

/** The offers now — for a part ("flow:12", "tool:browser-mcp/*") or all. retry and fallback are left out (attempt's). */
export async function offers(subject?: string): Promise<Offer[]> {
  const [{ situations: all, totals }, rules] = await Promise.all([situations(), rulesInForce()]);
  const list: Situation[] = [...all, ...offGoals(rules.goals, totals)];
  const found = evaluate(rules.rules, list).filter((o) => o.intent.name !== "retry" && o.intent.name !== "fallback" && (!subject || subjectMatches(subject, o.situation.subject)));
  // (what helped before first: the offers of a rule whose intents made their situations go away come before those of one that didn't —
  // effects.ts; a rule with no record stays where it is)
  const { effectsOf, interventions } = await import("./effects");
  const weight = new Map(effectsOf(interventions(), list).map((e) => [e.rule, e.weight]));
  return found.map((o, i) => ({ o, i })).sort((a, b) => (weight.get(b.o.rule) ?? 0.5) - (weight.get(a.o.rule) ?? 0.5) || a.i - b.i).map((x) => x.o);
}

const PROBLEM_KIND_OF: Record<string, string> = { flow: "flow", lambda: "lambda", view: "view", widget: "widget", page: "page", action: "action", tool: "tool", task: "task", job: "job", probe: "probe", sync: "sync" };

/** The problem a situation is — recorded now when it is none yet (a part failing in the uses' totals, a goal not held). */
async function problemOf(s: Situation): Promise<number> {
  if (s.problemId != null) return s.problemId;
  const { recordProblem } = await import("@/lib/problems");
  const [kind, ...rest] = s.subject.split(":");
  const id = recordProblem({ kind: (PROBLEM_KIND_OF[kind] ?? "other") as never, ref: rest.join(":") || s.subject, title: s.title, error: s.title, detail: { situation: s.kind, n: s.n, ...(s.of ? { of: s.of } : {}) } as never });
  if (id == null) throw new Error(t("It couldn't be recorded as a problem."));
  return id;
}

/** Do an offer (its key, as rsi.offers gave it) — by a person's click. What came of it, in words. */
export async function act(key: string): Promise<{ message: string; href?: string; job?: string; proposal?: number }> {
  const o = (await offers()).find((x) => x.key === key);
  if (!o) throw new Error(t("That offer isn't there any more — what it was about went away."));
  const s = o.situation;
  // (what is done about a situation is noted: whether it went away afterwards is the rule's record — effects.ts)
  if (o.intent.name !== "look" && o.intent.name !== "notify") (await import("./effects")).noteIntervention({ rule: o.rule, intent: o.intent.name, subject: s.subject, situation: s.kind });
  switch (o.intent.name) {
    case "look":
    case "notify":
    case "promote":
    case "demote":
      return { message: s.title, ...(s.href ? { href: s.href } : {}) };
    case "repair": {
      const id = await problemOf(s);
      const { currentAccountId } = await import("@/db/accounts");
      const { job } = await (await import("./repair")).startProblemFix(id, currentAccountId());
      return { message: t("Zeff is repairing it — the Problems page shows how far it is."), job, href: `/problems#problem-${id}` };
    }
    case "escalate": {
      const id = await problemOf(s);
      const { setProblemStatus, getProblem } = await import("@/lib/problems");
      setProblemStatus(id, "developer", getProblem(id)?.fix ?? null);
      return { message: t("It is with the developer now."), href: `/problems#problem-${id}` };
    }
    default: {
      const { propose } = await import("@/lib/proposals");
      const r = propose({ source: RSI_SOURCE, inputHash: o.key, kind: o.intent.name, subjectRef: s.subject, payload: { situation: s, intent: o.intent, rule: o.rule }, why: s.title, observedAt: s.since });
      return { message: r.status === "open" ? t("It is in the review queue — Apply there and Zeff builds it.") : t("That was decided already ({status}).", { status: r.status }), proposal: r.id, href: "/review" };
    }
  }
}

/**
 * improve(): what can be done for a part now (or for all). With `auto`, what is safe by itself is done at once — that is only what
 * shows or tells (none). Repairs on trial stay the clock's (auto-fix.ts: on only when you let it, a few a day); proposals wait for you.
 */
export async function improve(subject?: string, opts: { auto?: boolean } = {}): Promise<OfferView[]> {
  const list = await offers(subject);
  if (opts.auto) for (const o of list.filter((x) => x.safety === "none")) await act(o.key).catch(() => undefined);
  return list.map(viewOf);
}

// ---- the proposals it makes: Apply starts the Workspace assistant with what to build

export const RSI_SOURCE = "rsi";

export const IMPROVE_INSTRUCTIONS = `Zeff noticed something about how it is used, and a rule says what to do about it. Build that — in what is built in Zeff.

What is going on: {{situation}}
What to do: {{intent}}
The rule: {{rule}}

What each means:
- automate: the steps a person does again and again by hand — make them one click (a button on the page they start from, a flow) or, when they are the same at the same time, a flow on the clock. Show it where the first step is.
- build-tool: an agent was stuck — it had no way to do something, or it named what it lacked (its kind in brackets). Build what it lacks in the kit, as a plugin (workspace_save_plugin: no hooks) — saved switched off, the person switches it on: (tool, mcp) an MCP server for the agents; (mirror) a mirror app — a lambda reads the service, a flow keeps it in a Workspace database with db.mirror (docs/plugins/manifest.md, "Boards from another service"), so the context is there; (plugin) a plugin for it — manifest, package, blocks in the view language, flows, lambdas, texts; (app) an app for the person — its views and blocks, its flows; (helper) a building block other plugins use (exports; they list it in uses). A sign-in or a secret it needs is asked of the person, never written in.
- propose: a part is slow, or two pages are used together again and again — make it faster (read less, keep what it read), or put what is needed on one page (a block of the one on the other).
- learn: something is taken back right after it is done — it does what the person didn't want. Find what (its flow, its button, its default) and change it so it asks first or does what was meant.
- adapt: a part built on another one fails a test since that one changed (a declared break), or an update waits because a plugin isn't adapted to it. Its failing test is the red: change the part so the test passes again (for a plugin waiting: adapt it to the new version of what it uses, and its \`uses\` range). Never loosen or remove the test.
- improve: whichever of these fits.

Rules:
- Strict TDD, for everything you write or change: first a test that fails now (workspace_repro_test: the failure; an optimization's target — expect.maxMs, expect.maxCalls; a new part's test before it exists) or, for a refactor, a pin that passes now (mode green); then the change; then every test of the part and of what is built on it must pass. A test is never changed, loosened or removed to get there. A change that breaks what is built on it on purpose says so (breaks: [...]) and Zeff offers to adapt those parts.
- Change the smallest thing that does it, in what was built in Zeff (views, blocks, flows, functions, plugins). Never Zeff's own code.
- Nothing that writes to the outside (Jira, Teams, mail) runs by itself — it stays a draft or a button for the person.
- Don't widen what a flow or function may do; a new permission is only asked for.
- End with two or three sentences: what you built, where the person finds it, how to take it back (Undo).`;

/** The assistant builds what an accepted proposal says (one undo entry) — in the background; the job's number. */
export async function startImprovement(o: { title: string; situation: string; intent: string; rule: string }): Promise<{ job: string }> {
  const { fillPrompt } = await import("@/lib/prompts");
  const request = await fillPrompt("rsi-improve", IMPROVE_INSTRUCTIONS, { situation: o.situation, intent: o.intent, rule: o.rule });
  const { startChatJob } = await import("@/plugins/workspace/chat-jobs");
  const { workspaceChat } = await import("@/plugins/workspace/agent");
  const { asUndoable } = await import("@/plugins/workspace/actions/shared");
  const { answerLanguage } = await import("@/plugins/workspace/agent-run");
  const job = startChatJob(async (onStep) => asUndoable(`Improvement: ${o.title}`.slice(0, 120), () => workspaceChat([{ role: "user", text: request }], undefined, undefined, onStep, answerLanguage(), "builder"), "ai"));
  return { job };
}
