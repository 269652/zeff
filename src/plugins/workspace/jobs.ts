import { chosenForStep, jobAuto, jobModel } from "./job-model";
import { copilotModelName, claudeModels, isAiProvider, modelFits, modelFor } from "@/lib/ai/shared";
import fs from "node:fs";
import { logPath } from "@/lib/work/log";
import { splitOptions } from "@/lib/work/question-options";
import { checksFromLast, skipsChecks } from "./job-chat";
import { checkedBy, forgetChecked, givenToCheck, lastChecked, roundNote } from "./checker-rounds";
import { newShotsDir, shotsInstruction } from "./job-shots";
import { asBullet, CHECKER_ENVIRONMENT, CHECKER_PLAN_STEPS, CHECKER_RULES, CHECKER_TEST_GUIDE, JOB_PLAN, JOB_PLAN_OPEN, JOB_PLAN_OPEN_BY_YOU, JOB_PLAN_PROGRESS, JOB_PLAN_STEPS, JOB_ROUND_RULES, JOB_RULES, REVIEW_RULES, rulesOf } from "./job-prompts";
import { DEFAULT_TEAM as TEAM_OF_TWO_CHECKERS } from "./team-presets";
import { cachedStatement, getSqlite } from "@/db";
import { addEarlierResult, earlierResults, packEarlierResults } from "./earlier-results";
import { quietly } from "./events";
import { cellText, newId, newView, type DbSchema, type Option, type Property } from "./model";
import type { TeamAgent } from "./model/schema";
import { postingOf } from "./job-posting";

/** A row's background post, as its Jira draft shows it. */
const postingNow = (rowId: number) => {
  const p = postingOf(rowId);
  return p ? { posting: { state: p.state, ...(p.error ? { error: p.error } : {}), ...(p.done ? { done: p.done } : {}) } } : {};
};
import { addRow, createPage, getDatabase, getPage, pageHeads, rawRows, setCell, updatePage, updateSchema } from "./store";

/**
 * Jobs for agents: a database whose rows are jobs — an instruction (what to do, in words), a status (waiting → at work →
 * to check → done / failed), the result an agent writes back, who is on it. A job runs when you start it (a click), never by
 * itself; what comes back waits for your check. The fixed property ids let the code, the AI over the MCP and the views meet.
 */

export const JOB = { instruction: "job_instruction", status: "job_status", result: "job_result", run: "job_run", by: "job_by", question: "job_question", delivery: "job_delivery", plan: "job_plan", planTodos: "job_plan_todos", planRounds: "job_plan_rounds", verdict: "job_verdict", verdicts: "job_verdicts", implRun: "job_impl_run", stage: "job_stage", rounds: "job_rounds", howto: "job_howto", steps: "job_steps", checks: "job_checks", review: "job_review", notes: "job_notes" } as const;
/** The field a team's checker writes its report into ("Bericht: Code Review"). */
export const reportProp = (agentId: string) => `job_report_${agentId}`;
/** The field the agent of a stage's step after review writes into ("Testing – Testanleitung"). */
export const stepProp = (stageId: string, stepId: string) => `job_step_${stageId}_${stepId}`;
export const stepFieldName = (stage: string, step: string) => `${stage} – ${step}`;

/** The states of a job, with the phase each sits in (a board's columns). Incoming tickets land in "Eingang"; "Ready" is the column agents take from. */
export const JOB_STATES = [
  { name: "Eingang", group: "todo", color: "gray" },
  { name: "Ready", group: "todo", color: "purple" },
  { name: "In Arbeit", group: "doing", color: "blue" },
  { name: "Rückfrage", group: "doing", color: "orange" },
  { name: "Zur Prüfung", group: "doing", color: "yellow" },
  { name: "Fertig", group: "done", color: "green" },
  { name: "Fehlgeschlagen", group: "todo", color: "red" },
] as const;
/** ("Offen" is what an older jobs database called its waiting column.) */
export type JobState = (typeof JOB_STATES)[number]["name"] | "Offen" | "Planung" | "Plan prüfen" | (string & {});
/** With the planning step on (schema.agents.planning): the agent plans first ("Planung"), you check the plan ("Plan prüfen") — then it works. */
export const PLAN_STATES = [
  { name: "Planung", group: "doing", color: "blue" },
  { name: "Plan prüfen", group: "todo", color: "yellow" },
] as const;
/**
 * A team of agents (schema.agents.team): the first implements ("In Arbeit"), each after it checks the work in its own column — it
 * approves (on to the next) or asks for changes (back to the first, with its report); after the last the job is "Zur Prüfung" with every report.
 */
export { DEFAULT_TEAM } from "./team-presets";

/** A database's team (none: one agent does the job, as before). */
export function teamOf(dbId: number): TeamAgent[] | null {
  const team = getDatabase(dbId)?.schema.agents?.team;
  return team && team.length ? team : null;
}
/** The checkers of a team: every agent after the first, each with its column. */
export const gatesOf = (dbId: number): TeamAgent[] => (teamOf(dbId) ?? []).slice(1);

/**
 * A merge request (GitLab) or pull request (GitHub) sent to review (job-review.ts): there is no implementer — its job goes through the
 * checkers only, their findings go back to it as a comment. `folder`, `sha`, `skipped` and `posted` are filled in as it goes.
 */
export type ReviewTarget = {
  host: "gitlab" | "github";
  url: string;
  /** GitLab: group/sub/project; GitHub: owner/repo. */
  project: string;
  iid: number;
  title: string;
  author?: string | null;
  /** Its branch, and the one it goes into. */
  source?: string | null;
  target?: string | null;
  sha?: string | null;
  description?: string | null;
  /** Who approved it already (on GitLab or GitHub). */
  approvedBy?: string[];
  /** The repo it is checked out from (found by its project when not given). */
  repo?: string | null;
  /** How the review is posted when Zeff can't post to its host itself: a flow of its plugin, run on your click with { …input, body, files }. */
  post?: { flow: string; input?: Record<string, unknown> } | null;
  folder?: string | null;
  /** The checkers it was sent past ("QA only": a colleague reviewed the code already). */
  skipped?: string[];
  /** Its Jira ticket as you chose it on the card — none: the one its branch or title names (job-review.ts reviewTicket). */
  ticket?: string | null;
  posted?: { at: string; url: string | null };
};

/** The merge request a job reviews — null: it is no review (an implementer's job). */
export function reviewOf(cells: Record<string, unknown> | null | undefined): ReviewTarget | null {
  const raw = cells?.[JOB.review];
  if (!raw) return null;
  try {
    const o = (typeof raw === "string" ? JSON.parse(raw) : raw) as ReviewTarget;
    return o && (o.host === "gitlab" || o.host === "github") && typeof o.url === "string" && Number(o.iid) > 0 ? o : null;
  } catch {
    return null;
  }
}

/**
 * The checkers a job goes through: the team's — a review on a board without a team's checkers goes through Code Review and QA (their
 * columns are made with its first job: ensureJobStates). `cells`: the job's (a review or not); none: the team's.
 */
export function gatesFor(dbId: number, cells?: Record<string, unknown> | null): TeamAgent[] {
  const gates = gatesOf(dbId);
  return gates.length || !cells?.[JOB.review] ? gates : TEAM_OF_TWO_CHECKERS.slice(1);
}

/** The checker whose column a job is in (none: it isn't in one). `cells`: the job's — a review has its checkers on any board. */
function gateOf(dbId: number, state: string | undefined, cells?: Record<string, unknown> | null): { gate: TeamAgent; at: number; gates: TeamAgent[] } | null {
  const gates = gatesFor(dbId, cells);
  const at = state ? gates.findIndex((g) => g.name === state) : -1;
  return at < 0 ? null : { gate: gates[at], at, gates };
}
/** How often a checker may send the work back before it goes to you as it is. */
const MAX_ROUNDS = 3;
/** How often an implementer whose round ended with steps of the plan still open is sent back to them before the checkers judge them. */
const PLAN_ROUNDS = 2;

/** The states a job is waiting in, and the ones it can be started from. */
export const WAITING: JobState[] = ["Eingang", "Offen", "Ready"];
const STARTABLE: JobState[] = [...WAITING, "Fehlgeschlagen", "Plan prüfen"];

/** A jobs database: its properties and a board by status; open to receive tickets in "Eingang". `parentId`: where it sits (none: the top). */
export function createJobsDatabase(parentId: number | null, title = "Aufträge für Agenten"): number {
  const options: Option[] = JOB_STATES.map((s) => ({ id: newId("o"), name: s.name, color: s.color, group: s.group }));
  const properties: Property[] = [
    { id: JOB.instruction, name: "Anweisung", type: "markdown" },
    { id: JOB.status, name: "Status", type: "status", options },
    { id: JOB.result, name: "Ergebnis", type: "markdown" },
    { id: JOB.run, name: "Worker", type: "text" },
    { id: JOB.by, name: "Ausgelöst von", type: "text" },
    { id: JOB.question, name: "Rückfrage", type: "text" },
    { id: JOB.delivery, name: "Auslieferung", type: "text" },
  ];
  const board = { ...newView("Nach Status", "board"), groupBy: JOB.status, hidden: [JOB.run, JOB.by, JOB.question, JOB.delivery] };
  const table = { ...newView("Tabelle", "table"), order: ["title", JOB.status, JOB.question, JOB.instruction, JOB.result, JOB.delivery, JOB.run, JOB.by] };
  return createPage({ kind: "database", title, icon: "🤖", parentId, schema: { titleName: "Auftrag", properties, views: [board, table], jobs: true, receive: { prop: JOB.status, value: options[0].id } } });
}

/** The option id of a state in a jobs database ("Eingang" is found as "Offen" in an older one). */
export function stateId(dbId: number, name: JobState): string | undefined {
  const options = getDatabase(dbId)?.schema.properties.find((p) => p.id === JOB.status)?.options;
  return options?.find((o) => o.name === name)?.id ?? (name === "Eingang" ? options?.find((o) => o.name === "Offen")?.id : undefined);
}

/**
 * An older jobs database brought up to date: "Offen" is "Eingang" (the same option: its cards stay), "Ready" comes after it, and
 * it receives tickets in Eingang. Nothing to do when it is as it should be.
 */
export function ensureJobStates(dbId: number, opts: { /** A merge request is sent to review: its checkers' columns (Code Review, QA on a board without a team) and its field. */ review?: boolean } = {}): void {
  const d = getDatabase(dbId);
  if (!d?.schema.jobs) return;
  const status = d.schema.properties.find((p) => p.id === JOB.status);
  if (!status?.options) return;
  let options = status.options;
  if (!options.some((o) => o.name === "Eingang")) options = options.map((o) => (o.name === "Offen" ? { ...o, name: "Eingang" } : o));
  if (!options.some((o) => o.name === "Ready")) {
    const at = Math.max(0, options.findIndex((o) => o.name === "Eingang") + 1);
    options = [...options.slice(0, at), { id: newId("o"), name: "Ready", color: "purple", group: "todo" as const }, ...options.slice(at)];
  }
  if (!options.some((o) => o.name === "Rückfrage")) {
    const at = Math.max(0, options.findIndex((o) => o.name === "In Arbeit") + 1);
    options = [...options.slice(0, at), { id: newId("o"), name: "Rückfrage", color: "orange", group: "doing" as const }, ...options.slice(at)];
  }
  // The planning step: its two columns after Eingang, and the field the plan is kept in.
  if (d.schema.agents?.planning)
    for (const [i, ps] of PLAN_STATES.entries()) {
      if (options.some((o) => o.name === ps.name)) continue;
      const at = Math.max(0, options.findIndex((o) => o.name === (i === 0 ? "Eingang" : PLAN_STATES[i - 1].name)) + 1);
      options = [...options.slice(0, at), { id: newId("o"), name: ps.name, color: ps.color, group: ps.group }, ...options.slice(at)];
    }
  // A team: each checker's column, in its order, before "Zur Prüfung" (a column of a checker no longer there stays — cards may be in it).
  const teamGates = (d.schema.agents?.team ?? []).slice(1);
  const reviews = !!opts.review || d.schema.properties.some((p) => p.id === JOB.review);
  const gates = teamGates.length || !reviews ? teamGates : TEAM_OF_TWO_CHECKERS.slice(1);
  for (const g of gates) {
    if (options.some((o) => o.name === g.name)) continue;
    const before = options.findIndex((o) => o.name === "Zur Prüfung");
    const at = before < 0 ? options.length : before;
    options = [...options.slice(0, at), { id: newId("o"), name: g.name, color: "pink", group: "doing" as const }, ...options.slice(at)];
  }
  // The stages after your review: each its column, in its order, after "Zur Prüfung" and before "Fertig" (one no longer there stays, as a checker's).
  const after = d.schema.agents?.after ?? [];
  for (const st of after) {
    if (options.some((o) => o.name === st.name)) continue;
    const before = options.findIndex((o) => o.name === "Fertig");
    const at = before < 0 ? options.length : before;
    options = [...options.slice(0, at), { id: newId("o"), name: st.name, color: "brown", group: "doing" as const }, ...options.slice(at)];
  }
  // The fields a question, a delivery and a plan are kept in.
  const have = new Set(d.schema.properties.map((p) => p.id));
  const stepFields: Property[] = after.length
    ? [
        { id: JOB.steps, name: "Schritte", type: "text" as const },
        ...after.flatMap((st) => st.steps.filter((x) => x.kind === "agent" || x.kind === "jira-draft").map((x) => ({ id: stepProp(st.id, x.id), name: stepFieldName(st.name, x.name), type: "markdown" as const }))),
      ]
    : [];
  const teamFields: Property[] = gates.length
    ? [
        ...gates.map((g) => ({ id: reportProp(g.id), name: `Bericht: ${g.name}`, type: "markdown" as const })),
        { id: JOB.verdict, name: "Urteil", type: "text" as const },
        { id: JOB.verdicts, name: "Urteile", type: "text" as const },
        { id: JOB.checks, name: "Prüfverlauf", type: "text" as const },
        { id: JOB.howto, name: "Testanleitung", type: "markdown" as const },
        { id: JOB.notes, name: "Hinweise für die Prüfer", type: "markdown" as const },
        { id: JOB.implRun, name: "Umsetzung (Worker)", type: "text" as const },
        { id: JOB.stage, name: "Stufe", type: "text" as const },
        { id: JOB.rounds, name: "Runden", type: "text" as const },
      ]
    : [];
  // (a checker renamed: its report field follows — the agent writes it by its name)
  let renamed = false;
  const props = d.schema.properties.map((p) => {
    const want = teamFields.find((f) => f.id === p.id) ?? stepFields.find((f) => f.id === p.id);
    if (!want || want.name === p.name) return p;
    renamed = true;
    return { ...p, name: want.name };
  });
  const extra: Property[] = [
    ...(have.has(JOB.question) ? [] : [{ id: JOB.question, name: "Rückfrage", type: "text" as const }]),
    ...(have.has(JOB.delivery) ? [] : [{ id: JOB.delivery, name: "Auslieferung", type: "text" as const }]),
    ...(d.schema.agents?.planning && !have.has(JOB.plan) ? [{ id: JOB.plan, name: "Plan", type: "markdown" as const }] : []),
    ...(d.schema.agents?.planning && !have.has(JOB.planTodos) ? [{ id: JOB.planTodos, name: "Plan-Schritte", type: "text" as const }] : []),
    ...(d.schema.agents?.planning && !have.has(JOB.planRounds) ? [{ id: JOB.planRounds, name: "Plan-Runden", type: "text" as const }] : []),
    ...(opts.review && !have.has(JOB.review) ? [{ id: JOB.review, name: "Merge Request", type: "text" as const }] : []),
    ...teamFields.filter((f) => !have.has(f.id)),
    ...stepFields.filter((f) => !have.has(f.id) && !teamFields.some((x) => x.id === f.id)),
  ];
  const inbox = options.find((o) => o.name === "Eingang");
  const receive = d.schema.receive ?? (inbox ? { prop: JOB.status, value: inbox.id } : undefined);
  const changed = options !== status.options || receive !== d.schema.receive || extra.length > 0 || renamed;
  if (!changed) return;
  // (A board view hides them: the card has its own panel for both.)
  const views = extra.length ? d.schema.views.map((v) => (v.type === "board" ? { ...v, hidden: [...new Set([...(v.hidden ?? []), ...extra.map((e) => e.id)])] } : v)) : d.schema.views;
  updateSchema(dbId, { ...d.schema, properties: [...props.map((p) => (p.id === JOB.status ? { ...p, options } : p)), ...extra], views, ...(receive ? { receive } : {}) });
}

/** Where a job's work is: the branch (a link once it is pushed) and its merge request. */
export type JobLinks = { branch: { name: string; url: string | null } | null; mr: { label: string; url: string; state: string | null } | null };

/**
 * The links of a job's card. `local`: the branch the worker committed on, `remote`: the name it is pushed as; `pushed`: it is (the
 * delivery ran); `mrs`: the merge requests Zeff knows of the repo. A merge request of the branch means it is pushed.
 */
export function jobLinks(v: { baseUrl: string; project: string; local: string; remote: string; pushed: boolean; /** The ticket's key: its open merge request counts when the worker's own branch has none (the work went on the branch the merge request is from). */ ticket?: string; mrs: { ref: string; url: string; state: string | null; branch: string | null }[] }): JobLinks {
  const names = [v.remote, v.local].filter(Boolean);
  const mine = v.mrs.filter((m) => m.branch && names.includes(m.branch));
  const ofTicket = v.ticket ? v.mrs.filter((m) => m.branch && /opened/i.test(m.state ?? "") && m.branch.toLowerCase().includes(`/${v.ticket!.toLowerCase()}-`)) : [];
  const mr = mine.find((m) => /opened/i.test(m.state ?? "")) ?? mine[0] ?? ofTicket[0];
  const pushed = v.pushed || !!mr;
  const name = mr?.branch ?? (pushed ? v.remote || v.local : v.local || v.remote);
  const base = v.baseUrl.replace(/\/+$/, "");
  return {
    branch: name ? { name, url: pushed && base && v.project ? `${base}/${v.project}/-/tree/${encodeURI(name)}` : null } : null,
    mr: mr ? { label: mr.ref, url: mr.url, state: mr.state } : null,
  };
}

/**
 * A delivery that would open a merge request while one is open already (it was opened since, by you or by an earlier step) becomes the
 * merge of that one: the "open merge request" action of the job's delivery todo is replaced by "merge !n". Called when a jobs
 * database is opened; what is not a job's delivery is left alone.
 */
export async function upgradeDeliveries(rows: { id: number; cells: Record<string, unknown> }[], known: { open?: import("@/lib/todos/shared").TodoView[] } = {}): Promise<boolean> {
  const { getTodo, listTodos, setTodoOps } = await import("@/lib/todos/store");
  const { getRun } = await import("@/lib/work/store");
  const { listGitlabItems } = await import("@/lib/gitlab/store");
  // (only the jobs that wait on their delivery — their states from the rows in hand; the open todos read once one does, or handed in)
  const heads = pageHeads(rows.map((r) => r.id));
  const schemas = new Map<number, DbSchema | undefined>();
  const schemaOf = (id: number) => (schemas.has(id) ? schemas.get(id) : (schemas.set(id, getDatabase(id)?.schema), schemas.get(id)));
  const waiting = rows.filter((r) => {
    const h = heads.get(r.id);
    const state = h?.dbId ? stateIn(h.props, schemaOf(h.dbId)) : undefined;
    return state === "Zur Prüfung" || state === "In Arbeit" || state === "Rückfrage";
  });
  if (!waiting.length) return false;
  const open = known.open ?? listTodos({ status: "open" });
  let mrs: ReturnType<typeof listGitlabItems> | null = null;
  let any = false;
  for (const r of waiting) {
    const todoId = /^T-(\d+)$/.exec(String(r.cells[JOB.delivery] ?? "").trim())?.[1];
    const named = todoId ? getTodo(Number(todoId)) : undefined;
    const run = runOf(r.cells[JOB.run]) ? getRun(runOf(r.cells[JOB.run])!) : undefined;
    const todo = named && named.status === "open" ? named : run ? liveDeliveryTodo(open, run.ticket, [run.branch, ...(named?.ops ?? []).flatMap((o) => (o.type === "git-push" ? [o.branch, o.remote] : o.type === "gitlab-open-mr" ? [o.source] : []))]) : undefined;
    if (!todo || !todo.ops.some((o) => o.type === "gitlab-open-mr")) continue;
    mrs ??= listGitlabItems({ kind: "mr", limit: 500 });
    let changed = false;
    const ops = todo.ops.map((o) => {
      if (o.type !== "gitlab-open-mr") return o;
      const mr = mrs!.find((m) => m.project === o.project && m.branch === o.source && /opened/i.test(m.state ?? ""));
      if (!mr) return o;
      changed = true;
      return { type: "gitlab-merge" as const, project: o.project, iid: Number(mr.ref.replace("!", "")), source: o.source };
    });
    if (changed) {
      setTodoOps(todo.id, ops);
      any = true;
      jobLog(r.id, `delivery T-${todo.id}: the merge request is open already — “open” became “merge”`);
    }
  }
  return any;
}

/** The open todo of a ticket that carries actions (push, merge request, merge) for one of these branch names — the delivery as it stands now. */
function liveDeliveryTodo(open: import("@/lib/todos/shared").TodoView[], ticket: string | null | undefined, names: (string | null | undefined)[]): import("@/lib/todos/shared").TodoView | undefined {
  const wanted = new Set(names.filter((n): n is string => !!n).map((n) => n.replace(/^origin\//, "")));
  if (!ticket || !wanted.size) return undefined;
  return open.find(
    (t) => t.ticket === ticket.toUpperCase() && t.ops.some((o) => (o.type === "git-push" && (wanted.has(o.branch) || wanted.has(o.remote))) || (o.type === "gitlab-open-mr" && wanted.has(o.source)) || (o.type === "gitlab-merge" && wanted.has(o.source)) || (o.type === "git-merge-main" && wanted.has(o.branch))),
  );
}

/** What a job's card shows beyond its cells: the question it waits on, the ticket's todos, the branch and merge request, and the delivery proposed under it (a todo with the push and the merge request). */
export type JobPanel = {
  state?: string;
  /** The worker on it: its AI (copilot, claude …) and model, and whether it is at it now. */
  worker?: { provider: string; model: string | null; status: string; run: number; /** At work right now (not waiting for you, not left open). */ busy?: boolean; /** Its live session's mode now, and the ones it has (Copilot: agent, plan, autopilot) — switched on the card. */ mode?: string; modes?: { id: string; name: string }[]; /** The models to choose from, and the one chosen for this job ("": the settings'). */ models?: { value: string; label: string }[]; chosen?: string; /** Acts without asking (else asks first). */ auto?: boolean };
  /** What its worker waits for from you right now: a permission (a command, an edit it may run) or a question in its session — open it to answer. */
  waiting?: string[];
  /** A Copilot session asking a permission: what, and the answers it offers — answered right on the card. */
  permission?: { title: string; detail: string | null; options: { id: string; name: string; kind: string }[] };
  /** Its session's turn ended on something said to you (a question, a status) — your reply goes in from the card. */
  said?: string;
  /** The plan's steps: each a todo on the ticket once approved (the agent ticks them off), before that as the plan lists them. */
  planSteps?: { text: string; done: boolean; /** Open, but reported done by the agent (a grey tick: not ticked off). */ reported?: boolean; /** Dismissed (by the agent, with its reason, or by you): not open, not done. */ dismissed?: boolean; todoId?: number }[];
  /** What its worker did last (its log's last steps: files read, tools called) — while it plans or works. */
  activity?: import("./worker-activity").ActivityStep[];
  /** The agent's plan (planning step): shown while it is made and while you check it — edit it, plan again, or approve. */
  plan?: string;
  /** A team at it: what each checker reported (and decided), how you test it yourself, the rounds sent back, why it came to you as it is. */
  /** It is with a checker (in its column, or asking you from there): its name — the card offers to check anew. */
  recheck?: string;
  team?: {
    reports: {
      name: string;
      text: string;
      verdict?: "pass" | "changes";
      /** Its last verdict, no longer the one that counts (the work changed since — a later round, a change from the chat). */
      was?: { verdict: "pass" | "changes"; at?: string; commit?: string };
      now: boolean;
      /** From an earlier round: a new one is being written, or still to come. */ stale?: boolean;
    }[];
    howto?: string;
    /**
     * The test guide (and its links) is from before the work as it stands: the job is back in implementation, a checker is at it again
     * or its report is from an earlier round, or a verdict no longer counts (the work changed since).
     */
    howtoOutdated?: boolean;
    /** Your notes for the checkers (set on the card): in the task of each of their next rounds. */
    notes?: string;
    rounds?: number;
    /** The last checker's column (QA): where another round of only the checks goes. */
    lastGate?: string;
    note?: string;
    /** Every verdict the checkers gave, oldest first (the Prüfverlauf). */
    checks?: CheckEntry[];
  };
  question?: string;
  /** The answers the worker offers for its question (multiple choice) — a click answers. */
  options?: string[];
  ticket?: string;
  todos?: import("@/lib/items/shared").ExtraTodo[];
  /** The worker's replies to review threads, drafted and waiting for your click (they go out together; its session goes on after). */
  replyDrafts?: { todoId: number; items: { at: number; note: string; ref: string; body: string }[] };
  links?: JobLinks;
  /** The job's merge request and the pipeline carrying it on, shown live where it is merged (GitLab). */
  mrPipeline?: { host: "gitlab" | "github"; project: string; iid: number; merged: boolean };
  /** The row's suggested actions as kept (its hidden Suggested actions cell: the Teams draft for the merge request's assignee, the AI's) — buttons under the merge request. */
  suggested?: string;
  /** The report for the Jira ticket (job-shots.ts): the QA's screenshots, whether the merge request is merged (then it may go), and when it went. */
  jira?: { ticket: string; url: string | null; shots: string[]; merged: boolean; reported: { at: string; status: "waiting" | "sent" | "failed"; done: string; error: string | null; commentId?: string } | null; /** The comment the delivery's report step posts (its text as it stands; `edited`: yours — posted as you wrote it). */ draft?: { body: string; edited: boolean }; /** Screenshots you took out of the report. */ removed?: string[]; /** Its post, run in the background: on its way, failed, or what went out. */ posting?: { state: "running" | "error" | "done"; error?: string; done?: string[] } };
  /** Changed files not committed where the job's branch is checked out — its push is held until they are (the agent can clean up). */
  uncommitted?: string[];
  /** The newest commit where the job's branch is checked out — what a pipeline or a report on Jira is measured against: older, it is stale. */
  head?: { sha: string; at: string };
  /** Where the branch stands: on the remote (pushed), and the commits not pushed yet. */
  git?: { branch: string; onRemote: boolean; ahead: number; /** The remote branch's newest commit (short hash) and when it was made. */ sha?: string; at?: string };
  /** New requests on its ticket (a comment asking for more, comment-triage.ts): offered as a todo whose actions send it back into implementation. */
  requests?: { todoId: number; text: string; by: string | null; instruction: string }[];
  /** Comments on its merge request not handed to its agent yet (mr-feedback.ts, read every minute): "Implement the feedback" on its card. */
  mrFeedback?: { n: number; by: string[]; text: string };
  /** In a stage after review: its steps as they stand. */
  after?: import("./after-stages").StageView;
  /** Jira doesn't follow the board yet: the move offered (Jira behind the column the board maps the job's to), and/or taking the ticket over (being worked on, not yours); not in Jira at all: creating it. */
  jiraMove?: import("./after-stages").JiraOffer;
  /** The job's Jira ticket as last read: its column there — the card's small badge. */
  jiraAt?: { ticket: string; status: string; url: string | null };
  /** Sent back after its merge (mr-rework.ts): what was delivered before is stale — the round needs a follow-up merge request of its own. */
  stale?: { oldMr: string | null };
  /**
   * A merge request's review (job-review.ts): the merge request, the checkers it was sent past, and — once all are through — the comment
   * for it (to read, change, its screenshots, posted on your click: its step `at` on todo `todoId`), or where it was posted.
   */
  review?: {
    host: "gitlab" | "github";
    ref: string;
    url: string;
    title: string;
    author: string | null;
    source: string | null;
    target: string | null;
    sha: string | null;
    approvedBy: string[];
    /** The checkers' columns it was sent past. */
    skipped: string[];
    folder: string | null;
    ticket: string;
    posted?: { at: string; url: string | null };
    /** The post to the merge request, run in the background: on its way, or what it failed with. */
    posting?: { state: "running" | "error"; error?: string };
    draft?: { body: string; edited: boolean; at: number; todoId: number; shots: string[]; removed: string[] };
    /** QA's screenshots of its test run so far (shown on the card before any comment is drafted). */
    shots: string[];
  };
  delivery?: { todoId: number; ref: string; text: string; /** It carries a push / merge (not just any todo of the ticket). */ delivers: boolean; /** Its actions in order (`at`: their place on the todo — the one to run). */ ops: { at: number; type: string; label: string; /** The branch the step is for. */ branch?: string }[]; status: "open" | "done" | "dismissed"; note: string | null; /** The branch the job's work is on now. */ current?: string };
};

/**
 * Whether a checker's report on a card is an earlier round's: the job is at that checker again (or at one before it), or back with
 * planning or the implementer — every report there is gets written anew.
 */
export function oldReport(state: string | null | undefined, gates: string[], name: string): boolean {
  if (!state) return false;
  if (["Eingang", "Planung", "Plan prüfen", "Ready", "In Arbeit"].includes(state)) return true;
  const at = gates.indexOf(state);
  return at >= 0 && gates.indexOf(name) >= at;
}

const SHOWS_WORK: JobState[] = ["In Arbeit", "Rückfrage", "Zur Prüfung", "Fertig"];

/** A worker whose log grew in the last seconds is working — whatever the session's state still says (a reply just given, a state not caught up). */
function logActive(runId: number): boolean {
  try {
    return Date.now() - fs.statSync(/*turbopackIgnore: true*/ logPath(runId)).mtimeMs < 20000;
  } catch {
    return false;
  }
}

export async function jobPanels(rows: { id: number; cells: Record<string, unknown> }[], known: { open?: import("@/lib/todos/shared").TodoView[] } = {}): Promise<Record<number, JobPanel>> {
  const out: Record<number, JobPanel> = {};
  const { getTodo, listTodos } = await import("@/lib/todos/store");
  const openTodos = known.open ?? listTodos({ status: "open" });
  const { opLabel } = await import("@/lib/todos/shared");
  const { getRun } = await import("@/lib/work/store");
  const { ticketExtras } = await import("@/lib/items/tickets");
  const { getGitlabSettings, listGitlabItems } = await import("@/lib/gitlab/store");
  const { listRepos } = await import("@/lib/repos");
  let mrs: ReturnType<typeof listGitlabItems> | null = null;
  // (each row read once, each board once, the module once — not again by every helper, for every row: a board of 150 jobs took seconds)
  const st = await import("./after-stages");
  const { jobRequests } = await import("./comment-triage");
  const { reworkOf } = await import("./mr-rework");
  const gitReads = await import("@/lib/work/git");
  const runner = await import("@/lib/work/runner");
  const { llmChoice } = await import("@/plugins/llm/run");
  const { t } = await import("@/lib/i18n/server");
  const { todoStates, REPLY_DRAFTS_SOURCE } = await import("@/lib/todos/store");
  const shots = await import("./job-shots");
  const nodePath = await import("node:path");
  const { getJiraTicket } = await import("@/lib/jira/store");
  let gitlabBase: string | null = null;
  const folders = new Map<string, boolean>();
  const folderThere = (p: string) => folders.get(p) ?? (folders.set(p, fs.existsSync(/*turbopackIgnore: true*/ p)), folders.get(p)!);
  // (the worktrees' git state: read for all jobs together, a few at a time, without blocking — filled in before the panels go out)
  const gitWork: Promise<void>[] = [];
  const boards = new Map<number, ReturnType<typeof getDatabase>>();
  const boardOf = (id: number) => (boards.has(id) ? boards.get(id)! : (boards.set(id, getDatabase(id)), boards.get(id)!));
  // (what every row asks for, read once for all of them: the open todos by id, the runs, the tickets' briefings and todos, who works next —
  // each asked per row, a board of 150 jobs read the whole Lage and every todo 150 times: seconds on every reload)
  const openById = new Map(openTodos.map((x) => [x.id, x]));
  const runs = new Map(rows.map((r) => [r.id, runOf(r.cells[JOB.run]) ? getRun(runOf(r.cells[JOB.run])!) : undefined]));
  const implRuns = new Map(rows.map((r) => [r.id, runOf(r.cells[JOB.implRun]) ? getRun(runOf(r.cells[JOB.implRun])!) : undefined]));
  const tickets = new Set([...runs.values(), ...implRuns.values()].flatMap((x) => (x?.ticket?.trim() ? [x.ticket.trim().toUpperCase()] : [])));
  const extrasOf = tickets.size ? ticketExtras([...tickets]) : {};
  const planned = todoStates(rows.flatMap((r) => planTodoIds(r.cells[JOB.planTodos])));
  const nextProvider = new Map<string, ReturnType<typeof runner.nextWorkerProvider>>();
  const nextOf = (ticket: string) => nextProvider.get(ticket) ?? (nextProvider.set(ticket, runner.nextWorkerProvider(ticket)), nextProvider.get(ticket)!);
  let workerChoice: ReturnType<typeof llmChoice> | null = null;
  const pages = pageHeads(rows.map((r) => r.id));
  for (const r of rows) {
    const page = pages.get(r.id) ?? null;
    const rowDb = page?.dbId ?? null;
    const board = rowDb ? boardOf(rowDb) : null;
    const team = board?.schema.agents?.team?.length ? board.schema.agents.team : null;
    // (a merge request's review goes through the team's checkers — on a board without them through Code Review and QA)
    const review = reviewOf(r.cells);
    const teamGates = (team ?? []).slice(1);
    const gates = teamGates.length || !review ? teamGates : TEAM_OF_TWO_CHECKERS.slice(1);
    const gateIn = (s: string | undefined) => {
      const at = s ? gates.findIndex((g) => g.name === s) : -1;
      return at < 0 ? null : { gate: gates[at], at, gates };
    };
    const state = page ? stateIn(page.props, board?.schema) : undefined;
    const question = String(r.cells[JOB.question] ?? "").trim();
    const todoId = /^T-(\d+)$/.exec(String(r.cells[JOB.delivery] ?? "").trim())?.[1];
    const named = todoId ? (openById.get(Number(todoId)) ?? getTodo(Number(todoId))) : undefined;
    const run = runs.get(r.id);
    // The delivery todo the row names — or, when that one is closed (its push is done and the next step lives on another todo, or you
    // dismissed it), the open todo of the ticket that now carries this branch's actions.
    const todo = named && named.status === "open" ? named : (run ? liveDeliveryTodo(openTodos, run.ticket, [run.branch, ...(named?.ops ?? []).flatMap((o) => (o.type === "git-push" ? [o.branch, o.remote] : o.type === "gitlab-open-mr" || o.type === "gitlab-merge" ? [o.source] : []))]) : undefined) ?? named;
    const panel: JobPanel = { ...(state ? { state } : {}) };
    const suggested = r.cells.rowactions;
    if (typeof suggested === "string" && suggested.trim()) panel.suggested = suggested;
    // (after your review: the stages' steps, and Jira where the board says it should be)
    const afterReview = !!state && (state === "Zur Prüfung" || state === "Fertig" || (!!board && !!board.schema.agents?.after?.some((x) => x.name === state)));
    if (rowDb && state) {
      const view = st.stageView(r.id, rowDb, state);
      if (view) {
        // (an agent's step at work: what it does, from its log — as the worker's own activity shows)
        for (const s of view.steps) if (s.run && s.s === "running") s.activity = await recentActivity(s.run);
        panel.after = view;
      }
      const jira = st.jiraOfJob(r.id, page);
      const move = st.jiraMoveOffer(r.id, { row: page, db: board, state, jira });
      if (move) panel.jiraMove = move;
      if (jira?.status) panel.jiraAt = { ticket: jira.ticket, status: jira.status, url: jira.url };
    }
    if (question && state === "Rückfrage") {
      const q = splitOptions(question);
      panel.question = q.question;
      if (q.options.length) panel.options = q.options;
    }
    if (state === "Plan prüfen" || state === "Planung") panel.plan = String(r.cells[JOB.plan] ?? "");
    // The plan as steps: their todos once approved (ticked by the agent as it goes), else as the plan lists them.
    {
      const ids = planTodoIds(r.cells[JOB.planTodos]);
      if (ids.length) {
        const steps = ids.flatMap((id) => {
          const td = planned.get(id);
          return td ? [{ text: td.text, done: td.status === "done", ...(td.reported ? { reported: true } : {}), ...(td.status === "dismissed" ? { dismissed: true } : {}), todoId: id }] : [];
        });
        if (steps.length) panel.planSteps = steps;
      } else if (state === "Plan prüfen" || state === "Planung") {
        const steps = planSteps(String(r.cells[JOB.plan] ?? ""));
        if (steps.length) panel.planSteps = steps.map((text) => ({ text, done: false }));
      }
    }
    if (run && run.provider !== "zeff") panel.worker = { provider: run.provider, model: run.model ?? null, status: run.status, run: run.id, busy: await runBusy(run) };
    // Nobody at it: the badge names who takes it next (your settings now), not the AI of the run before.
    if (run && panel.worker && run.status !== "running" && run.status !== "queued" && state !== "Fertig") {
      // (the step it is in: a checker's column, planning, else the work — each may have an AI and a model of its own)
      const agents = board?.schema.agents;
      const step = rowDb ? (gateIn(state)?.gate ?? (state === "Planung" ? agents?.plan : (team?.[0] ?? agents?.work))) : undefined;
      const next = step?.provider || nextOf(run.ticket);
      const own = (workerChoice ??= llmChoice("worker"));
      const model = [jobModel(r.id) ?? "", step?.model ?? "", own.provider === next ? own.model : ""].map((m) => modelFor(next, m)).find((m) => !!m && modelFits(next, m));
      panel.worker = { ...panel.worker, provider: next, model: model ?? null };
    }
    if (run && (run.status === "running" || run.status === "queued") && (state === "Planung" || state === "In Arbeit" || !!gateIn(state))) panel.activity = await recentActivity(run.id);
    // (a live session that asks: a permission it waits on, a question — the card says so, the session answers it)
    if (run && (run.status === "running" || run.status === "queued")) {
      try {
        const live = await import("@/lib/work/live-driver");
        const asks = live.liveSessionView(run.id)?.session.asks ?? [];
        if (asks.length) panel.waiting = asks.slice(0, 3).map((a) => live.askTitle(a, t));
        // (Copilot's interactive session: its permission prompt and what it said when its turn ended)
        const cv = (await import("@/plugins/copilot-cli/live-state")).liveView(run.id);
        // (two choices on the card: it asks first, or it works on its own — Copilot's "plan" mode isn't one: a plan is the planning step's work, not a mode)
        if (cv && panel.worker && cv.modes?.length) {
          const short = (id: string) => id.split("#").pop()!.toLowerCase();
          const modes = cv.modes.filter((m) => short(m.id) !== "plan").map((m) => ({ id: m.id, name: short(m.id) === "autopilot" ? t("Auto — no permission prompts") : short(m.id) === "agent" ? t("Asks before it acts") : m.name }));
          panel.worker = { ...panel.worker, mode: cv.mode, modes, auto: short(cv.mode) === "autopilot" };
        }
        // (the model it runs on now — switched on the card, the run's own record still names the one it started with)
        if (cv && panel.worker && cv.model) panel.worker = { ...panel.worker, model: cv.model, models: cv.models };
        if (cv?.permission) panel.permission = cv.permission;
        else if (cv && !cv.busy && cv.waiting && !logActive(run.id)) panel.said = cv.waiting.slice(0, 1500);
        // (Claude's session that ended its turn and waits: said on the card, with the box to answer it — not "Working …" forever)
        const idle = cv ? null : live.liveSessionView(run.id)?.live.waiting;
        if (idle && /issue with the selected model/i.test(idle) && !retried.has(run.id)) {
          // Its turn failed on a model it doesn't have (switched meanwhile): it is told to go on — once.
          retried.add(run.id);
          await (await import("@/lib/work/runner")).messageRunningSession(run.id, "Dein erster Anlauf ist nur an einem falschen Modell gescheitert, das ist behoben. Arbeite jetzt deinen Auftrag oben ab.").catch(() => retried.delete(run.id));
        } else if (idle && !logActive(run.id)) panel.said = idle.slice(-1500);
      } catch {
        // (no live sessions here)
      }
      // (what it said may end in answers on offer — "▸ answer" lines: buttons on the card)
      // (its report at the end of a round isn't a question to you — the review step is where you approve; no box for it)
      if (panel.said && state === "In Arbeit" && !endsOnQuestion(panel.said)) delete panel.said;
      if (panel.said) {
        const q = splitOptions(panel.said);
        panel.said = q.question;
        if (q.options.length && !panel.options) panel.options = q.options;
      }
    }
    // A model this AI doesn't have (left from the AI you had before): the worker goes on with its default — at once, once.
    if (run && panel.worker && !modelFits(panel.worker.provider, panel.worker.model ?? "")) {
      panel.worker = { ...panel.worker, model: null };
      if (run.status === "running" || run.status === "queued") {
        (await import("@/lib/work/store")).updateRun(run.id, { model: null });
        if (run.provider === "claude" && run.status === "running") await (await import("@/lib/work/live-actions")).liveDo(run.id, { do: "model", model: "default" }).catch(() => undefined);
      }
    }
    if (panel.worker?.provider === "claude") {
      const chosen = modelFor("claude", jobModel(r.id) ?? "");
      panel.worker = { ...panel.worker, models: claudeModels(t).filter((m) => m.value).map((m) => ({ value: m.value, label: m.label.split(" — ")[0] })), chosen: modelFits("claude", chosen) ? chosen : "" };
    }
    if (panel.worker?.provider === "copilot") {
      const models = panel.worker.models ?? (await (await import("@/plugins/copilot-cli/cli")).copilotModels()).map((m) => ({ value: m, label: copilotModelName(m) }));
      if (models.length) panel.worker = { ...panel.worker, models, chosen: jobModel(r.id) ?? "", auto: panel.worker.auto ?? jobAuto(r.id) ?? !!board?.schema.agents?.autopilot };
    }
    // A team: the checkers' reports (each as it stands — the one at it now marked), the test guide, the rounds.
    if (gates.length && rowDb) {
      const g = gateIn(state) ?? (state === "Rückfrage" ? gateIn(backColumn(rowDb, r.cells)) : null);
      if (g) panel.recheck = g.gate.name;
    }
    if (gates.length) {
      const verdicts = verdictsOf(r.cells[JOB.verdicts]);
      const checks = checksOf(r.cells[JOB.checks]);
      const reports = gates.flatMap((g) => {
        const text = String(r.cells[reportProp(g.id)] ?? "").trim();
        // (no verdict that counts now — cleared by a later round or a change from the chat: the last one it gave, as an earlier one; before the
        // Prüfverlauf was kept, what its report says)
        const last = checks.filter((c) => c.gate === g.id).at(-1);
        const said = verdictOf(text);
        const was = verdicts[g.id] ? null : last ? { verdict: last.verdict, at: last.at, ...(last.commit ? { commit: last.commit } : {}) } : said === "pass" || said === "changes" ? { verdict: said } : null;
        return text || state === g.name ? [{ name: g.name, text, ...(verdicts[g.id] ? { verdict: verdicts[g.id] } : {}), ...(was ? { was } : {}), now: state === g.name, ...(text && oldReport(state, gates.map((x) => x.name), g.name) ? { stale: true } : {}) }] : [];
      });
      const howto = String(r.cells[JOB.howto] ?? "").trim();
      const notes = String(r.cells[JOB.notes] ?? "").trim();
      const rounds = Number(r.cells[JOB.rounds]) || 0;
      const v = String(r.cells[JOB.verdict] ?? "").trim();
      const howtoOutdated = !!howto && (state === "In Arbeit" || reports.some((x) => x.now || x.stale || x.was));
      if (reports.length || howto || checks.length) panel.team = { reports, ...(howtoOutdated ? { howtoOutdated } : {}), ...(gates.length ? { lastGate: gates[gates.length - 1].name } : {}), ...(checks.length ? { checks } : {}), ...(howto ? { howto } : {}), ...(notes ? { notes } : {}), ...(rounds ? { rounds } : {}), ...(v.startsWith("⚠") ? { note: v.replace(/^⚠\s*/, "") } : {}) };
    }
    if (todo) panel.delivery = { todoId: todo.id, ref: todo.ref, text: todo.text, delivers: todo.ops.some((o) => o.type === "git-push" || o.type === "git-merge-main" || o.type === "gitlab-open-mr" || o.type === "gitlab-merge"), ops: todo.ops.map((o, at) => ({ at, type: o.type, label: opLabel(o) })), status: todo.status as "open" | "done" | "dismissed", note: todo.note ?? null };
    // (with a team the branch is the implementer's — a checker only looks at it)
    const implId = gates.length ? runOf(r.cells[JOB.implRun]) : null;
    const workRun = (implId ? implRuns.get(r.id) : undefined) ?? run;
    // (a delivery todo may carry the steps of several branches — an earlier one, and the one the work went on on: each step says its branch,
    // and which is the job's branch now)
    if (panel.delivery) {
      const branchOf = (at: number) => {
        const o = todo?.ops[at];
        return o?.type === "git-push" ? o.branch : o?.type === "gitlab-open-mr" ? o.source : o?.type === "gitlab-merge" || o?.type === "git-merge-main" ? ((o as { branch?: string; source?: string }).branch ?? (o as { source?: string }).source ?? null) : null;
      };
      panel.delivery = { ...panel.delivery, ops: panel.delivery.ops.map((o) => ({ ...o, branch: branchOf(o.at) ?? undefined })), ...(workRun?.branch ? { current: workRun.branch } : {}) };
    }
    if (review) {
      const jr = await import("./job-review");
      const at = todo?.status === "open" ? todo.ops.findIndex((o) => o.type === "mr-report") : -1;
      const op = at >= 0 ? (todo!.ops[at] as Extract<(typeof todo.ops)[number], { type: "mr-report" }>) : undefined;
      panel.review = {
        host: review.host,
        ref: jr.reviewRef(review),
        url: review.url,
        title: review.title,
        author: review.author ?? null,
        source: review.source ?? null,
        target: review.target ?? null,
        sha: review.sha ?? null,
        approvedBy: review.approvedBy ?? [],
        skipped: gates.filter((g) => (review.skipped ?? []).includes(g.id)).map((g) => g.name),
        folder: review.folder ?? null,
        ticket: jr.reviewTicket(review),
        shots: shots.latestShots(r.id).map((p) => nodePath.basename(p)),
        ...(review.posted ? { posted: review.posted } : {}),
        ...(postingOf(r.id) && postingOf(r.id)!.state !== "done" ? { posting: { state: postingOf(r.id)!.state as "running" | "error", error: postingOf(r.id)!.error } } : {}),
        ...(op && todo ? { draft: { body: op.body, edited: !!op.edited, at, todoId: todo.id, shots: shots.latestShots(r.id).map((p) => nodePath.basename(p)), removed: op.removed ?? [] } } : {}),
      };
      // (a review in a stage after it — Testing …: its ticket's Jira draft and screenshots, as an implementer's job has them; merged, or it
      // wouldn't be there)
      const ticket = afterReview ? jr.reviewTicket(review) : "";
      if (ticket) {
        const report = todo?.status === "open" ? todo.ops.find((o): o is Extract<typeof o, { type: "jira-report" }> => o.type === "jira-report") : undefined;
        panel.jira = { ticket, url: getJiraTicket(ticket)?.url ?? null, shots: shots.latestShots(r.id).map((p) => nodePath.basename(p)), merged: state !== "Zur Prüfung", reported: await shots.jiraReportState(ticket), ...(report ? { draft: { body: report.body, edited: !!report.edited }, removed: report.removed ?? [] } : {}), ...postingNow(r.id) };
      }
    }
    if (workRun && state && !review && (SHOWS_WORK.includes(state) || afterReview || gateIn(state))) {
      const run = workRun;
      const ticket = run.ticket?.trim().toUpperCase();
      const list = ticket ? (extrasOf[ticket]?.todos ?? []) : [];
      if (ticket && (list.length || afterReview)) {
        panel.ticket = ticket;
        panel.todos = list;
      }
      if (ticket) {
        const drafts = openTodos.find((x) => x.source === REPLY_DRAFTS_SOURCE && (x.ticket === ticket || x.alsoTickets.includes(ticket)));
        const items = (drafts?.ops ?? []).flatMap((o, at) => (o.type === "gitlab-reply" ? [{ at, note: o.note, ref: o.note, body: o.body }] : []));
        if (drafts && items.length) panel.replyDrafts = { todoId: drafts.id, items };
      }
      const push = todo?.ops.find((o) => o.type === "git-push");
      const mrOp = todo?.ops.find((o) => o.type === "gitlab-open-mr");
      const project = (mrOp && mrOp.type === "gitlab-open-mr" ? mrOp.project : "") || listRepos().find((x) => x.path === run.repo)?.gitlabProject || "";
      mrs ??= listGitlabItems({ kind: "mr", limit: 500 });
      const links = jobLinks({
        baseUrl: (gitlabBase ??= getGitlabSettings().baseUrl ?? ""),
        project,
        local: run.branch ?? "",
        remote: push && push.type === "git-push" ? push.remote : mrOp && mrOp.type === "gitlab-open-mr" ? mrOp.source : "",
        // (Run actions are taken off the todo: a merge request left without its push means the push is done.)
        pushed: todo?.status === "done" || (!!mrOp && !push),
        ticket: run.ticket,
        mrs: mrs.filter((m) => !project || m.project === project),
      });
      if (links.branch || links.mr) panel.links = links;
      const mrIid = Number(/(\d+)$/.exec(links.mr?.label ?? "")?.[1]);
      if (project && mrIid && !/closed/i.test(links.mr?.state ?? "")) panel.mrPipeline = { host: "gitlab", project, iid: mrIid, merged: /merged/i.test(links.mr?.state ?? "") };
      // (to the Jira ticket: once the work is checked — its screenshots, and whether the merge request is merged)
      if (ticket && afterReview) {
        const report = todo?.status === "open" ? todo.ops.find((o): o is Extract<typeof o, { type: "jira-report" }> => o.type === "jira-report") : undefined;
        panel.jira = { ticket, url: getJiraTicket(ticket)?.url ?? null, shots: shots.latestShots(r.id).map((p) => nodePath.basename(p)), merged: /merged/i.test(links.mr?.state ?? ""), reported: await shots.jiraReportState(ticket), ...(report ? { draft: { body: report.body, edited: !!report.edited }, removed: report.removed ?? [] } : {}), ...postingNow(r.id) };
      }
      // (what isn't committed where its branch is: not delivered — the push waits, the card says so)
      const cwd = afterReview && run.cwd && folderThere(run.cwd) ? run.cwd : null;
      if (cwd && todo?.status === "open")
        gitWork.push(
          gitReads.uncommittedFilesAsync(cwd).then((dirty) => {
            if (dirty.length) (panel.uncommitted = dirty.slice(0, 20)), (out[r.id] = panel);
          }),
        );
      if (cwd) {
        // (the branch the delivery is for — the run's own may be an older one: the delivery's steps and the merge request say which)
        const ofTodo = todo?.ops.flatMap((o) => (o.type === "git-push" ? [o.remote] : o.type === "gitlab-open-mr" || o.type === "gitlab-merge" ? [o.source] : []))[0];
        // (the names it may go by: the merge request's own branch first — a worker that renamed its branch after Zeff proposed the delivery
        // pushed it under the new name, and the old one is on no remote: the card said "not on GitLab yet" beside the open merge request)
        const names = [links.mr ? links.branch?.name : null, ofTodo, workRun?.branch, run.branch].map((b) => b ?? "");
        gitWork.push(
          (async () => {
            const found = await gitReads.pushedUnder(cwd, names);
            const branch = found?.branch ?? "";
            const push = found?.state ?? null;
            const head = await gitReads.headCommitAsync(cwd, branch);
            if (head) panel.head = head;
            if (branch && push) panel.git = { branch, ...push };
            if (head || push) out[r.id] = panel;
          })(),
        );
      }
    }
    // (a comment on its ticket asking for more: offered — the job back into implementation)
    const requests = await jobRequests(r.id);
    if (requests.length) panel.requests = requests;
    // (comments on its merge request, not handed to its agent yet — not while the agent is at it, nor before a merge request can be there)
    if (state && !["Eingang", "Planung", "Plan prüfen", "Ready", "Fertig"].includes(state) && !(state === "In Arbeit" && run && (run.status === "queued" || run.status === "running"))) {
      const fb = await (await import("./mr-feedback")).openFeedback(r.id, { cells: r.cells }).catch(() => []);
      if (fb.length) panel.mrFeedback = { n: fb.length, by: [...new Set(fb.map((x) => x.by))], text: fb.map((x) => `${x.by}: ${x.text.replace(/\s+/g, " ").slice(0, 200)}`).join("\n") };
    }
    const rework = reworkOf(r.id);
    if (rework) panel.stale = { oldMr: rework.oldMr };
    if (panel.review || panel.stale || panel.after ||panel.jiraMove || panel.jiraAt || panel.requests || panel.mrFeedback || panel.uncommitted || panel.question || panel.delivery || panel.todos || panel.links || panel.plan !== undefined || panel.planSteps || panel.activity || panel.team || panel.recheck || panel.worker || panel.waiting || panel.permission || panel.said || panel.replyDrafts || panel.suggested) out[r.id] = panel;
  }
  await Promise.all(gitWork);
  return out;
}

/** The jobs that wait for you: ones with a question (Rückfrage) and ones to check (Zur Prüfung), in every jobs database. */
export function jobsNeedingYou(): { dbId: number; rowId: number; title: string; state: "Rückfrage" | "Zur Prüfung" }[] {
  let ids: { id: number }[] = [];
  try {
    ids = getSqlite().prepare("select id from ws_pages where kind = 'database' and archived_at is null").all() as { id: number }[];
  } catch {
    return []; // (no Workspace tables yet: no jobs)
  }
  const dbs = ids.filter((x) => getDatabase(x.id)?.schema.jobs);
  const out: { dbId: number; rowId: number; title: string; state: "Rückfrage" | "Zur Prüfung" }[] = [];
  for (const { id: dbId } of dbs)
    for (const r of rawRows(dbId)) {
      const state = stateOf(r.id);
      if (state === "Rückfrage" || state === "Zur Prüfung") out.push({ dbId, rowId: r.id, title: r.title, state: state as "Rückfrage" | "Zur Prüfung" });
    }
  return out;
}

/** The state a job row is in (by name; none: not set). */
export function stateOf(rowId: number): JobState | undefined {
  const row = getPage(rowId);
  if (!row?.dbId) return undefined;
  return stateIn(row.props, getDatabase(row.dbId)?.schema);
}
/** A job's state from its cells and its board's schema, both in hand (a board's rows: read once, not again per row). */
export function stateIn(cells: Record<string, unknown>, schema: DbSchema | null | undefined): JobState | undefined {
  const id = cells[JOB.status];
  return schema?.properties.find((p) => p.id === JOB.status)?.options?.find((o) => o.id === id)?.name as JobState | undefined;
}

/**
 * The worker a job row is held by: its run ("W-104") while that is queued or running — none when the row isn't a job's, or
 * its run is over. While it is, the job's status is Zeff's to move (settleJobs, when the run ends), not an agent's.
 */
export async function jobHeldBy(rowId: number): Promise<string | null> {
  const row = getPage(rowId);
  if (!row?.dbId || !getDatabase(row.dbId)?.schema.jobs) return null;
  const runId = runOf(row.props[JOB.run]);
  if (!runId) return null;
  const { getRun } = await import("@/lib/work/store");
  const status = getRun(runId)?.status;
  return status === "queued" || status === "running" ? `W-${runId}` : null;
}

/**
 * What happens to a job, in the server's log (data/logs): "[jobs] #6843 “title” → In Arbeit (W-90)". Every start, settle, failure
 * and back-off says so — with the reason — so a job that went wrong can be followed there.
 */
export function jobLog(rowId: number, message: string, error?: unknown): void {
  const title = getPage(rowId)?.title ?? "?";
  const line = `[jobs] #${rowId} “${title.slice(0, 60)}” ${message}`;
  if (error === undefined) console.log(line);
  else console.error(line, error instanceof Error ? (error.stack ?? error.message) : error);
  // (and in the activity of the job — and of the ticket it was sent from: what the agents did with it, there to read)
  void (async () => {
    const { logEvent } = await import("./activity");
    const text = `🤖 ${message}${error !== undefined ? ` — ${error instanceof Error ? error.message : String(error)}` : ""}`;
    logEvent(rowId, text);
    const src = (await import("./links")).linkOf(rowId)?.source;
    if (src) logEvent(src, `🤖 ${getPage(rowId) ? `${getDatabase(getPage(rowId)!.dbId ?? 0)?.page.title ?? "Agents"}: ` : ""}${text.slice(3)}`);
  })().catch(() => undefined);
}

/** Another taker (a second server process, a double click) is starting this job right now. */
export class JobBusy extends Error {
  constructor(rowId: number) {
    super(`Job #${rowId} is being started by someone else right now.`);
    this.name = "JobBusy";
  }
}

/**
 * Who starts a job: the one whose claim is in the database (a row per job, shared by every process of Zeff). A claim older than five
 * minutes is a crashed taker's and is taken over.
 */
function claim(rowId: number): boolean {
  const d = claims();
  const now = Date.now();
  d.prepare("delete from ws_job_claims where row_id = ? and at < ?").run(rowId, now - 5 * 60_000);
  return d.prepare("insert or ignore into ws_job_claims (row_id, at) values (?, ?)").run(rowId, now).changes === 1;
}
const release = (rowId: number) => void getSqlite().prepare("delete from ws_job_claims where row_id = ?").run(rowId);
const claimsMade = new WeakSet<object>();
function claims() {
  const d = getSqlite();
  if (!claimsMade.has(d)) {
    d.exec("create table if not exists ws_job_claims (row_id integer primary key, at integer not null)");
    claimsMade.add(d);
  }
  return d;
}
/** A job someone is starting right now (its claim is held): its old worker may be stopped already, its new one not in its row yet. */
function startingNow(rowId: number): boolean {
  claims();
  return !!cachedStatement("select 1 from ws_job_claims where row_id = ? and at >= ?").get(rowId, Date.now() - 5 * 60_000);
}

/** A job that couldn't be started: failed, with the reason in its result (and in the log). */
function failJob(rowId: number, why: string, error?: unknown): void {
  setCell(rowId, JOB.result, `⚠ ${why}`);
  setState(rowId, "Fehlgeschlagen");
  jobLog(rowId, `→ Fehlgeschlagen: ${why}`, error);
}

export function setState(rowId: number, name: JobState): void {
  const row = getPage(rowId);
  const id = row?.dbId ? stateId(row.dbId, name) : undefined;
  if (id) setCell(rowId, JOB.status, id);
}

/** A job waiting in "Eingang". `by`: what made it (a rule's name …); `text`: the record's own text, kept on the job's page. */
export function addJob(dbId: number, v: { title: string; instruction: string; by?: string; text?: string }): number {
  const inbox = stateId(dbId, "Eingang");
  return addRow(dbId, { title: v.title.slice(0, 300), cells: { [JOB.instruction]: v.instruction, ...(v.by ? { [JOB.by]: v.by } : {}), ...(inbox ? { [JOB.status]: inbox } : {}) } });
}

// ---------------------------------------------------------------------------
// Starting a job, and taking what comes back
// ---------------------------------------------------------------------------

/** What a job needs from Zeff's worker system (injected in tests). */
export type JobDeps = {
  /** A todo for the job (the worker's handle on it) — its id. */
  addTodo: (v: { ticket: string; text: string }) => { id: number };
  /** The todo handed to a worker with this instruction — its run's id. */
  dispatch: (todoId: number, v: { instruction: string; /** Go on in this run's session (its folder, branch and everything it knows) instead of starting from scratch. */ continueRun?: number; /** No permission prompts (the board's agents on auto). */ autopilot?: boolean; /** Only reads (the planning step, a checker): no file written, nothing committed. */ readOnly?: boolean; /** With readOnly: may check out branches and install packages to try the thing (a checker). */ setup?: boolean; /** Work in this folder as it is (a team's checker: the implementer's worktree, its branch). */ folder?: string; /** This AI (a team agent's own). */ provider?: "copilot" | "claude" | "codex"; /** The model chosen on the job (job-model.ts). */ model?: string; /** One instruction from the chat: the brief without the ticket's other open todos. */ lean?: boolean; /** Tools the user approved after they were blocked: handed to the CLI so it doesn't refuse them again. */ approvedTools?: string[]; /** In this repo (its path) whatever the ticket says — on `branch` itself when given, else on a new branch from its default (a review's merge request: no implementer's folder to go on in). */ repo?: string; branch?: string }) => { id: number };
  /** A run as it stands. */
  run: (id: number) => { status: string; todoId: number; summary: string | null; error: string | null; result: string | null; cwd?: string | null; branch?: string | null; repo?: string | null } | undefined;
  /** The todo not needed any more. */
  closeTodo: (todoId: number) => void;
  /** A run stopped (its session ended). */
  cancel?: (runId: number) => void;
  /** The earlier worker of a job: its todo, and whether its session can be gone on in (finished well, its folder still there). */
  previous?: (runId: number) => { todoId: number; canContinue: boolean; provider?: string } | undefined;
  /** The AI a new worker on this ticket gets. */
  nextProvider?: (ticket: string) => string;
  /** Whether this AI can take a worker here (its CLI installed) — none: any can. */
  available?: (provider: string) => boolean;
  /** What the worker on this todo asked (todo_needs_input) and still waits for — none: it isn't waiting. */
  asking?: (todoId: number) => string | null;
  /** A live session that waits for you: `permission` it asks first, or what it said when its turn ended (`said`). None: it works, or there is none. */
  waiting?: (runId: number) => Promise<{ permission?: string; said?: string } | null>;
  /** The question answered: the todo no longer waits. */
  answered?: (todoId: number) => void;
  /** An answer into the worker's running session — false: there is none to answer into (the worker ended). */
  message?: (runId: number, text: string) => Promise<boolean | void>;
  /** The newest run on a todo by a worker (not Zeff's own actions) — a session gone on from the Code tab is one more run on the same todo. */
  newestRun?: (todoId: number) => { id: number; status: string } | undefined;
  /** The delivery for a finished run with commits (push the branch, open the merge request) as a todo with those actions — none: nothing to deliver. */
  propose?: (runId: number) => Promise<{ todoId: number; text: string } | null> | { todoId: number; text: string } | null;
};

let override: JobDeps | undefined;
/** The worker system the jobs use (a test's, else the real one). */
export const jobDeps = async (): Promise<JobDeps> => override ?? (await realDeps());
/** Tests: the worker system replaced (none: the real one). */
export function useJobDeps(deps: JobDeps | undefined): void {
  override = deps;
}

async function realDeps(): Promise<JobDeps> {
  if (override) return override;
  const [{ addManualTodo, setTodoStatus, getTodo, setTodoNeedsInput, deliveryTodo }, runner, { getRun, runsForTodos }, { providerAvailable }] = await Promise.all([import("@/lib/todos/store"), import("@/lib/work/runner"), import("@/lib/work/store"), import("@/plugins/state")]);
  return {
    // (its own todo, always: one merged into an open todo of yours that reads alike was closed with the run — yours with it)
    addTodo: (v) => addManualTodo(v, { own: true }),
    dispatch: (todoId, v) => runner.dispatchTodo(todoId, { instruction: v.instruction, ...(v.lean ? { lean: true } : {}), ...(v.continueRun ? { continueRun: v.continueRun } : {}), ...(v.folder ? { repoPath: v.folder, workspace: "checkout" as const } : v.repo ? { repoPath: v.repo, ...(v.branch ? { branch: v.branch, workspace: "branch" as const } : { workspace: "worktree" as const }) } : {}), ...(v.provider ? { provider: v.provider } : {}), ...(v.approvedTools?.length ? { approvedTools: v.approvedTools } : {}), ...(v.autopilot || v.readOnly || v.model ? { session: { ...(v.model ? { model: v.model } : {}), ...(v.autopilot ? { permissionMode: "autopilot" } : {}), ...(v.readOnly ? { readOnly: true } : {}), ...(v.setup ? { setup: true } : {}) } } : {}) }),
    run: (id) => getRun(id),
    newestRun: (todoId) => {
      const r = runsForTodos([todoId]).get(todoId)?.find((x) => x.provider !== "zeff");
      return r ? { id: r.id, status: r.status } : undefined;
    },
    nextProvider: (ticket) => runner.nextWorkerProvider(ticket),
    available: (provider) => providerAvailable(provider),
    previous: (runId) => {
      const r = getRun(runId);
      return r ? { todoId: r.todoId, provider: r.provider, canContinue: r.status === "done" && !!r.sessionId && !!r.cwd && fs.existsSync(r.cwd) } : undefined;
    },
    closeTodo: (id) => void setTodoStatus(id, "dismissed"),
    cancel: (id) => runner.cancelRun(id),
    asking: (todoId) => getTodo(todoId)?.needsInput ?? null,
    answered: (todoId) => setTodoNeedsInput(todoId, null),
    waiting: sessionAsks,
    message: async (runId, text) => {
      if (getRun(runId)?.status !== "running") return false;
      // (it counts now: a Copilot worker in the middle of a turn is stopped for it)
      await runner.messageRunningSession(runId, text, { now: true });
      return true;
    },
    propose: async (runId) => {
      const run = getRun(runId);
      const plan = run ? await runner.deliveryPlan(run) : null;
      if (!run || !plan) return null;
      const { todo } = deliveryTodo({ ticket: run.ticket, text: plan.text, runId: run.id, branch: plan.local, ops: plan.ops });
      return { todoId: todo.id, text: todo.text };
    },
  };
}

/** Whether a worker named in a job's row is still at it (queued or running). */
export function liveRun(text: unknown, get: (id: number) => { status: string } | undefined): boolean {
  const id = runOf(text);
  if (!id) return false;
  const run = get(id);
  return !!run && (run.status === "queued" || run.status === "running");
}

export const runOf = (text: unknown): number | null => {
  const m = /^W-(\d+)$/.exec(String(text ?? "").trim());
  return m ? Number(m[1]) : null;
};

/** The ticket a job was sent from (its link): the key, and what the source row says — for the worker. */
export async function linkedTicket(rowId: number): Promise<{ key: string; lines: string[] }> {
  const { linkOf } = await import("./links");
  const { rowKey } = await import("./collections");
  const { docToMarkdown } = await import("./doc");
  const l = linkOf(rowId);
  const src = l ? getPage(l.source) : null;
  const sd = src?.dbId ? getDatabase(src.dbId) : null;
  if (!l || !src || !sd) return { key: "", lines: [] };
  const key = rowKey({ id: src.id, cells: src.props } as never) ?? "";
  const fields = sd.schema.properties
    .filter((p) => !["srcref", "srcedited", "srcurl", "ticketkey", "noteref"].includes(p.id))
    .map((p) => [p.name, cellText(p, src.props[p.id])] as const)
    .filter(([, v]) => v);
  const text = docToMarkdown(src.content).trim();
  return {
    key,
    lines: ["", "### Verknüpftes Ticket", `Aus „${l.sourceDb}“: **${src.title}**${key ? ` (${key})` : ""}`, ...fields.map(([k, v]) => `- ${k}: ${v}`), ...(text ? ["", text] : []), ...(key ? ["", `Mehr zum Ticket: todo_context und search_context mit dem Schlüssel ${key}.`] : [])],
  };
}

/** The key of the ticket a job was sent from ("": none) — linkedTicket without the ticket's text. */
async function linkedTicketKey(rowId: number): Promise<string> {
  const l = (await import("./links")).linkOf(rowId);
  const src = l ? pageHeads([l.source]).get(l.source) : undefined;
  if (!src?.dbId || !getDatabase(src.dbId)) return "";
  return (await import("./collections")).rowKey({ id: src.id, cells: src.props } as never) ?? "";
}

/**
 * What a worker is told for a round from the job's chat (your instruction, feedback sent back, new requests taken): that instruction is the
 * task — the job around it in a few lines, without the plan, the earlier rounds' reports and the ticket's todo list the first round worked
 * through (they made the brief ten times as long and buried the instruction).
 */
export async function leanJobInstruction(rowId: number, said: string): Promise<string> {
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error("Not a row.");
  const ticket = await linkedTicket(rowId);
  const result = String(row.props[JOB.result] ?? "").trim();
  return [
    said.trim(),
    "",
    `### Der Auftrag dazu — Datenbank-Zeile ${rowId}: **${row.title}**${ticket.key ? ` (${ticket.key})` : ""}`,
    `Mehr zum Ticket nur bei Bedarf: todo_context und search_context${ticket.key ? ` mit dem Schlüssel ${ticket.key}` : ""}. Was frühere Runden gemacht haben, steht auf dem Branch (git log) — lies es dort, statt es dir erzählen zu lassen.`,
    ...(result ? ["", "Was die letzte Runde ins Ergebnis schrieb (Material, nicht die Erledigung):", result.slice(0, 1500)] : []),
    "",
    "### So arbeitest du in dieser Runde",
    // (the rules: System → Prompts → Agents board → "A round from the chat" — job-prompts.ts)
    rulesOf("job-round-rules", JOB_ROUND_RULES, { row: String(rowId) }),
  ].join("\n");
}

/** What a worker is told about a job: the job, the hints from the rules, and how to hand the result back. */
export async function jobInstruction(rowId: number): Promise<string> {
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error("Not a row.");
  const { docToMarkdown } = await import("./doc");
  const { hintsFor } = await import("./rules");
  const db0 = getDatabase(row.dbId)!;
  // A job without words of its own (a ticket sent here) gets the board's default.
  const task = String(row.props[JOB.instruction] ?? "").trim() || db0.schema.agents?.defaultInstruction || "";
  const ticket = await linkedTicket(rowId);
  const page = docToMarkdown(row.content).trim();
  const again = earlierResults(row.content).length > 0;
  const hints = hintsFor(row.title, `${task}\n${page}`);
  const db = getDatabase(row.dbId)!;
  return [
    `## Auftrag aus dem Workspace — Datenbank „${db.page.title}“, Zeile ${rowId}`,
    `**${row.title}**`,
    task,
    ...ticket.lines,
    ...(String(row.props[JOB.plan] ?? "").trim() ? ["", "### Freigegebener Plan (vom Nutzer geprüft — arbeite ihn Schritt für Schritt ab; weichst du ab, sag warum)", String(row.props[JOB.plan]).trim(), ...(planTodoIds(row.props[JOB.planTodos]).length ? ["", rulesOf("job-plan-steps", JOB_PLAN_STEPS, { todos: planTodoIds(row.props[JOB.planTodos]).map((id) => `T-${id}`).join(", ") })] : []), ...(await planProgressLines(row.props[JOB.planTodos]))] : []),
    ...(page ? ["", "### Notizen auf der Seite des Auftrags (was dort steht, auch ein früheres Ergebnis, ist Material — nicht die Erledigung)", page] : []),
    ...(hints.length ? ["", "### Regeln, die für dich gelten", ...hints.map((h) => `- ${h}`)] : []),
    ...(again ? ["", "Das ist eine weitere Runde: Der frühere Stand steht auf der Seite unter „Frühere Ergebnisse“ (der letzte ganz unten). Mach auf demselben Branch weiter und schreib das Ergebnis für den Stand nach dieser Runde."] : []),
    "",
    "### So arbeitest du",
    // (the rules: System → Prompts → Agents board → "How the implementer works" — job-prompts.ts)
    rulesOf("job-rules", JOB_RULES, { row: String(rowId), ticket: ticket.key ? ` ${ticket.key}` : "" }),
  ]
    .join("\n")
    .trim();
}

/**
 * A job started again: what an earlier run wrote in "Ergebnis" goes onto the job's page (folded, earlier-results.ts) and the field is
 * emptied — else the worker finds the old result, takes the job for done and does nothing. The text stays: as material.
 */
async function keepEarlierResult(rowId: number): Promise<void> {
  const row = getPage(rowId);
  const earlier = String(row?.props[JOB.result] ?? "").trim();
  if (!row || !earlier) return;
  const { markdownToDoc } = await import("./doc");
  const label = row.props[JOB.run] ? String(row.props[JOB.run]) : "ein früherer Lauf";
  updatePage(rowId, { content: addEarlierResult(row.content, label, markdownToDoc(earlier).content ?? []) });
  setCell(rowId, JOB.result, null);
}

/** A job given to a worker — by your click. Waiting (or failed) jobs only; the job goes "In Arbeit", the worker's ref on it. */
export async function dispatchJob(rowId: number, deps?: JobDeps, opts: { extra?: string; answering?: boolean; /** A team's checker sent it back (from its column). */ back?: boolean; /** Your instruction from the job's chat: taken whatever column it rests in, never planned first. */ chat?: boolean; /** The checkers' verdicts kept (a round only the last checker checks). */ keepVerdicts?: boolean } = {}): Promise<{ run: number; todo: number }> {
  const row = getPage(rowId);
  const db = row?.dbId ? getDatabase(row.dbId) : null;
  if (!row || !db?.schema.jobs) throw new Error("This isn't a job of a jobs database.");
  if (!claim(rowId)) {
    jobLog(rowId, "is being started by another taker — left to it");
    throw new JobBusy(rowId);
  }
  try {
    // (Checked under the claim: the one who was first has moved the job on by now.)
    const state = stateOf(rowId);
    const unplanned = state === "Planung" && !liveRun(row.props[JOB.run], (deps ?? override)?.run ?? (await import("@/lib/work/store")).getRun);
    // (or moved into "In Arbeit" by you after a checker's findings, no one at work: the implementer takes them — findingsToImplementer)
    const sentBack = !!opts.back && (!!gateOf(row.dbId!, state, row.props) || state === "Rückfrage" || (state === "In Arbeit" && !liveRun(row.props[JOB.run], (deps ?? override)?.run ?? (await import("@/lib/work/store")).getRun)));
    if (state && !STARTABLE.includes(state) && !unplanned && !sentBack && !(opts.answering && state === "Rückfrage") && !(opts.chat && !liveRun(row.props[JOB.run], (deps ?? override)?.run ?? (await import("@/lib/work/store")).getRun))) throw new Error(`The job is “${state}” — only waiting or failed jobs are started.`);
    const d = deps ?? (await realDeps());
    await keepEarlierResult(rowId);
    // The planning step: no plan yet — the agent plans first (nothing changed, the plan into the row); with a plan (approved): the work.
    // (a round sent back by a checker is work, never planning — a job from before the planning step has no plan)
    const planning = !!db.schema.agents?.planning && !String(row.props[JOB.plan] ?? "").trim() && !opts.answering && !opts.back && !opts.chat;
    // (the planning instruction last: a note on the plan above it is about the plan — it never makes the planner implement)
    const team = teamOf(row.dbId!);
    const implementer = team && !planning ? team[0] : null;
    // (the step's AI and model: the planner's, the implementer's — or the board's worker's without a team)
    const stepAi = planning ? db.schema.agents?.plan : (implementer ?? (team ? undefined : db.schema.agents?.work));
    // (a round from the chat: its instruction first and the job in a few lines — not the whole job again)
    const lean = !!opts.chat && !planning && !!opts.extra?.trim();
    const instruction = lean
      ? [await leanJobInstruction(rowId, opts.extra!), implementer?.instruction ? `### Deine Rolle im Team\n${implementer.instruction}` : ""].filter(Boolean).join("\n\n")
      : [await jobInstruction(rowId), implementer?.instruction ? `### Deine Rolle im Team\n${implementer.instruction}` : "", opts.extra, planning ? PLAN_INSTRUCTION(rowId) : ""].filter(Boolean).join("\n\n");
    // A job that had a worker goes on in ITS session — same todo, same worktree and branch (the one the merge request is from), all it knew —
    // not in a new worktree on a new branch next to it. (With a team: the implementer's — not a checker's.)
    const earlierId = (team ? runOf(row.props[JOB.implRun]) : null) ?? runOf(row.props[JOB.run]);
    const earlier = earlierId && !planning ? d.previous?.(earlierId) : undefined;
    // (you switched the AI since: its session stays with the old one — the new AI takes over in the same folder, with the handover)
    const wanted = earlier?.provider && d.nextProvider ? (stepAi?.provider ?? d.nextProvider((await linkedTicket(rowId)).key)) : undefined;
    const goOn = earlier?.canContinue && (!wanted || wanted === earlier.provider) ? earlier : undefined;
    // Its session can't be gone on in (Copilot keeps none; its folder is there): the new worker works in the earlier one's folder, on its
    // branch, with what is there — committed or not — never in a fresh worktree on a new branch without the work of the round before.
    const earlierRun = earlierId && !planning && !goOn ? d.run(earlierId) : undefined;
    const folder =
      earlierRun?.repo && earlierRun.branch && earlierRun.cwd && fs.existsSync(/*turbopackIgnore: true*/ earlierRun.cwd) && !/[\\/]work[\\/]scratch[\\/]?$/i.test(earlierRun.cwd) ? earlierRun.cwd : undefined;
    const told = folder
      ? `${instruction}\n\n### Wo du weitermachst\nDu arbeitest im Ordner der letzten Runde (${folder}) auf ihrem Branch ${earlierRun!.branch}. Dort ist die bisherige Arbeit — auch was noch nicht committet ist. Bleib auf diesem Branch, leg keinen neuen an und wechsle ihn nicht; schau dir zuerst mit git status und git diff an, was schon da ist.`
      : instruction;
    // A new session knows nothing of the round before: what that one touched and ran, from its log.
    const handover = !goOn && !planning && earlierId ? (await import("./worker-activity")).handoverOf(await recentActivity(earlierId, 200, 200_000)) : "";
    const todo = goOn ? { id: goOn.todoId } : d.addTodo({ ticket: (await linkedTicket(rowId)).key, text: row.title });
    // (a review's merge request worked on — its feedback taken: in its repo, on its branch while it is open, else on a new one from main)
    const rv = !goOn && !folder && !planning ? reviewOf(row.props) : null;
    const rvRepo = rv ? await (await import("./job-review")).reviewRepoPath(rv).catch(() => null) : null;
    const rvOpen = rv && rvRepo ? !(await (await import("./mr-rework")).mergedMrOf(rowId)) : false;
    const run = d.dispatch(todo.id, { instruction: handover ? `${told}\n\n### Übergabe aus der letzten Runde (W-${earlierId})\n${handover}` : told, ...(lean ? { lean: true } : {}),...(goOn ? { continueRun: earlierId! } : {}), ...(folder ? { folder } : rvRepo ? { repo: rvRepo, ...(rvOpen && rv?.source ? { branch: rv.source } : {}) } : {}), ...(db.schema.agents?.autopilot ? { autopilot: true } : {}), ...(planning ? { readOnly: true } : {}), ...(stepAi?.provider && !goOn ? { provider: stepAi.provider } : {}), ...chosenForStep(rowId, stepAi?.model) });
    setCell(rowId, JOB.run, `W-${run.id}`);
    setCell(rowId, JOB.question, null);
    if (implementer) {
      setCell(rowId, JOB.implRun, `W-${run.id}`);
      setCell(rowId, JOB.stage, "In Arbeit");
      setCell(rowId, JOB.verdict, null);
      // (a fresh start — not a round sent back, not an answer: the checkers' rounds and verdicts start over)
      if (!sentBack && !opts.answering && !opts.keepVerdicts) {
        setCell(rowId, JOB.rounds, null);
        if (row.props[JOB.planRounds] !== undefined) setCell(rowId, JOB.planRounds, null);
        setCell(rowId, JOB.verdicts, null);
        // (a round from the chat — your feedback, a merge request's threads — builds on what was checked: each checker is told the commit
        // it checked last and looks at what changed since, not at the whole branch again; only a start without the chat checks all anew)
        if (!opts.chat) forgetChecked(rowId);
      }
    }
    setState(rowId, planning ? "Planung" : "In Arbeit");
    jobLog(rowId, `→ ${planning ? "Planung" : "In Arbeit"} (worker W-${run.id}, todo T-${todo.id}${goOn ? `, goes on in the session of W-${earlierId}` : ""})`);
    return { run: run.id, todo: todo.id };
  } finally {
    release(rowId);
  }
}

/** A checker's verdict, from what it wrote ("FREIGEGEBEN" / "ÄNDERUNGEN NÖTIG", or the like) — none: it said neither. */
export function verdictOf(text: unknown): "pass" | "changes" | "blocked" | null {
  const s = String(text ?? "").toLowerCase();
  if (!s.trim()) return null;
  const changes = /änderungen\s+nötig|aenderungen\s+noetig|changes\s+(needed|requested|required)|nicht\s+bestanden|abgelehnt|❌\s*urteil|request(ed)?\s+changes|\bfail(ed)?\b/.test(s);
  const pass = /freigegeben|bestanden|approved|\bpass(ed)?\b|\blgtm\b/.test(s);
  // (the field holds one word — a summary may say both: "nicht bestanden" wins over "bestanden")
  // ("blocked" only as the verdict itself — a report may mention blockers on the side)
  const blocked = /(^|urteil[\s:*#]*)\s*(blockiert|blocked)\b/.test(s);
  return changes ? "changes" : blocked ? "blocked" : pass ? "pass" : null;
}

/** One verdict a checker gave, kept for good (the job's "Prüfverlauf"): a new round, a change from the chat, a fresh start clear the verdicts that count now — never this. */
export type CheckEntry = { gate: string; name: string; verdict: "pass" | "changes"; at: string; commit?: string; run?: number; /** Given with your answer to its question. */ answer?: true };

export function checksOf(v: unknown): CheckEntry[] {
  try {
    const o = JSON.parse(String(v ?? "[]")) as unknown;
    return Array.isArray(o) ? (o.filter((x) => x && typeof x === "object" && typeof (x as CheckEntry).gate === "string") as CheckEntry[]) : [];
  } catch {
    return [];
  }
}

/** A checker's verdict: the one that counts now (Urteile) and one more line in the job's Prüfverlauf, with the commit it checked. */
function recordVerdict(rowId: number, gate: TeamAgent, verdict: "pass" | "changes", how: { run?: number | null; answer?: boolean } = {}): void {
  const row = getPage(rowId);
  if (!row) return;
  setCell(rowId, JOB.verdicts, JSON.stringify({ ...verdictsOf(row.props[JOB.verdicts]), [gate.id]: verdict }));
  const commit = lastChecked(rowId, gate.id);
  const entry: CheckEntry = { gate: gate.id, name: gate.name, verdict, at: new Date().toISOString(), ...(commit ? { commit: commit.slice(0, 12) } : {}), ...(how.run ? { run: how.run } : {}), ...(how.answer ? { answer: true as const } : {}) };
  setCell(rowId, JOB.checks, JSON.stringify([...checksOf(getPage(rowId)?.props[JOB.checks]), entry].slice(-60)));
}

const verdictsOf = (v: unknown): Record<string, "pass" | "changes"> => {
  try {
    const o = JSON.parse(String(v ?? "{}")) as unknown;
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, "pass" | "changes">) : {};
  } catch {
    return {};
  }
};

/**
 * The plan's steps (todos on the ticket) with their state now, for a checker: ticked off, reported done but not ticked, dismissed, open —
 * and, when one isn't ticked off, that it judges it itself (a missing one without a reason: changes needed). Nothing when the plan has none.
 */
async function planStepLines(v: unknown): Promise<string[]> {
  const ids = planTodoIds(v);
  if (!ids.length) return [];
  const states = (await import("@/lib/todos/store")).todoStates(ids);
  const lines = stepStateLines(ids, states);
  if (!lines.length) return [];
  const open = ids.some((id) => states.get(id)?.status === "open");
  return ["", "#### Die Schritte des Plans am Ticket (Stand jetzt)", ...lines, ...(open ? ["", rulesOf("checker-plan-steps", CHECKER_PLAN_STEPS)] : [])];
}

/** The plan's steps, one line each with its state: ticked off, dismissed, reported done but not ticked, open. */
function stepStateLines(ids: number[], states: Map<number, { text: string; status: string; reported?: true }>): string[] {
  return ids.flatMap((id) => {
    const td = states.get(id);
    if (!td) return [];
    const mark = td.status === "done" ? "✅ abgehakt" : td.status === "dismissed" ? "➖ verworfen" : td.reported ? "☑️ als erledigt gemeldet, nicht abgehakt" : "⬜ offen";
    return [`- ${mark} — T-${id}: ${td.text}`];
  });
}

/**
 * For the implementer's later rounds (another round from the start, sent back, an answer): the plan's steps with their state and the open
 * ones as its work — so a round you start by a button carries them without a word from you. Nothing in a first round (every step is open:
 * the plan says it) or when the plan has no steps.
 */
async function planProgressLines(v: unknown): Promise<string[]> {
  const ids = planTodoIds(v);
  if (!ids.length) return [];
  const states = (await import("@/lib/todos/store")).todoStates(ids);
  if (![...states.values()].some((s) => s.status !== "open" || s.reported)) return [];
  const open = ids.filter((id) => states.get(id)?.status === "open");
  return ["", "#### Stand der Schritte (jetzt)", ...stepStateLines(ids, states), ...(open.length ? ["", rulesOf("job-plan-progress", JOB_PLAN_PROGRESS, { open: open.map((id) => `T-${id}`).join(", ") })] : [])];
}

/** What a team's checker is told: the job, what the implementer and the checkers before it reported, its role, and how to report back. */
async function stageInstruction(rowId: number, gate: TeamAgent, gates: TeamAgent[], branch: string | null, review?: { brief: string[] } | null): Promise<string> {
  const row = getPage(rowId)!;
  const db = getDatabase(row.dbId!)!;
  const task = String(row.props[JOB.instruction] ?? "").trim() || db.schema.agents?.defaultInstruction || "";
  const ticket = await linkedTicket(rowId);
  const at = gates.findIndex((g) => g.id === gate.id);
  const last = at === gates.length - 1;
  const before = gates.slice(0, at).flatMap((g) => {
    const text = String(row.props[reportProp(g.id)] ?? "").trim();
    return text ? ["", `#### ${g.name}`, text] : [];
  });
  const plan = String(row.props[JOB.plan] ?? "").trim();
  const result = String(row.props[JOB.result] ?? "").trim();
  const reportName = `Bericht: ${gate.name}`;
  // Its own report of the round before and the test guide as it stands: what it found out then, it needn't find out again.
  const mine = String(row.props[reportProp(gate.id)] ?? "").trim();
  const guide = last ? String(row.props[JOB.howto] ?? "").trim() : "";
  const notes = String(row.props[JOB.notes] ?? "").trim();
  return [
    `## ${gate.name} — Auftrag aus dem Workspace „${db.page.title}“, Zeile ${rowId}`,
    `**${row.title}**`,
    task,
    ...ticket.lines,
    ...(review?.brief ?? []),
    ...(plan ? ["", "### Der freigegebene Plan", plan, ...(await planStepLines(row.props[JOB.planTodos]))] : []),
    ...(result ? ["", "### Was der Umsetzer berichtet", result] : []),
    ...(before.length ? ["", "### Berichte der Prüfer vor dir", ...before] : []),
    ...(notes ? ["", "### Hinweise vom Nutzer für deine Prüfung", "Der Nutzer hat sie auf der Karte hinterlassen (zum Beispiel wie die Umgebung aufgebaut wird, was ein früherer Lauf schon herausfand). Nimm sie als Ausgangspunkt und folge ihnen, wo sie nicht im Widerspruch zum Code stehen:", "", notes.slice(0, 6000)] : []),
    ...(mine ? ["", "### Dein eigener Bericht aus der letzten Runde", "Dein Ausgangspunkt: Gilt ein Punkt für den jetzigen Stand nachweislich noch (derselbe Code, dieselbe Umgebung), übernimm ihn und sag das; sonst prüf ihn neu. Was er offen ließ (nicht geprüft, blockiert, ⏳), ist deine Aufgabe in dieser Runde — nicht, ihn zu wiederholen.", "", mine] : []),
    ...(guide ? ["", "### Die Testanleitung bisher", "Prüf ihre Links und Schritte und schreib sie fort, statt sie neu zu erarbeiten.", "", guide] : []),
    "",
    `### Deine Rolle: ${gate.title ?? gate.name}${gate.title && gate.title !== gate.name ? ` (Spalte „${gate.name}“)` : ""}`,
    gate.instruction || "Prüfe die Umsetzung gründlich.",
    "",
    "### So arbeitest du",
    // (what the code reads back — the verdict's exact words — stays here; the rest: System → Prompts → Agents board — job-prompts.ts)
    "- Setz im selben Aufruf wie deinen Bericht das Feld „Urteil“ auf genau „FREIGEGEBEN“ (es kann weiter), „ÄNDERUNGEN NÖTIG“ oder „BLOCKIERT“.",
    rulesOf("checker-rules", CHECKER_RULES, { row: String(rowId), branch: branch ? ` (Branch ${branch})` : "", report: reportName }),
    ...(review ? [rulesOf("review-rules", REVIEW_RULES, { report: reportName })] : []),
    ...(last ? [asBullet(rulesOf("checker-test-guide", CHECKER_TEST_GUIDE)), asBullet(rulesOf("checker-environment", CHECKER_ENVIRONMENT))] : []),
  ]
    .join("\n")
    .trim();
}

/**
 * A team's checker takes the job in its column: it works in the implementer's folder (its branch as it is), only reads and runs,
 * and writes its report and verdict into the row. Called when a card comes into a checker's column (afterJobChange) or is found there without one at work.
 */
export async function dispatchStage(rowId: number, deps?: JobDeps, opts: { extra?: string } = {}): Promise<{ run: number; todo: number }> {
  const row = getPage(rowId);
  const db = row?.dbId ? getDatabase(row.dbId) : null;
  if (!row || !db?.schema.jobs) throw new Error("This isn't a job of a jobs database.");
  if (!claim(rowId)) throw new JobBusy(rowId);
  try {
    const g = gateOf(row.dbId!, stateOf(rowId), row.props);
    if (!g) throw new Error(`The job is “${stateOf(rowId) ?? "?"}” — not in a checker's column.`);
    const d = deps ?? (await realDeps());
    if (liveRun(row.props[JOB.run], d.run)) throw new JobBusy(rowId);
    // A merge request's review: no implementer — its checkers look at the merge request's newest commit, in a worktree of its own.
    const review = reviewOf(row.props);
    const jr = review ? await import("./job-review") : null;
    // (and its ticket read anew meanwhile: the checker's brief has its acceptance criteria as they stand)
    const [at] = review && jr ? await Promise.all([jr.prepareReviewFolder(rowId, review), jr.freshReviewTicket(rowId, review)]) : [null];
    // (a job done before its board had a team: the run it names is the implementer's — unless a checker's)
    const implId = review ? null : (runOf(row.props[JOB.implRun]) ?? (gateOf(row.dbId!, String(row.props[JOB.stage] ?? ""), row.props) ? null : runOf(row.props[JOB.run])));
    if (implId && !runOf(row.props[JOB.implRun])) setCell(rowId, JOB.implRun, `W-${implId}`);
    const impl = implId ? d.run(implId) : undefined;
    // (its folder only when it worked in a repo — a worker without one works in Zeff's scratch folder, which is no code to check)
    const folder = at?.folder ?? (impl?.repo && impl.cwd && fs.existsSync(/*turbopackIgnore: true*/ impl.cwd) && !/[\\/]work[\\/]scratch[\\/]?$/i.test(impl.cwd) ? impl.cwd : undefined);
    // (its report of an earlier round stays shown until it writes the new one — only the verdict starts over)
    setCell(rowId, JOB.verdict, null);
    // (the exact commit it checks — and in a later round what changed since its last check: it checks its findings and those, not all anew)
    const round = roundNote(rowId, g.gate.id, g.gate.name, folder, { last: g.at === g.gates.length - 1, verdict: ({ pass: "FREIGEGEBEN", changes: "ÄNDERUNGEN NÖTIG" } as const)[verdictsOf(row.props[JOB.verdicts])[g.gate.id]] ?? null, report: String(row.props[reportProp(g.gate.id)] ?? "") });
    // (the last checker — QA — keeps screenshots of its test run: they go to the Jira ticket with the delivery, job-shots.ts)
    const shots = folder && g.at === g.gates.length - 1 ? shotsInstruction(newShotsDir(rowId)) : "";
    const instruction = [await stageInstruction(rowId, g.gate, g.gates, review ? (review.source ?? null) : (impl?.branch ?? null), review && at && jr ? { brief: jr.reviewBrief(review, at) } : null), round.text, shots, opts.extra].filter(Boolean).join("\n\n");
    const todo = d.addTodo({ ticket: (await linkedTicket(rowId)).key || (review && jr ? jr.reviewTicket(review) : ""), text: `${g.gate.name}: ${row.title}`.slice(0, 300) });
    const run = d.dispatch(todo.id, { instruction, readOnly: true, setup: true, ...(db.schema.agents?.autopilot ? { autopilot: true } : {}), ...(folder ? { folder } : {}), ...(g.gate.provider ? { provider: g.gate.provider } : {}), ...chosenForStep(rowId, g.gate.model) });
    if (round.sha) givenToCheck(rowId, g.gate.id, round.sha, run.id);
    setCell(rowId, JOB.run, `W-${run.id}`);
    setCell(rowId, JOB.stage, g.gate.name);
    setCell(rowId, JOB.question, null);
    jobLog(rowId, `→ ${g.gate.name} (worker W-${run.id}, todo T-${todo.id}${folder ? `, in ${folder}${at ? ` at ${at.sha.slice(0, 12)}` : ""}` : ", no folder of the implementer"})`);
    return { run: run.id, todo: todo.id };
  } finally {
    release(rowId);
  }
}

/** The workers told to go on after a turn that failed on its model. */
const retried = new Set<number>();

/** A worker's last steps from its log (its tail only: what it read, ran, called, said briefly) — newest last. */
export async function recentActivity(runId: number, n = 20, bytes = 262144): Promise<import("./worker-activity").ActivityStep[]> {
  try {
    const { logPath } = await import("@/lib/work/log");
    const file = logPath(runId);
    const size = fs.statSync(/*turbopackIgnore: true*/ file).size;
    const fd = fs.openSync(/*turbopackIgnore: true*/ file, "r");
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    // (the whole log read: its first line is kept — a cut tail loses its first)
    return (await import("./worker-activity")).parseActivity((len === size ? "\n" : "") + buf.toString("utf8"), n);
  } catch {
    return [];
  }
}

/**
 * Whether a run's worker is at work right now: running, and its session neither waiting for you (its turn over) nor asking a permission or
 * a question. Queued, or a session left open: not at work — the card's spinner turns only while it works.
 */
async function runBusy(run: { id: number; status: string }): Promise<boolean> {
  if (run.status !== "running") return false;
  try {
    const cv = (await import("@/plugins/copilot-cli/live-state")).liveView(run.id);
    if (cv) return cv.busy && !cv.permission;
    const live = await import("@/lib/work/live-driver");
    if (live.liveSessionView(run.id)?.session.asks?.length) return false;
    return !live.liveIdle(run.id);
  } catch {
    return true;
  }
}

/** Whether a run's live session has ended a turn and waits (it said something at its end, asks nothing) — a turn only begun is not one. */
export async function turnEnded(runId: number): Promise<boolean> {
  try {
    const cv = (await import("@/plugins/copilot-cli/live-state")).liveView(runId);
    if (cv) return !cv.busy && !cv.permission && !!cv.waiting?.trim();
    return (await import("@/lib/work/live-driver")).liveIdle(runId);
  } catch {
    return false;
  }
}

/** Whether a run's live session waits for you (its turn over, nothing asked) — not at work. */
async function sessionWaits(runId: number): Promise<boolean> {
  try {
    const cv = (await import("@/plugins/copilot-cli/live-state")).liveView(runId);
    if (cv) return !cv.busy && !cv.permission;
    return (await import("@/lib/work/live-driver")).liveIdle(runId);
  } catch {
    return false;
  }
}

/** What a run's live session waits for you with (see JobDeps.waiting). */
async function sessionAsks(runId: number): Promise<{ permission?: string; said?: string } | null> {
  try {
    const cv = (await import("@/plugins/copilot-cli/live-state")).liveView(runId);
    if (cv?.permission) return { permission: `${cv.permission.title}${cv.permission.detail ? ` — ${cv.permission.detail}` : ""}` };
    if (cv) return !cv.busy && cv.waiting?.trim() ? { said: cv.waiting.trim() } : null;
    const live = await import("@/lib/work/live-driver");
    const view = live.liveSessionView(runId);
    const asks = view?.session.asks ?? [];
    // (a Claude session whose turn is over: what it said at the end — its report, or a question)
    if (!asks.length) return view?.live.waiting?.trim() ? { said: view.live.waiting.trim() } : null;
    const { t } = await import("@/lib/i18n/server");
    return { permission: asks.map((a) => live.askTitle(a, t)).join(" · ") };
  } catch {
    return null;
  }
}

/** The sessions asked to wrap up since Zeff started — once each: one that gives no result then asks you like any other. */
/** Whether what a worker said at the end of its turn asks you something (a question mark in its last words, or answers on offer) — else it is its report. */
export const endsOnQuestion = (said: string): boolean => /\?/.test(said.trim().slice(-400)) || /^▸ /m.test(said);
const wrapped = new Map<string, string>();

/** A plan's steps: its numbered (or bulleted) items, each with the lines that follow it — a plan without a list: none. */
export function planSteps(md: string): string[] {
  const steps: string[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = /^\s{0,3}(?:\d+[.)]|[-*•])\s+(.+)$/.exec(line);
    if (m) steps.push(m[1].trim());
    else if (steps.length && line.trim() && /^\s+/.test(line)) steps[steps.length - 1] += ` ${line.trim()}`;
  }
  return steps.map((x) => x.replace(/\*\*/g, "").slice(0, 480)).filter(Boolean).slice(0, 30);
}

const planTodoIds = (v: unknown): number[] => {
  try {
    const a = JSON.parse(String(v ?? "[]")) as unknown;
    return Array.isArray(a) ? a.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
};

/** What an agent is told on top when it only plans. */
// (the rules: System → Prompts → Agents board → "Planning a job" — job-prompts.ts)
const PLAN_INSTRUCTION = (rowId: number) => ["### Erst planen — noch nichts umsetzen", rulesOf("job-plan", JOB_PLAN, { row: String(rowId) })].join("\n");

/** The plan made again: the field emptied, the agent plans once more (an edited plan you want replaced). */
export async function replanJob(rowId: number, deps?: JobDeps, note?: string): Promise<{ run: number; todo: number }> {
  const state = stateOf(rowId);
  if (state !== "Plan prüfen" && state !== "Fehlgeschlagen") throw new Error(`The job is “${state ?? "?"}” — a plan is made again while it is being checked.`);
  const before = String(getPage(rowId)?.props[JOB.plan] ?? "").trim();
  setCell(rowId, JOB.plan, null);
  setCell(rowId, JOB.planTodos, null);
  if (getPage(rowId)?.props[JOB.planRounds] !== undefined) setCell(rowId, JOB.planRounds, null);
  // (your note on the plan, with the plan it is about — the agent plans again from both)
  const extra = note?.trim() ? ["### Dein bisheriger Plan", before || "(keiner)", "", "### Hinweis des Nutzers zum Plan — plane danach neu (er sagt, wie der PLAN aussehen soll — er ist kein Auftrag, jetzt umzusetzen)", note.trim()].join("\n") : undefined;
  return dispatchJob(rowId, deps, extra ? { extra } : {});
}

/** The plan approved: its steps become todos on the ticket and the job goes to Ready — the agents take it from there (on their own when they are on). */
export async function approvePlan(rowId: number, deps?: JobDeps): Promise<void> {
  if (stateOf(rowId) !== "Plan prüfen") throw new Error("Only a plan that is being checked can be approved.");
  const plan = String(getPage(rowId)?.props[JOB.plan] ?? "").trim();
  if (!plan) throw new Error("The plan is empty — write one, or plan again.");
  // Its steps as todos on the ticket (the agent ticks them off as it goes — the card shows them): made once, again after a new plan.
  const steps = planSteps(plan);
  const ticket = (await linkedTicket(rowId)).key;
  if (steps.length && ticket && !planTodoIds(getPage(rowId)?.props[JOB.planTodos]).length) {
    const { addAgentTodos } = await import("@/lib/todos/store");
    const ids = addAgentTodos(ticket, steps.map((text, i) => `${i + 1}. ${text}`.slice(0, 500))).flatMap((g) => (g.id ? [g.id] : []));
    if (ids.length) setCell(rowId, JOB.planTodos, JSON.stringify(ids));
  }
  setState(rowId, "Ready");
  jobLog(rowId, "→ Ready (plan approved)");
  // (the agents on: they take it now — the plan is in its instruction)
  const dbId = getPage(rowId)?.dbId;
  if (dbId && getDatabase(dbId)?.schema.agents?.auto) setTimeout(() => void pumpJobs(dbId, deps).catch((e) => console.error("[jobs]", e)), 0);
}

/**
 * A planner's work taken in, when it is done: its session waits with the plan in the row (the plan is made — the session is closed), or
 * its run ended — a plan made waits for your check in "Plan prüfen" (the agent wrote it into the row, else its summary is the plan); one
 * that ended otherwise failed. False: it is still at work. The clock's settleJobs and your click (takeInPlan) do it alike.
 */
async function planningSettled(rowId: number, cells: Record<string, unknown>, runId: number, run: NonNullable<ReturnType<JobDeps["run"]>>, live: boolean, d: JobDeps): Promise<boolean> {
  if (live) {
    if (!String(cells[JOB.plan] ?? "").trim() || !(await sessionWaits(runId))) return false;
    setState(rowId, "Plan prüfen");
    jobLog(rowId, `→ Plan prüfen (worker W-${runId} wrote its plan and waits)`);
    try {
      // (its result asked for: the run ends as done — Copilot's session too, which "close" doesn't end)
      await (await import("@/lib/work/live-actions")).liveDo(runId, { do: "wrap-up" });
    } catch (e) {
      jobLog(rowId, "its session couldn't be closed", e);
    }
  } else if (run.status === "done") {
    if (!String(cells[JOB.plan] ?? "").trim() && run.summary) setCell(rowId, JOB.plan, run.summary);
    setState(rowId, "Plan prüfen");
    jobLog(rowId, `→ Plan prüfen (worker W-${runId} planned)`);
  } else {
    setCell(rowId, JOB.result, run.error || `The worker ended: ${run.status}.`);
    setState(rowId, "Fehlgeschlagen");
    jobLog(rowId, `→ Fehlgeschlagen (planning, worker W-${runId} ${run.status})`);
  }
  d.closeTodo(run.todoId);
  return true;
}

/**
 * A plan the agent has finished, taken in at your click — before the clock's next turn does it (planningSettled): to "Plan prüfen", where
 * you check and approve it. Its new state; an error while its planner is still at work.
 */
export async function takeInPlan(rowId: number, deps?: JobDeps): Promise<string> {
  const row = getPage(rowId);
  if (!row) throw new Error("There is no such row.");
  // (taken in meanwhile — by the clock, or a click in another tab: nothing more to do)
  if (stateOf(rowId) !== "Planung") return stateOf(rowId);
  const d = deps ?? (await realDeps());
  const runId = runOf(row.props[JOB.run]);
  const run = runId ? d.run(runId) : undefined;
  if (!run) throw new Error("No agent has planned it yet.");
  const live = run.status === "queued" || run.status === "running";
  if (!(await planningSettled(rowId, row.props, runId!, run, live, d))) throw new Error("The agent is still planning — the plan comes when it is done.");
  return stateOf(rowId);
}

/** Every open job of a database started (each by your one click on "start all"). */
export async function dispatchOpenJobs(dbId: number, deps?: JobDeps): Promise<{ started: number; failed: string[] }> {
  const out = { started: 0, failed: [] as string[] };
  for (const r of rawRows(dbId)) {
    if (!WAITING.includes(stateOf(r.id) as JobState)) continue;
    try {
      await dispatchJob(r.id, deps);
      out.started++;
    } catch (e) {
      out.failed.push(`${r.title}: ${(e as Error).message}`);
    }
  }
  return out;
}

/** The accounts' databases whose job pages were looked through since Zeff started. */
const tidied = new WeakSet<object>();

/** Job pages from before, with earlier results as loose blocks: packed (earlier-results.ts) — once per start of Zeff. */
export function tidyJobPages(dbIds: number[]): number {
  let n = 0;
  for (const dbId of dbIds) {
    const ids = getSqlite().prepare("select id from ws_pages where db_id = ? and archived_at is null and instr(content, 'Früheres Ergebnis') > 0").all(dbId) as { id: number }[];
    for (const { id } of ids) {
      try {
        const packed = packEarlierResults(getPage(id)?.content);
        if (!packed) continue;
        // (housekeeping: not told as your change)
        quietly(() => updatePage(id, { content: packed }));
        n++;
      } catch (e) {
        jobLog(id, "its earlier results couldn't be packed", e);
      }
    }
  }
  return n;
}

/**
 * Jobs at work whose run has ended: done → "Zur Prüfung" (the worker's summary as the result when it wrote none itself),
 * failed or stopped → "Fehlgeschlagen" with the reason. The job's todo is put away. Returns how many were settled.
 */
export async function settleJobs(deps?: JobDeps): Promise<number> {
  const d = deps ?? (await realDeps());
  const dbs = (getSqlite().prepare("select id from ws_pages where kind = 'database' and archived_at is null").all() as { id: number }[]).filter((x) => getDatabase(x.id)?.schema.jobs);
  if (!tidied.has(getSqlite())) {
    tidied.add(getSqlite());
    tidyJobPages(dbs.map((x) => x.id));
  }
  let n = 0;
  for (const { id: dbId } of dbs) {
    for (const r of rawRows(dbId)) {
      // (being started: the one starting it writes its new worker into the row — taken in by the next pass, not marked failed for the old one it stopped)
      if (startingNow(r.id)) continue;
      // (followed: its cells changed under this pass — the new run is looked at in the next one)
      if (followRun(r.id, dbId, d)) {
        n++;
        continue;
      }
      const state = stateOf(r.id);
      const gate = gateOf(dbId, state, r.cells);
      // After your review: from "Zur Prüfung" into the board's stages once merged, and through their steps (after-stages.ts).
      if (getDatabase(dbId)?.schema.agents?.after?.length && (state === "Zur Prüfung" || getDatabase(dbId)!.schema.agents!.after!.some((x) => x.name === state))) {
        try {
          if (await (await import("./after-stages")).settleAfter(r.id, dbId, d)) n++;
        } catch (e) {
          jobLog(r.id, "its stage couldn't go on", e);
        }
        continue;
      }
      if (state !== "In Arbeit" && state !== "Fehlgeschlagen" && state !== "Rückfrage" && state !== "Planung" && !gate) continue;
      const runId = runOf(r.cells[JOB.run]);
      const run = runId ? d.run(runId) : undefined;
      const live = !!run && (run.status === "queued" || run.status === "running");
      const waits = live ? ((await d.waiting?.(runId!)) ?? null) : null;
      // An implementer whose result is in the row and whose turn is over: it is done, its session only stays open.
      const finished = state === "In Arbeit" && !!waits?.said && (!!String(r.cells[JOB.result] ?? "").trim() || !endsOnQuestion(waits.said)) && wrapped.get(`${dbId}:${runId}`) !== waits.said;
      // What it asks: through todo_needs_input, or simply in its session (a permission; a turn that ended on a question).
      // (a planner with its plan written and a checker that ended its turn are taken in below, not asked about)
      const turnAsks = !gate && !finished && !(state === "Planung" && String(r.cells[JOB.plan] ?? "").trim());
      const asked = waits?.permission ?? (turnAsks || state === "Rückfrage" ? waits?.said : undefined);
      const question = run ? (d.asking?.(run.todoId) ?? (asked ? asked.slice(-800) : null)) : null;
      if (state === "Fehlgeschlagen") {
        // Marked failed although its worker is at work (a second taker tripped over the first one's start): back to work (a review: to its checker).
        if (live) {
          const back = reviewOf(r.cells) ? backColumn(dbId, r.cells) : "In Arbeit";
          setState(r.id, back);
          jobLog(r.id, `→ ${back} again: it was marked failed, but worker W-${runId} is still ${run!.status}`);
          n++;
        }
        continue;
      }
      if (state === "Rückfrage") {
        // The worker went on without the answer through here (answered in its own session): back to work (a checker: to its column).
        if (live && !question) {
          const back = backColumn(dbId, r.cells);
          setCell(r.id, JOB.question, null);
          setState(r.id, back);
          jobLog(r.id, `→ ${back} again: worker W-${runId} goes on`);
          n++;
        }
        continue;
      }
      // At work: and asking you something (while it waits, or when it ended on the question).
      if (question) {
        setCell(r.id, JOB.question, question);
        setState(r.id, "Rückfrage");
        jobLog(r.id, `→ Rückfrage (worker W-${runId}): ${question}`);
        n++;
        continue;
      }
      if (finished && run) {
        // (per turn: what it said then — a later round, saying something new, is wrapped up again)
        wrapped.set(`${dbId}:${runId}`, waits?.said ?? "");
        try {
          await (await import("@/lib/work/live-actions")).liveDo(runId!, { do: "wrap-up" });
          jobLog(r.id, `result written, worker W-${runId} waits: its session wrapped up`);
        } catch (e) {
          jobLog(r.id, "its session couldn't be wrapped up", e);
        }
        continue;
      }
      // A planner's work: its plan made — its session waiting with the plan in the row, or its run ended — taken in (planningSettled).
      if (state === "Planung" && run) {
        if (await planningSettled(r.id, r.cells, runId!, run, live, d)) n++;
        continue;
      }
      // A checker whose verdict is in the row and whose live session waits: its work is done — the run is ended (a session doesn't end by itself).
      // (no verdict in the row — its tools may have been out of reach — but its turn is over: its answer says it, read from its summary)
      if (gate && run && live && String(r.cells[JOB.stage] ?? "") === gate.gate.name && (String(r.cells[JOB.verdict] ?? "").trim() ? await sessionWaits(runId!) : await turnEnded(runId!))) {
        try {
          await (await import("@/lib/work/live-actions")).liveDo(runId!, { do: "wrap-up" });
          jobLog(r.id, `${gate.gate.name}: verdict written, its session wrapped up`);
        } catch (e) {
          jobLog(r.id, "its session couldn't be wrapped up", e);
        }
        continue;
      }
      if (!run || live) continue;
      if (gate) {
        // (the run the row names isn't this checker's yet — the implementer's, the checker's before: its checker is about to start)
        if (String(r.cells[JOB.stage] ?? "") !== gate.gate.name) continue;
        if (await settleStage(r.id, dbId, gate, run, d)) n++;
        continue;
      }
      // A checker's run that ended outside its column (you moved the card to "In Arbeit" while it finished): it implemented nothing —
      // its findings go to the implementer, never is the checker taken for the implementer (and the checkers run again on unchanged work).
      if (state === "In Arbeit" && checkersRun(dbId, r.cells, runId!)) {
        d.closeTodo(run.todoId);
        if (await findingsToImplementer(r.id, d)) n++;
        continue;
      }
      const has = String(r.cells[JOB.result] ?? "").trim();
      // The approved plan's steps still open (neither ticked off, reported done nor dismissed): back to the implementer with them first —
      // at most PLAN_ROUNDS times, then on as it is (the checkers judge them). Not after a round from the chat that left the checks out.
      if (run.status === "done" && !skipsChecks(r.id, runId!) && !checksFromLast(r.id, runId!) && (await planStepsBack(r.id, d))) {
        if (!has && run.summary) setCell(r.id, JOB.result, run.summary);
        n++;
        continue;
      }
      if (run.status === "done") {
        let text = run.summary ?? "";
        try {
          const parsed = run.result ? (JSON.parse(run.result) as { summary?: string; draft?: string }) : null;
          text = [parsed?.summary ?? text, parsed?.draft].filter(Boolean).join("\n\n");
        } catch {
          // keep the summary
        }
        if (!has && text) setCell(r.id, JOB.result, text);
        // A team: its first checker takes it now (its column starts it — afterJobChange); the delivery waits until all approved.
        // (a round from the chat only the last checker checks: straight to it — the ones before keep their verdicts)
        const firstGate = checksFromLast(r.id, runId!) ? gatesOf(dbId).at(-1) : gatesOf(dbId)[0];
        // (an instruction from the chat with the checks left out: straight back to you — and said so, the old verdicts gone)
        const unchecked = !!firstGate && skipsChecks(r.id, runId!);
        if (unchecked) {
          setCell(r.id, JOB.implRun, `W-${runId}`);
          setCell(r.id, JOB.stage, null);
          setCell(r.id, JOB.verdicts, null);
          setCell(r.id, JOB.verdict, "⚠ Changed from the chat — not checked by Code Review or QA");
        }
        if (firstGate && !unchecked) {
          setCell(r.id, JOB.implRun, `W-${runId}`);
          setState(r.id, firstGate.name);
          jobLog(r.id, `→ ${firstGate.name} (worker W-${runId} implemented)`);
          d.closeTodo(run.todoId);
          n++;
          continue;
        }
        setState(r.id, "Zur Prüfung");
        jobLog(r.id, `→ Zur Prüfung (worker W-${runId} done)`);
        // Commits on a feature branch: the delivery (push, merge request) proposed as an action under the job.
        try {
          const p = await d.propose?.(runId!);
          if (p) {
            await setDelivery(r.id, p.todoId);
            jobLog(r.id, `delivery proposed: T-${p.todoId} — ${p.text}`);
          } else if (run.cwd && run.baseSha && fs.existsSync(/*turbopackIgnore: true*/ run.cwd)) {
            // (a round that committed nothing has nothing to deliver — said plainly, not left looking done)
            const { git } = await import("@/lib/work/git");
            let made = "";
            try {
              made = git(run.cwd, ["rev-list", "--count", `${run.baseSha}..HEAD`], 20000).trim();
            } catch {
              // (not a git folder any more)
            }
            if (made === "0") {
              setCell(r.id, JOB.verdict, "⚠ Diese Runde hat nichts committet — es gibt nichts zu liefern. Lies ihr Ergebnis und schick den Job mit der Anweisung noch einmal zurück.");
              jobLog(r.id, `⚠ W-${runId} committed nothing — no delivery`);
            }
          }
        } catch (e) {
          jobLog(r.id, "the delivery couldn't be proposed", e);
        }
      } else {
        const why = run.error || `The worker ended: ${run.status}.`;
        if (!has) setCell(r.id, JOB.result, why);
        setState(r.id, "Fehlgeschlagen");
        jobLog(r.id, `→ Fehlgeschlagen (worker W-${runId} ${run.status}): ${why}`);
      }
      d.closeTodo(run.todoId);
      n++;
    }
  }
  // New comments on the resting jobs' tickets read (the AI's, in the background — not with test deps): what asks for more is offered.
  if (!deps) void import("./comment-triage").then((m) => m.triageNewRequests()).catch((e) => console.error("[jobs] new requests", e));
  // Their merge requests' comments read from GitLab (every minute): what colleagues wrote there is offered on the card.
  if (!deps) void import("./mr-feedback").then((m) => m.watchMrFeedback()).catch((e) => console.error("[jobs] merge request feedback", e));
  return n;
}

/** States in which a job's card doesn't follow its worker's session (it isn't at the work yet — or it is planning). */
const NOT_FOLLOWED: JobState[] = ["Eingang", "Offen", "Ready", "Planung", "Plan prüfen"];

/**
 * The board in step with the Code tab: a job's worker gone on there (your message in its session — a newer run on its todo) takes the
 * job with it — back to "In Arbeit" (a checker's session: its column), the new run named in the row; when that run ends, the job moves
 * on as usual (to the checkers, to you). Done or failed jobs too: working on it again is working on the job.
 */
function followRun(rowId: number, dbId: number, d: JobDeps): boolean {
  if (!d.newestRun) return false;
  const row = getPage(rowId);
  const state = stateOf(rowId);
  if (!row || !state || NOT_FOLLOWED.includes(state)) return false;
  const curId = runOf(row.props[JOB.run]);
  const implId = teamOf(dbId) ? runOf(row.props[JOB.implRun]) : null;
  // (the implementer's session first — with a team a checker may hold the row meanwhile — then the one the row names)
  for (const [baseId, column] of [
    [implId, "In Arbeit"],
    [curId, implId && curId !== implId ? backColumn(dbId, row.props) : "In Arbeit"],
  ] as const) {
    if (!baseId) continue;
    const base = d.run(baseId);
    const newest = base ? d.newestRun(base.todoId) : undefined;
    if (!newest || newest.id <= Math.max(baseId, curId ?? 0)) continue;
    setCell(rowId, JOB.run, `W-${newest.id}`);
    setCell(rowId, JOB.question, null);
    if (implId && column === "In Arbeit") {
      setCell(rowId, JOB.implRun, `W-${newest.id}`);
      setCell(rowId, JOB.stage, "In Arbeit");
    }
    if (state !== column) setState(rowId, column);
    jobLog(rowId, `→ ${column} (its worker went on: W-${newest.id} after W-${baseId}, ${newest.status})`);
    return true;
  }
  return false;
}

/**
 * A checker's check started anew (your click — the VPN is up now, the build can run): its worker stopped if it is still at it, the job back
 * in its column, a new checker on it with the job as it stands.
 */
export async function restartStage(rowId: number, deps?: JobDeps): Promise<{ run: number } | null> {
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error("Not a job.");
  const column = backColumn(row.dbId, row.props);
  const state = stateOf(rowId);
  const g = gateOf(row.dbId, gateOf(row.dbId, state, row.props) ? state : column, row.props);
  if (!g || (state !== g.gate.name && state !== "Rückfrage")) throw new Error("The job isn't with a checker.");
  const d = deps ?? (await realDeps());
  const runId = runOf(row.props[JOB.run]);
  const run = runId ? d.run(runId) : undefined;
  // (its stage forgotten first: the stopped run is no verdict of this column's checker)
  setCell(rowId, JOB.stage, null);
  setCell(rowId, JOB.question, null);
  if (run && (run.status === "running" || run.status === "queued")) {
    try {
      d.cancel?.(runId!);
    } catch (e) {
      jobLog(rowId, `W-${runId} couldn't be stopped`, e);
    }
    d.answered?.(run.todoId);
    d.closeTodo(run.todoId);
  }
  if (state !== g.gate.name) setState(rowId, g.gate.name);
  try {
    const r = await dispatchStage(rowId, d);
    jobLog(rowId, `${g.gate.name} started anew by you${runId ? ` (after W-${runId})` : ""}`);
    return { run: r.run };
  } catch (e) {
    if (e instanceof JobBusy) return null; // (its column started it already)
    throw e;
  }
}

/**
 * The AI was switched (Settings → AI, the ticket's code project, the board's team) while a job's worker is still on the old one — a session
 * open, waiting for you, or still in the queue: opening the ticket moves the job over. The old worker is stopped and the job goes on with the
 * AI it would get now: in the same folder and on the same branch, told what the old one did (dispatchJob's handover); a checker checks anew
 * (restartStage). One that asks you waits for your answer, which then goes to the new AI. One whose work is written — a plan, a result, a
 * verdict, its session only waiting to be wrapped up — is left to settleJobs. null: nothing to move. `started`: the new worker on its way,
 * not waited for (the ticket opens at once).
 */
export async function switchJobAi(rowId: number, deps?: JobDeps): Promise<{ from: string; to: string; started: Promise<unknown> } | null> {
  const row = getPage(rowId);
  const db = row?.dbId ? getDatabase(row.dbId) : null;
  if (!row || !db?.schema.jobs) return null;
  const runId = runOf(row.props[JOB.run]);
  if (!runId) return null;
  const d = deps ?? (await realDeps());
  const run = d.run(runId);
  if (!run || (run.status !== "queued" && run.status !== "running")) return null;
  const from = d.previous?.(runId)?.provider;
  // (Zeff's own actions and an agent outside Zeff have no AI to switch)
  if (!from || !isAiProvider(from)) return null;
  const state = stateOf(rowId);
  const asks = state === "Rückfrage";
  const column = asks ? backColumn(row.dbId!, row.props) : state;
  const g = column ? gateOf(row.dbId!, column, row.props) : undefined;
  if (!g && column !== "Planung" && column !== "In Arbeit") return null;
  // (with a team, "In Arbeit" is the implementer's: a checker's run still named there is no one to hand over)
  const implId = runOf(row.props[JOB.implRun]);
  if (!g && column === "In Arbeit" && teamOf(row.dbId!) && implId && implId !== runId) return null;
  // (the ticket is read again and again while it is open: the AI it would get now first — most often the one at work, and that's all)
  const to = (g ? g.gate.provider : column === "In Arbeit" ? teamOf(row.dbId!)?.[0]?.provider : undefined) || d.nextProvider?.(await linkedTicketKey(rowId));
  if (!to || to === from || !isAiProvider(to) || (d.available && !d.available(to))) return null;
  if (run.status === "running" && !asks) {
    const p = row.props;
    const written = g ? !!String(p[JOB.verdict] ?? "").trim() && String(p[JOB.stage] ?? "") === g.gate.name : column === "Planung" && !!String(p[JOB.plan] ?? "").trim();
    if (written) return null;
    // (an implementer whose turn is over: done, or asking — settleJobs takes that in)
    if (column === "In Arbeit" && (await d.waiting?.(runId))?.said) return null;
  }
  const said = `the AI was switched (${from} → ${to}): W-${runId} stopped`;
  if (g && !asks) {
    const started = restartStage(rowId, d);
    jobLog(rowId, `${said} — ${g.gate.name} checks anew with ${to}`);
    return { from, to, started: started.catch((e) => jobLog(rowId, `${g.gate.name} couldn't start with ${to}`, e)) };
  }
  if (!claim(rowId)) return null;
  try {
    d.cancel?.(runId);
    d.answered?.(run.todoId);
    d.closeTodo(run.todoId);
  } catch (e) {
    jobLog(rowId, `W-${runId} couldn't be stopped for the switch to ${to}`, e);
    return null;
  } finally {
    release(rowId);
  }
  if (asks) {
    jobLog(rowId, `${said} — your answer goes to ${to}`);
    return { from, to, started: Promise.resolve() };
  }
  jobLog(rowId, `${said} — the job goes on with ${to}`);
  // (claimed again before anything is awaited: no settle pass sees the stopped worker in between)
  const started = dispatchJob(rowId, d, column === "In Arbeit" ? { back: true } : {}).catch((e) => {
    if (e instanceof JobBusy) return;
    failJob(rowId, `It couldn't go on with ${to}: ${e instanceof Error ? e.message : String(e)}`, e);
  });
  return { from, to, started };
}

/** A job put into one of its board's columns by you (the workbench: "hand it to the agents", "done") — what follows a move follows (afterJobChange). */
export function moveJob(rowId: number, column: string): void {
  const row = getPage(rowId);
  if (!row?.dbId || !getDatabase(row.dbId)?.schema.jobs) throw new Error("Not a job.");
  if (!stateId(row.dbId, column)) throw new Error(`The board has no column “${column}”.`);
  setState(rowId, column);
  jobLog(rowId, `→ ${column} (by you)`);
}

/**
 * The plan's steps not ticked off yet handed back to the implementer by you (the plan's box): it goes on in its session, on its branch, told
 * which — a checker at work is stopped first. Its checkers then check what changed since their last check (as after a round from the chat).
 * → its run and how many steps it got.
 */
export async function openStepsToWork(rowId: number, deps?: JobDeps, opts: { /** The dismissed steps too: opened again, to be done after all (your call — none is open). */ dismissed?: boolean } = {}): Promise<{ run: number; steps: number }> {
  const row = getPage(rowId);
  if (!row?.dbId || !getDatabase(row.dbId)?.schema.jobs) throw new Error("Not a job.");
  const ids = planTodoIds(row.props[JOB.planTodos]);
  const todoStore = await import("@/lib/todos/store");
  const states = todoStore.todoStates(ids);
  const taken = ids.filter((id) => states.get(id)?.status === "dismissed");
  const open = ids.filter((id) => states.get(id)?.status === "open" || (opts.dismissed && states.get(id)?.status === "dismissed"));
  if (!open.length) throw new Error(taken.length ? "No step of the plan is open — the rest were dismissed (take them up again with the plan's button)." : "Every step of the plan is ticked off.");
  const state = stateOf(rowId);
  if (state === "Planung" || state === "Plan prüfen") throw new Error("The plan isn't approved yet.");
  // (the dismissed ones open again: the agent ticks them off as it goes)
  if (opts.dismissed) for (const id of taken) todoStore.setTodoStatus(id, "open");
  const d = deps ?? (await jobDeps());
  const runId = runOf(row.props[JOB.run]);
  if (runId && liveRun(row.props[JOB.run], d.run)) {
    if (state === "In Arbeit") throw new Error("The agent is at work on it now — tell it in the job's chat.");
    const run = d.run(runId);
    try {
      d.cancel?.(runId);
    } catch (e) {
      jobLog(rowId, `W-${runId} couldn't be stopped`, e);
    }
    if (run) d.closeTodo(run.todoId);
    setCell(rowId, JOB.stage, null);
  }
  const steps = open.map((id) => `- T-${id}: ${states.get(id)!.text}${states.get(id)!.reported ? " (als erledigt gemeldet, nicht abgehakt)" : states.get(id)!.status === "dismissed" ? " (war verworfen — der Nutzer will ihn doch umgesetzt)" : ""}`).join("\n");
  const r = await dispatchJob(rowId, d, { chat: true, extra: rulesOf("job-plan-open-by-you", JOB_PLAN_OPEN_BY_YOU, { steps }) });
  jobLog(rowId, `back to work by you: the plan's open steps (${open.map((id) => `T-${id}`).join(", ")})`);
  return { run: r.run, steps: open.length };
}

/**
 * The check of the checker a job is with (its column, or the one that asked — "Rückfrage") approved by you: what it checked is enough
 * (a colleague approved it too, the rest you checked yourself). Its worker at it is stopped, its verdict is "pass" (by you), and the job goes
 * on to the next checker's column — after the last one into "Zur Prüfung", where its merge request is offered to merge. → where it went.
 */
export async function approveCheck(rowId: number): Promise<{ moved: string; checker: string }> {
  const row = getPage(rowId);
  if (!row?.dbId || !getDatabase(row.dbId)?.schema.jobs) throw new Error("Not a job.");
  const state = stateOf(rowId);
  const at = state === "Rückfrage" ? String(row.props[JOB.stage] ?? "") : state;
  const g = gateOf(row.dbId, at, row.props);
  if (!g) throw new Error("No checker has it now — nothing to approve.");
  const getRun = override?.run ?? (await import("@/lib/work/store")).getRun;
  const runId = runOf(row.props[JOB.run]);
  if (runId && liveRun(row.props[JOB.run], getRun)) {
    const d = await jobDeps();
    const run = d.run(runId);
    try {
      d.cancel?.(runId);
    } catch (e) {
      jobLog(rowId, `W-${runId} couldn't be stopped`, e);
    }
    if (run) d.closeTodo(run.todoId);
  }
  let verdicts: Record<string, string> = {};
  try {
    verdicts = JSON.parse(String(row.props[JOB.verdicts] ?? "{}")) as Record<string, string>;
  } catch {
    // none yet
  }
  setCell(rowId, JOB.verdicts, JSON.stringify({ ...verdicts, [g.gate.id]: "pass" }));
  setCell(rowId, JOB.stage, null);
  setCell(rowId, JOB.question, null);
  const next = g.gates[g.at + 1]?.name ?? "Zur Prüfung";
  setState(rowId, next);
  jobLog(rowId, `✓ ${g.gate.name} approved by you${runId ? ` (W-${runId} stopped if still at it)` : ""} → ${next}`);
  return { moved: next, checker: g.gate.name };
}

/**
 * A job your click starts if it still waits (Eingang, Offen, Ready) and no worker is at it — "🤖 Send to agent" after sending the ticket.
 * Its run; null: it is past waiting, at work already, or being started by another taker right now (the scheduler).
 */
export async function startWaitingJob(rowId: number): Promise<{ run: number } | null> {
  const row = getPage(rowId);
  if (!row?.dbId || !getDatabase(row.dbId)?.schema.jobs) throw new Error("Not a job.");
  const state = stateOf(rowId);
  const getRun = override?.run ?? (await import("@/lib/work/store")).getRun;
  if ((state && !WAITING.includes(state)) || liveRun(row.props[JOB.run], getRun)) return null;
  try {
    return { run: (await dispatchJob(rowId)).run };
  } catch (e) {
    if (e instanceof JobBusy) return null;
    throw e;
  }
}

/**
 * The implementer's round ended and steps of the approved plan are still open — neither ticked off, reported done nor dismissed: it goes on
 * with them (in its session, on its branch), told which. At most PLAN_ROUNDS times in a row; after that, or when it can't be sent, false —
 * the job goes on to the checkers as it is, who are given the steps with their state and judge the open ones.
 */
async function planStepsBack(rowId: number, d: JobDeps): Promise<boolean> {
  const row = getPage(rowId);
  const ids = planTodoIds(row?.props[JOB.planTodos]);
  if (!row?.dbId || !ids.length) return false;
  const states = (await import("@/lib/todos/store")).todoStates(ids);
  const open = ids.filter((id) => states.get(id)?.status === "open" && !states.get(id)?.reported);
  if (!open.length) return false;
  const list = open.map((id) => `T-${id}`).join(", ");
  const rounds = (Number(row.props[JOB.planRounds]) || 0) + 1;
  if (rounds > PLAN_ROUNDS) {
    jobLog(rowId, `plan steps still open after ${PLAN_ROUNDS} rounds (${list}) — on to the checkers, who judge them`);
    return false;
  }
  // (a board made before the field: it gets it)
  if (!getDatabase(row.dbId)?.schema.properties.some((p) => p.id === JOB.planRounds)) ensureJobStates(row.dbId);
  setCell(rowId, JOB.planRounds, String(rounds));
  const extra = rulesOf("job-plan-open", JOB_PLAN_OPEN, { steps: open.map((id) => `- T-${id}: ${states.get(id)!.text}`).join("\n"), round: String(rounds), rounds: String(PLAN_ROUNDS) });
  try {
    await dispatchJob(rowId, d, { back: true, extra });
    jobLog(rowId, `plan steps still open (${list}) — back to the implementer (round ${rounds} of ${PLAN_ROUNDS})`);
    return true;
  } catch (e) {
    jobLog(rowId, `plan steps still open (${list}) — the implementer couldn't be sent back to them, on to the checkers`, e);
    return false;
  }
}

/** Where a job goes back to when its worker goes on: the checker's column it was in, else "In Arbeit" (a review, which has no implementer: its first checker's). */
function backColumn(dbId: number, cells: Record<string, unknown>): string {
  const stage = String(cells[JOB.stage] ?? "");
  if (gateOf(dbId, stage, cells)) return stage;
  return reviewOf(cells) ? (gatesFor(dbId, cells)[0]?.name ?? "In Arbeit") : "In Arbeit";
}

/** The job to you ("Zur Prüfung"): the implementer's delivery proposed (push, merge request) — `note`: why it comes as it is. */
async function toHumanReview(rowId: number, d: JobDeps, note?: string): Promise<void> {
  if (note) setCell(rowId, JOB.verdict, `⚠ ${note}`);
  // (no checker on it any more: moved back into a checker's column by hand, it is checked anew)
  setCell(rowId, JOB.stage, null);
  setState(rowId, "Zur Prüfung");
  jobLog(rowId, `→ Zur Prüfung (${note ?? "every checker approved"})`);
  // A merge request's review: nothing to deliver — the comment for it drafted from the reports, to read and post on your click.
  if (reviewOf(getPage(rowId)?.props)) {
    try {
      const todoId = await (await import("./job-review")).offerReviewPost(rowId, d);
      if (todoId) jobLog(rowId, `the review's comment drafted: T-${todoId}`);
    } catch (e) {
      jobLog(rowId, "the review's comment couldn't be drafted", e);
    }
    return;
  }
  const implId = runOf(getPage(rowId)?.props[JOB.implRun]) ?? runOf(getPage(rowId)?.props[JOB.run]);
  if (!implId) return;
  try {
    const p = await d.propose?.(implId);
    if (p) {
      await setDelivery(rowId, p.todoId);
      jobLog(rowId, `delivery proposed: T-${p.todoId} — ${p.text}`);
    }
    // (what the implementer left uncommitted isn't delivered: said on the card, not found out at the push)
    const impl = d.run(implId);
    if (impl?.cwd && fs.existsSync(/*turbopackIgnore: true*/ impl.cwd)) {
      const { git } = await import("@/lib/work/git");
      let status = "";
      try {
        status = git(impl.cwd, ["status", "--porcelain", "--untracked-files=no"], 20000);
      } catch {
        // (not a git folder any more)
      }
      const dirty = status.split("\n").filter(Boolean);
      if (dirty.length) {
        setCell(rowId, JOB.verdict, `⚠ ${dirty.length} geänderte Datei(en) nicht committet (${dirty.slice(0, 3).map((l) => l.trim().replace(/^\S+\s+/, "")).join(", ")}) — sie werden nicht geliefert. Schick den Job mit „committe deine Änderungen“ zurück oder committe selbst, dann „Propose delivery“.`);
        jobLog(rowId, `⚠ uncommitted in ${impl.cwd}: ${dirty.join("; ")}`);
      }
    }
    // (checked by all — not sent to you as it is: the report for the ticket, with QA's screenshots, as a step of the delivery)
    const held = /^T-(\d+)$/.exec(String(getPage(rowId)?.props[JOB.delivery] ?? ""))?.[1];
    let todoId = p?.todoId ?? (held ? Number(held) : null);
    const ticket = (await linkedTicket(rowId)).key?.trim().toUpperCase();
    // (sent back for new requests after its delivery was done: this round's report — its new screenshots — gets a todo of its own)
    const { getTodo } = await import("@/lib/todos/store");
    if (!note && ticket && todoId && getTodo(todoId)?.status !== "open") {
      const fresh = d.addTodo({ ticket, text: `Nacharbeit an ${ticket} melden: Bericht mit den Screenshots vom Testlauf` });
      todoId = fresh.id;
      setCell(rowId, JOB.delivery, `T-${fresh.id}`);
    }
    // (a board whose stages after review write the Jira comment themselves — on the test system: none here)
    const laterReport = !!getDatabase(getPage(rowId)?.dbId ?? 0)?.schema.agents?.after?.some((x) => x.steps.some((y) => y.kind === "jira-draft"));
    if (!note && !laterReport && todoId && ticket && (await (await import("./job-shots")).offerJiraReport(rowId, todoId, ticket))) jobLog(rowId, `report for ${ticket} put on the delivery (T-${todoId})`);
  } catch (e) {
    jobLog(rowId, "the delivery couldn't be proposed", e);
  }
}

/**
 * A checker's run ended: approved → the next checker's column (or to you after the last); changes needed → back to the implementer with
 * its report (in its own session), at most MAX_ROUNDS times — then to you as it is; no verdict → to you, saying so.
 */
async function settleStage(rowId: number, dbId: number, g: { gate: TeamAgent; at: number; gates: TeamAgent[] }, run: NonNullable<ReturnType<JobDeps["run"]>>, d: JobDeps): Promise<boolean> {
  const row = getPage(rowId)!;
  const runId = runOf(row.props[JOB.run]);
  d.closeTodo(run.todoId);
  const field = reportProp(g.gate.id);
  if (run.status !== "done") {
    const why = run.error || `The worker ended: ${run.status}.`;
    if (!String(row.props[field] ?? "").trim()) setCell(rowId, field, `⚠ ${why}`);
    setCell(rowId, JOB.stage, null);
    setState(rowId, "Fehlgeschlagen");
    jobLog(rowId, `→ Fehlgeschlagen (${g.gate.name}, worker W-${runId} ${run.status}): ${why} — move the card back into “${g.gate.name}” to check again`);
    return true;
  }
  let said = run.summary ?? "";
  try {
    const parsed = run.result ? (JSON.parse(run.result) as { summary?: string }) : null;
    said = parsed?.summary ?? said;
  } catch {
    // keep the summary
  }
  let report = String(row.props[field] ?? "").trim();
  if (!report && said) {
    setCell(rowId, field, said);
    report = said;
  }
  const verdict = verdictOf(row.props[JOB.verdict]) ?? verdictOf(said);
  // Nothing for the implementer to change, the check just can't be finished: to you — your answer starts this checker again.
  if (verdict === "blocked") {
    const question = (/###\s*Was ich von dir brauche[^\n]*\n([\s\S]*?)(?=\n##|$)/i.exec(report)?.[1] ?? report).trim().slice(0, 800) || `${g.gate.name} is blocked — read its report`;
    setCell(rowId, JOB.verdict, "BLOCKIERT");
    setCell(rowId, JOB.question, question);
    setState(rowId, "Rückfrage");
    jobLog(rowId, `→ Rückfrage (${g.gate.name} is blocked, W-${runId})`);
    return true;
  }
  if (verdict) {
    // (only now does the commit it was given count as checked — a run that failed or was stopped checked nothing)
    if (runId) checkedBy(rowId, g.gate.id, runId);
    recordVerdict(rowId, g.gate, verdict, { run: runId });
  }
  // (a review's "changes needed" is for the merge request's author — said in the comment: the next checker goes on, nothing is sent back)
  if (verdict === "pass" || (verdict === "changes" && reviewOf(row.props))) {
    const next = g.gates[g.at + 1];
    if (next) {
      setState(rowId, next.name);
      jobLog(rowId, `→ ${next.name} (${g.gate.name} ${verdict === "pass" ? "approved" : "asks the author for changes"}, W-${runId})`);
      // (a merge request's review: what the checker found is drafted as the comment for it already — to read and post on your click while QA
      // goes on; the draft is made anew from every report when the last checker is through)
      if (reviewOf(row.props)) {
        try {
          const todoId = await (await import("./job-review")).offerReviewPost(rowId, d);
          if (todoId) jobLog(rowId, `the review's comment drafted after ${g.gate.name}: T-${todoId}`);
        } catch (e) {
          jobLog(rowId, "the review's comment couldn't be drafted", e);
        }
      }
    } else await toHumanReview(rowId, d);
    return true;
  }
  if (!verdict) {
    await toHumanReview(rowId, d, `${g.gate.name} gave no verdict — read its report`);
    return true;
  }
  await sendBack(rowId, d, g.gate.name, report);
  return true;
}

/**
 * A checker's "changes needed": back to the implementer ("In Arbeit", in its own session) with the checker's report — and, when the checker
 * had asked you something, its question and your answer. The checker checks again once that round is done; after MAX_ROUNDS it comes to you as it is.
 * `byYou`: your answer sends it back — you have looked at it, so the rounds start over (as when you start the job again by hand); the limit
 * is for agents sending work to and fro on their own, not for a round you asked for. Whether it went back (false: it came to you, or failed).
 */
async function sendBack(rowId: number, d: JobDeps, gateName: string, report: string, more: string[] = [], byYou = false): Promise<boolean> {
  const rounds = byYou ? 1 : (Number(getPage(rowId)?.props[JOB.rounds]) || 0) + 1;
  setCell(rowId, JOB.rounds, String(rounds));
  if (rounds > MAX_ROUNDS) {
    await toHumanReview(rowId, d, `${gateName} still asks for changes after ${MAX_ROUNDS} rounds`);
    return false;
  }
  const extra = [
    `### Befunde aus „${gateName}“ (Runde ${rounds} von ${MAX_ROUNDS}) — arbeite jeden Punkt ab`,
    report || "(kein Bericht — siehe die Zusammenfassung des Prüfers)",
    ...(more.length ? ["", ...more] : []),
    "",
    "Diese Runde ist nur für diese Befunde — das ersetzt die Regel oben, alle offenen Todos abzuarbeiten: Andere offene Todos (warten auf andere, manuelle oder Staging-Tests, Doku, Nebenbaustellen) lässt du offen und nennst sie höchstens kurz im Ergebnis. Sind die Befunde erledigt, beende deine Runde sofort.",
    `Danach prüft „${gateName}“ erneut. Schreib das Feld „Ergebnis“ neu: was du an jedem Punkt geändert hast (oder warum nicht).`,
  ].join("\n");
  try {
    await dispatchJob(rowId, d, { back: true, extra });
    jobLog(rowId, `${gateName} asks for changes — back to the implementer (round ${rounds})`);
    return true;
  } catch (e) {
    if (!(e instanceof JobBusy)) failJob(rowId, `Back to the implementer failed: ${(e as Error).message || String(e)}`, e);
    return false;
  }
}

/** Whether the run a team's job names is a checker's (not its implementer's): a team, the implementer known, another run. */
function checkersRun(dbId: number, cells: Record<string, unknown>, runId: number | null): boolean {
  const implId = runOf(cells[JOB.implRun]);
  return !!runId && !!implId && runId !== implId && gatesOf(dbId).length > 0;
}

/**
 * You moved a checked job back into "In Arbeit": the implementer goes on (in its session, on its branch) with what the checkers asked
 * for — the reports of those that asked for changes (none: of all that reported). A round by you: the rounds start over.
 */
async function findingsToImplementer(rowId: number, deps?: JobDeps): Promise<boolean> {
  const row = getPage(rowId);
  if (!row?.dbId) return false;
  const d = deps ?? (await realDeps());
  const verdicts = verdictsOf(row.props[JOB.verdicts]);
  const reported = gatesOf(row.dbId)
    .map((g) => ({ g, text: String(row.props[reportProp(g.id)] ?? "").trim() }))
    .filter((x) => x.text && !x.text.startsWith("⚠"));
  const asked = reported.filter((x) => verdicts[x.g.id] === "changes");
  const take = asked.length ? asked : reported;
  if (!take.length) jobLog(rowId, "moved into In Arbeit by you — no checker's report to hand on: the implementer goes on with the job");
  const names = take.map((x) => x.g.name).join(" und ") || "den Prüfern";
  const report = take.length === 1 ? take[0].text : take.map((x) => `#### ${x.g.name}\n${x.text}`).join("\n\n");
  setCell(rowId, JOB.stage, null);
  return sendBack(rowId, d, names, report, ["Der Nutzer hat die Karte selbst zurück in „In Arbeit“ gezogen: Er will, dass du diese Befunde jetzt abarbeitest."], true);
}

/** The delivery proposed for a job in review once more (a job checked before it was proposed, or the todo gone): its todo is named in the row. */
/**
 * The job's delivery is this todo now. The one it had, still open, hands over what isn't a step of the branch — the report for the ticket
 * (QA's screenshots, your comment) — and, left with nothing else, is closed: one delivery box, nothing lost.
 */
export async function setDelivery(rowId: number, todoId: number): Promise<void> {
  const held = Number(/^T-(\d+)$/.exec(String(getPage(rowId)?.props[JOB.delivery] ?? ""))?.[1]) || null;
  setCell(rowId, JOB.delivery, `T-${todoId}`);
  if (!held || held === todoId) return;
  const store = await import("@/lib/todos/store");
  const was = store.getTodo(held);
  const now = store.getTodo(todoId);
  if (!was || was.status !== "open" || !now) return;
  const moving = was.ops.filter((o) => o.type === "jira-report");
  if (!moving.length) return;
  store.setTodoOps(now.id, [...now.ops.filter((o) => o.type !== "jira-report"), ...moving], undefined, true);
  const rest = was.ops.filter((o) => o.type !== "jira-report");
  if (rest.length) store.setTodoOps(was.id, rest, undefined, true);
  else store.setTodoStatus(was.id, "dismissed", `Bericht für das Ticket in T-${now.id} übernommen (die Lieferung).`);
  jobLog(rowId, `report for the ticket moved from T-${was.id} to the delivery T-${now.id}`);
}

export async function proposeJobDelivery(rowId: number, deps?: JobDeps): Promise<{ todoId: number; text: string } | null> {
  const d = deps ?? (await realDeps());
  // (the implementer's run — not a checker's, which only looked at its branch)
  const runId = runOf(getPage(rowId)?.props[JOB.implRun]) ?? runOf(getPage(rowId)?.props[JOB.run]);
  if (!runId) throw new Error("This job has no worker yet.");
  const p = (await d.propose?.(runId)) ?? null;
  if (p) {
    await setDelivery(rowId, p.todoId);
    jobLog(rowId, `delivery proposed: T-${p.todoId} — ${p.text}`);
  }
  return p;
}

/**
 * The user's answer to a worker's question. The worker still there: the answer goes into its session and the job is at work
 * again. The worker gone (it ended on the question): a new worker starts with the job, the question and the answer.
 */
export async function answerJob(rowId: number, answer: string, deps?: JobDeps): Promise<void> {
  const text = answer.trim();
  if (!text) throw new Error("An answer is needed.");
  if (stateOf(rowId) !== "Rückfrage") throw new Error("The job isn't asking anything.");
  const d = deps ?? (await realDeps());
  const row = getPage(rowId)!;
  const question = splitOptions(String(row.props[JOB.question] ?? "")).question;
  const runId = runOf(row.props[JOB.run]);
  const run = runId ? d.run(runId) : undefined;
  // (the chat keeps it: the question and your answer, as a feedback)
  (await import("./job-chat")).recordFeedback(rowId, runId, question, text, run?.todoId);
  // (a checker that has given its verdict and asked: its session isn't answered — it is ended; the answer goes on below)
  const verdict = verdictOf(row.props[JOB.verdict]);
  const decided = !!gateOf(row.dbId!, backColumn(row.dbId!, row.props), row.props) && !!verdict && verdict !== "blocked";
  if (decided && run && (run.status === "queued" || run.status === "running")) {
    try {
      await (await import("@/lib/work/live-actions")).liveDo(runId!, { do: "wrap-up" });
    } catch (e) {
      jobLog(rowId, "the checker's session couldn't be wrapped up", e);
    }
  }
  if (!decided && run && (run.status === "queued" || run.status === "running") && d.message && (await d.message(runId!, text)) !== false) {
    const back = backColumn(row.dbId!, row.props);
    d.answered?.(run.todoId);
    setCell(rowId, JOB.question, null);
    setState(rowId, back);
    jobLog(rowId, `→ ${back}: answered, worker W-${runId} goes on`);
    return;
  }
  if (run) d.answered?.(run.todoId);
  const extra = ["### Deine Rückfrage und die Antwort des Nutzers", `Du hattest gefragt: ${question || "(eine Rückfrage)"}`, `Die Antwort: ${text}`, "Mach damit weiter, wo du aufgehört hast (was schon getan ist, steht im Branch und auf der Seite)."].join("\n");
  // A checker asked. With its verdict already given, the answer doesn't go back to it: "changes needed" — to the implementer (the
  // report, the question and your answer with it), it checks again after that round; "approved" — on to the next checker (or to you).
  const back = backColumn(row.dbId!, row.props);
  const g = gateOf(row.dbId!, back, row.props);
  const given = g && decided ? (verdict as "pass" | "changes") : null;
  if (g && given) {
    const qa = [`### Rückfrage von „${g.gate.name}“ und die Antwort des Nutzers`, `Gefragt: ${question || "(eine Rückfrage)"}`, `Antwort: ${text}`];
    setCell(rowId, JOB.question, null);
    recordVerdict(rowId, g.gate, given, { answer: true });
    const report = String(row.props[reportProp(g.gate.id)] ?? "").trim();
    // (the answer kept with its report — the next ones read it)
    setCell(rowId, reportProp(g.gate.id), [report, "", ...qa].join("\n").trim());
    if (given === "changes") {
      // (your answer is your go-ahead: it goes back whatever the rounds before — and the log says so only when it did)
      if (await sendBack(rowId, d, g.gate.name, report, qa, true)) jobLog(rowId, `answered — ${g.gate.name} had asked for changes: back to the implementer`);
      return;
    }
    const next = g.gates[g.at + 1];
    if (next) {
      setState(rowId, next.name);
      jobLog(rowId, `answered — ${g.gate.name} had approved: → ${next.name}`);
    } else await toHumanReview(rowId, d);
    return;
  }
  // (a checker asked before it decided: it starts again in its column, with the answer)
  if (back !== "In Arbeit") {
    setState(rowId, back);
    await dispatchStage(rowId, d, { extra });
    jobLog(rowId, `answered — ${back} started again with the question and the answer`);
    return;
  }
  await dispatchJob(rowId, d, { extra, answering: true });
  jobLog(rowId, "answered — started again with the question and the answer");
}

// ---------------------------------------------------------------------------
// Agents that take the Ready column by themselves (only when you switched that on)
// ---------------------------------------------------------------------------

function startsTable() {
  const d = getSqlite();
  d.exec("create table if not exists ws_job_starts (day text not null, db_id integer not null, n integer not null, primary key (day, db_id))");
  return d;
}
const today = () => new Date().toLocaleDateString("sv-SE");
const usedToday = (dbId: number): number => ((startsTable().prepare("select n from ws_job_starts where day = ? and db_id = ?").get(today(), dbId) as { n: number } | undefined)?.n ?? 0);
const countStart = (dbId: number) => void startsTable().prepare("insert into ws_job_starts (day, db_id, n) values (?, ?, 1) on conflict(day, db_id) do update set n = n + 1").run(today(), dbId);

const pumping = new Set<number>();
const pumpAgain = new Set<number>();

/**
 * The agents of a jobs database at work: when "auto" is on, the cards in "Ready" are given to workers — in the board's order,
 * while fewer than `parallel` are at work and fewer than `perDay` were taken today. Jobs whose run ended are settled first
 * (that frees their place). Off: nothing starts by itself. `limited`: the day's limit held back a Ready card.
 */
/** Cards in "In Arbeit" with no worker, since when pumpJobs saw them. */
const orphanSince = new Map<number, number>();

export async function pumpJobs(dbId: number, deps?: JobDeps, opts: { /** Settle the ended jobs first (the scheduler's turn); a card just moved to Ready doesn't wait for that. */ settle?: boolean } = {}): Promise<{ started: number; limited: boolean }> {
  const cfg = getDatabase(dbId)?.schema.agents;
  const out = { started: 0, limited: false };
  if (!cfg?.auto) return out;
  // (a pass on its way — the scheduler's: one more right after it, so a card moved to Ready meanwhile isn't left for the next turn)
  if (pumping.has(dbId)) return (pumpAgain.add(dbId), out);
  pumping.add(dbId);
  try {
    if (opts.settle !== false) await settleJobs(deps);
    const rows = rawRows(dbId);
    const getRun = (deps ?? override)?.run ?? (await import("@/lib/work/store")).getRun;
    const running = rows.filter((r) => stateOf(r.id) === "In Arbeit" || ((stateOf(r.id) === "Planung" || !!gateOf(dbId, stateOf(r.id), r.cells)) && liveRun(r.cells[JOB.run], getRun))).length;
    // A team's checker columns: a card there without its checker at work (the server was restarted meanwhile) — taken again.
    for (const r of rows.filter((x) => !!gateOf(dbId, stateOf(x.id), x.cells) && !liveRun(x.cells[JOB.run], getRun))) {
      try {
        await dispatchStage(r.id, deps);
        out.started++;
      } catch (e) {
        if (!(e instanceof JobBusy)) failJob(r.id, (e as Error).message || String(e), e);
      }
    }
    if (cfg.planning)
      for (const r of rows.filter((x) => stateOf(x.id) === "Planung" && !liveRun(x.cells[JOB.run], getRun))) {
        if (running + out.started >= cfg.parallel) break;
        try {
          await dispatchJob(r.id, deps);
          countStart(dbId);
          out.started++;
        } catch (e) {
          if (!(e instanceof JobBusy)) failJob(r.id, (e as Error).message || String(e), e);
        }
      }
    // A card dragged into "In Arbeit" by hand has no worker (the agents took only Ready): after a minute with none, it gets one, as if it were Ready.
    // (a minute: a card sent back from review sets "In Arbeit" first and starts its worker a moment later — not twice)
    const orphans = rows.filter((x) => stateOf(x.id) === "In Arbeit" && !liveRun(x.cells[JOB.run], getRun));
    for (const id of [...orphanSince.keys()]) if (!orphans.some((x) => x.id === id)) orphanSince.delete(id);
    const taken = orphans.filter((x) => {
      const since = orphanSince.get(x.id) ?? Date.now();
      orphanSince.set(x.id, since);
      return Date.now() - since >= 60_000;
    });
    for (const r of taken) {
      if (running - orphans.length + out.started >= cfg.parallel) break;
      try {
        orphanSince.delete(r.id);
        jobLog(r.id, "in „In Arbeit“ without a worker — an agent takes it");
        // (no instruction came with the move: the agent looks for the open feedback itself — merge request threads, comments on the ticket)
        await (await import("./job-chat")).sendJobChat(
          r.id,
          { text: "Die Karte wurde von Hand zurück nach „In Arbeit“ geschoben. Hol die offenen Rückmeldungen ab — Kommentare in den Merge-Requests (mr_comments, nur offene Threads) und im Ticket (todo_context), Anmerkungen auf der Seite — und setz sie um. Gibt es nichts Offenes, frag mit todo_needs_input, was zu tun ist.", mode: "work" },
          deps,
        );
        out.started++;
      } catch (e) {
        if (!(e instanceof JobBusy)) failJob(r.id, (e as Error).message || String(e), e);
      }
    }
    const used = usedToday(dbId);
    for (const r of rows.filter((x) => stateOf(x.id) === "Ready")) {
      if (running + out.started >= cfg.parallel) break;
      if (used + out.started >= cfg.perDay) {
        out.limited = true;
        break;
      }
      try {
        await dispatchJob(r.id, deps);
        countStart(dbId);
        out.started++;
      } catch (e) {
        // Taken by someone else meanwhile (a second server process, the click): not a failure of the job.
        if (e instanceof JobBusy || stateOf(r.id) === "In Arbeit") {
          jobLog(r.id, `taken by another taker meanwhile (${(e as Error).message})`);
          continue;
        }
        failJob(r.id, (e as Error).message || String(e), e);
      }
    }
  } finally {
    pumping.delete(dbId);
    if (pumpAgain.delete(dbId)) setTimeout(() => void pumpJobs(dbId, deps, { settle: false }).catch((e) => console.error("[jobs]", e)), 0);
  }
  return out;
}

/** A card moved into Ready (a change of a job's status): the agents of that database take it, when they are on. */
export function afterJobChange(rowId: number, propId: string): void {
  if (propId !== JOB.status) return;
  const row = getPage(rowId);
  const db = row?.dbId ? getDatabase(row.dbId) : null;
  if (!row || !db?.schema.jobs) return;
  const state = stateOf(rowId);
  // Jira following the board by itself (switched on for the board): the ticket moved where its column says — only forward, never back.
  if (db.schema.agents?.jiraAuto && !override) {
    setTimeout(() => {
      void (async () => {
        const st = await import("./after-stages");
        if (stateOf(rowId) !== state) return;
        const offer = st.jiraMoveOffer(rowId);
        if (offer?.to && !offer.create) await st.moveJiraAsBoard(rowId, { auto: true });
      })().catch((e) => jobLog(rowId, "Jira couldn't follow the board", e));
    }, 0);
  }
  // A card come into a stage after review: its steps start over, the first one at once.
  const after = db.schema.agents?.after?.find((x) => x.name === state);
  if (after) {
    setTimeout(() => {
      void (async () => {
        const st = await import("./after-stages");
        // (moved on meanwhile — by its own steps, by you: this start is over)
        if (stateOf(rowId) !== after.name) return;
        st.resetStage(rowId, after);
        await st.settleAfter(rowId, row.dbId!, await jobDeps());
      })().catch((e) => jobLog(rowId, "its stage couldn't start", e));
    }, 0);
    return;
  }
  // A card in a team checker's column without one at work (it came from the implementer, from the checker before, or you moved it): its checker takes it.
  if (gateOf(row.dbId!, state, row.props)) {
    setTimeout(() => {
      void (async () => {
        const getRun = override?.run ?? (await import("@/lib/work/store")).getRun;
        const now = getPage(rowId);
        if (!gateOf(row.dbId!, stateOf(rowId), now?.props)) return;
        // (moved on by you while the checker of another column is still at it — Code Review skipped, a colleague reviewed it already: that
        // checker is stopped, this column's starts now instead of after it)
        const stage = String(now?.props[JOB.stage] ?? "");
        const runId = runOf(now?.props[JOB.run]);
        if (runId && liveRun(now?.props[JOB.run], getRun) && stage && stage !== stateOf(rowId) && gateOf(row.dbId!, stage, now?.props)) {
          const d = await jobDeps();
          const run = d.run(runId);
          try {
            d.cancel?.(runId);
          } catch (e) {
            jobLog(rowId, `W-${runId} couldn't be stopped`, e);
          }
          if (run) d.closeTodo(run.todoId);
          setCell(rowId, JOB.stage, null);
          jobLog(rowId, `${stage} skipped by you — W-${runId} stopped`);
        } else if (liveRun(now?.props[JOB.run], getRun)) return;
        await dispatchStage(rowId);
      })().catch((e) => (e instanceof JobBusy ? undefined : failJob(rowId, (e as Error).message || String(e), e)));
    }, 0);
    return;
  }
  // Moved into "In Arbeit" by you after a checker asked for changes (no one at work, the row names the checker's run): the implementer
  // goes on with the findings. (Zeff's own moves into "In Arbeit" name the implementer's run, or one at work: nothing to do.)
  if (state === "In Arbeit" && checkersRun(row.dbId!, row.props, runOf(row.props[JOB.run]))) {
    setTimeout(() => {
      void (async () => {
        const getRun = override?.run ?? (await import("@/lib/work/store")).getRun;
        const now = getPage(rowId);
        if (!now || stateOf(rowId) !== "In Arbeit" || liveRun(now.props[JOB.run], getRun) || !checkersRun(now.dbId!, now.props, runOf(now.props[JOB.run]))) return;
        await findingsToImplementer(rowId);
      })().catch((e) => (e instanceof JobBusy ? undefined : failJob(rowId, (e as Error).message || String(e), e)));
    }, 0);
    return;
  }
  if (state === "Planung" && db.schema.agents?.planning && !runOf(row.props[JOB.run])) {
    setTimeout(() => void dispatchJob(rowId).catch((e) => (e instanceof JobBusy ? undefined : failJob(rowId, (e as Error).message || String(e), e))), 0);
    return;
  }
  if (!db.schema.agents?.auto || state !== "Ready") return;
  // (taken at once — the ended jobs are settled by the scheduler's next turn, not before this one starts)
  setTimeout(() => void pumpJobs(row.dbId!, undefined, { settle: false }).catch((e) => console.error("[jobs]", e)), 0);
}

/** Every jobs database with its agents on — the scheduler's turn (settles the ended jobs, takes what is Ready). */
export async function runAutoJobs(): Promise<number> {
  // (every board kept in step with its workers — those you went on with in the Code tab too — not only the ones whose agents are on)
  await settleJobs().catch((e) => console.error("[jobs] settling", e));
  const ids = (getSqlite().prepare("select id from ws_pages where kind = 'database' and archived_at is null").all() as { id: number }[]).filter((x) => getDatabase(x.id)?.schema.agents?.auto);
  let n = 0;
  for (const { id } of ids) n += (await pumpJobs(id)).started;
  return n;
}

/** A row's job on an agent board (it was sent there): where it stands — for the card on the board it came from (a Jira board). */
export type AgentJobChip = { dbId: number; rowId: number; board: string; state: string; run?: string; runStatus?: string; provider?: string; model?: string | null; todos?: { done: number; total: number }; /** Its worker waits for you (a permission, a question). */ waiting?: string; /** Its worker is at work right now. */ busy?: boolean };

/** The jobs these rows were sent to (one each: the newest), with their state, their worker and the ticket's todos ticked. */
export async function agentJobsOf(rowIds: number[]): Promise<Record<number, AgentJobChip>> {
  if (!rowIds.length) return {};
  const out: Record<number, AgentJobChip> = {};
  let links: { target_row: number; source_row: number; target_db: number }[] = [];
  try {
    links = getSqlite()
      .prepare(`select target_row, source_row, target_db from ws_row_links where source_row in (select value from json_each(?)) order by created_at`)
      .all(JSON.stringify(rowIds)) as typeof links;
  } catch {
    return {};
  }
  const { getRun } = await import("@/lib/work/store");
  const { ticketExtras } = await import("@/lib/items/tickets");
  // (each job, board, run and ticket read once for all the rows — per row, a Jira board of 150 cards read the whole Lage 150 times)
  const jobsOf = pageHeads(links.map((l) => l.target_row));
  const dbs = new Map<number, ReturnType<typeof getDatabase>>();
  const dbOf = (id: number) => (dbs.has(id) ? dbs.get(id)! : (dbs.set(id, getDatabase(id)), dbs.get(id)!));
  const runIds = new Map(links.map((l) => [l.target_row, runOf(jobsOf.get(l.target_row)?.props[JOB.run])]));
  const runs = new Map([...new Set([...runIds.values()].filter((x): x is number => !!x))].map((id) => [id, getRun(id)]));
  const tickets = [...new Set([...runs.values()].flatMap((r) => (r?.ticket?.trim() ? [r.ticket.trim().toUpperCase()] : [])))];
  const extras = tickets.length ? ticketExtras(tickets) : {};
  for (const l of links) {
    const db = dbOf(l.target_db);
    const job = jobsOf.get(l.target_row);
    if (!db?.schema.jobs || !job || job.archivedAt) continue;
    const state = job.dbId ? stateIn(job.props, dbOf(job.dbId)?.schema) : undefined;
    if (!state) continue;
    const runId = runIds.get(l.target_row);
    const run = runId ? runs.get(runId) : undefined;
    const ticket = run?.ticket?.trim().toUpperCase();
    const todos = ticket ? (extras[ticket]?.todos ?? []) : [];
    out[l.source_row] = {
      dbId: l.target_db,
      rowId: l.target_row,
      board: db.page.title,
      state,
      ...(runId ? { run: `W-${runId}` } : {}),
      ...(run ? { runStatus: run.status, provider: run.provider, model: run.model ?? null, busy: await runBusy(run) } : {}),
      ...(await (async () => {
        if (!run || (run.status !== "running" && run.status !== "queued")) return state === "Rückfrage" ? { waiting: String(job.props[JOB.question] ?? "") || "?" } : {};
        try {
          const live = await import("@/lib/work/live-driver");
          const { t } = await import("@/lib/i18n/server");
          const ask = live.liveSessionView(run.id)?.session.asks?.[0];
          if (ask) return { waiting: live.askTitle(ask, t) };
          const cv = (await import("@/plugins/copilot-cli/live-state")).liveView(run.id);
          return cv?.permission ? { waiting: cv.permission.title } : cv && !cv.busy && cv.waiting ? { waiting: t("waits for your reply") } : {};
        } catch {
          return {};
        }
      })()),
      ...(todos.length ? { todos: { done: todos.filter((x) => x.status === "done").length, total: todos.length } } : {}),
    };
  }
  return out;
}
