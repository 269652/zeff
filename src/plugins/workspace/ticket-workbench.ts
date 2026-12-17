import { getSqlite } from "@/db";
import { deployWait } from "./deploy-wait";
import { jiraToMarkdown } from "@/lib/jira/rest";
import { acChecks } from "./ac-checks";
import { earlierResults } from "./earlier-results";
import { cellText } from "./model";
import { getDatabase, getPage } from "./store";

/**
 * A ticket's workbench: everything that takes it from Ready to done in one place — where it stands (the stages of its agent board, or its
 * Jira status), the one thing to do next (the job's own panel: approve the plan, answer, check again, deliver), its acceptance criteria,
 * the test guide, and ONE timeline of all that happened to it: Jira comments and status changes, scope changes, the agents' runs and what
 * they changed in the code, the checkers' reports and verdicts, merge requests, todos and the time booked. Read live from where each of these
 * is kept (no index to wait for). For a Jira board's row and for its job on an agent board alike — each finds the other through their link.
 */

export type TimelineKind = "comment" | "source" | "status" | "scope" | "agent" | "review" | "code" | "mr" | "todo" | "time" | "field";
export type TimelineItem = { id: string; at: string; kind: TimelineKind; title: string; body?: string; by?: string; url?: string; verdict?: "pass" | "changes"; /** Code changed: its files with + / −. */ files?: { path: string; delta: string }[]; /** A Jira comment: its id and ticket, and whether it is marked done (resolved) in Zeff. */ comment?: { id: string; ticket: string; resolved: boolean }; /** What it is as a todo's source ("jira-comment:…", "gitlab:…": lib/todos/shared.ts sourceKey) — and the todos (their numbers) it led to. */ ref?: string; todos?: number[]; /** Its body is Markdown (shown formatted). */ markdown?: boolean };
export type WorkStage = { name: string; state: "done" | "now" | "next"; verdict?: "pass" | "changes"; /** A stage's step that failed (where the stage stands, ✗) or was skipped — dismissed, not asked (past it, not done). */ ended?: "failed" | "skipped"; asking?: boolean; /** It waits on something outside (the pipeline, the deploy to test …) — or for your merge. */ waits?: import("./deploy-wait").DeployWait; /** The Jira column the board maps it to; `jiraHere`: Jira stands there now. */ jira?: string; jiraHere?: boolean };
/** A stage of the way with its own steps: done (folded into one badge), now (its steps shown), next. */
export type StageGroup = WorkStage & { steps: WorkStage[] };
export type Workbench = {
  key: string | null;
  title: string;
  /** The Jira ticket: what the sync knows. */
  jira: { status: string | null; url: string | null; type: string | null; priority: string | null; assignee: string | null; sprint: string | null } | null;
  /** Its job on an agent board (none: not sent to the agents yet). */
  job: { rowId: number; dbId: number; board: string; state: string; /** The board's stages after review, in order (none: it has none). */ after: string[]; /** Its checkers' columns, in order (Code Review, QA …). */ gates: string[]; /** "Rückfrage": the column it asked from. */ asking?: string } | null;
  /** The agent boards it could be sent to (no job yet). */
  boards: { id: number; title: string }[];
  stages: WorkStage[];
  /** The way as stages (Umsetzung, the stages after review, Fertig), each with its own steps — the rail. */
  groups: StageGroup[];
  /** The code project its work goes to (its environments: test, live …) — none: no repo known for the ticket. */
  repo: { id: number; name: string } | null;
  description: string | null;
  criteria: string[];
  /**
   * What the newest check found per criterion (null: not checked), who it was and the run that checked — none yet: null. The newest: a check
   * on the test system in a stage after review once one started, else the last checker (QA). `live`: that check runs now — its ticks start
   * empty and fill in as it reports them.
   */
  checks: { by_name: string; run: number | null; by: ({ ok: boolean; note: string } | null)[]; live?: boolean } | null;
  /**
   * A merge an open todo on the ticket offers (its action — a colleague said it can be merged): the next step's button runs it, then moves
   * the job on into `then`, the column after the one it is in (QA after Code Review, the first stage after your review …). `todo: 0`: no
   * todo offers it — the job's own merge request, open and its checks through (it waits in "Zur Prüfung": QA approved, by its checker or by
   * you); a colleague's approval given elsewhere (a chat) is then your click. None: null.
   */
  merge: { todo: number; index: number; ref: string; text: string; then: string | null } | null;
  /** What plugins put into a ticket's detail view (their manifests' ticketPanels): a block of their packages each, given the ticket. */
  panels: { key: string; block: string; weight: number; why: string; plugin: string }[];
  booked: number;
  /** How many time bookings those minutes are. */
  bookings: number;
  timeline: TimelineItem[];
};

const q = <T>(sql: string, ...args: unknown[]): T[] => {
  try {
    return getSqlite().prepare(sql).all(...args) as T[];
  } catch {
    return []; // (a plugin's table not there: nothing from it)
  }
};

/** The rows of a ticket: its Jira board row (the source) and its job (the newest copy on an agent board). */
function rowsOf(rowId: number): { src: number | null; job: number | null } {
  const row = getPage(rowId);
  const db = row?.dbId ? getDatabase(row.dbId) : null;
  if (db?.schema.jobs) {
    const src = q<{ source_row: number }>("select source_row from ws_row_links where target_row = ?", rowId)[0]?.source_row ?? null;
    return { src, job: rowId };
  }
  const jobs = q<{ target_row: number; target_db: number }>("select target_row, target_db from ws_row_links where source_row = ? order by created_at desc", rowId);
  const job = jobs.find((l) => getDatabase(l.target_db)?.schema.jobs && !getPage(l.target_row)?.archivedAt)?.target_row ?? null;
  return { src: rowId, job };
}

/** A cell by its property's name (the Jira board's Status, Priority …) as text. */
function cellByName(rowId: number | null, ...names: string[]): string | null {
  const row = rowId ? getPage(rowId) : null;
  const db = row?.dbId ? getDatabase(row.dbId) : null;
  if (!row || !db) return null;
  for (const n of names) {
    const p = db.schema.properties.find((x) => x.name.toLowerCase() === n.toLowerCase() || x.id === n);
    if (p) {
      const v = cellText(p, row.props[p.id]).trim();
      if (v) return v;
    }
  }
  return null;
}

/** The acceptance criteria in a ticket's description: the list under a heading that names them, else its checkbox list. */
export function acceptanceCriteria(md: string): string[] {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let inSection = false;
  for (const line of lines) {
    const l = line.trim();
    if (/^(#{1,6}\s*|\*\*|h\d\.\s*)?(akzeptanzkriterien|acceptance criteria|ac)\b/i.test(l.replace(/[*:]/g, (c) => (c === ":" ? "" : c)))) {
      inSection = true;
      continue;
    }
    if (inSection && (/^#{1,6}\s/.test(l) || /^h\d\.\s/.test(l) || (/^\*\*[^*]+\*\*:?$/.test(l) && out.length))) break;
    const item = /^(?:[-*•#]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+)$/.exec(l);
    if (inSection && item) out.push(item[1].trim());
  }
  if (out.length) return out.slice(0, 30);
  return lines.flatMap((x) => /^\s*[-*]\s+\[[ xX]\]\s+(.+)$/.exec(x)?.[1]?.trim() ?? []).slice(0, 30);
}

/** "path | 54 +++++---" lines of a git summary: its files with their change. */
function filesOf(git: string | null): { path: string; delta: string }[] {
  if (!git) return [];
  return git
    .split(/\r?\n/)
    .flatMap((l) => {
      const m = /^\s*(.+?)\s+\|\s+(\d+\s*[+-]*|Bin.*)$/.exec(l);
      return m ? [{ path: m[1].trim(), delta: m[2].trim() }] : [];
    })
    .slice(0, 40);
}

const JOB_NOISE = /^(Worker|Stufe|Umsetzung \(Worker\)|Runden|Urteile|Plan-Schritte|Auslieferung|Ausgelöst von|Status)$/;
const SRC_FIELDS = /^(Status|Priority|Type|Assignee|Sprint|title|text)$/i;

/** A long link's words: its host and the start of its path ("figma.com/design/MaS00sSI…/BMG-Relaunch"). */
function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    const p = x.pathname.split("/").filter(Boolean).map((s) => (s.length > 14 ? `${s.slice(0, 10)}…` : s));
    return [x.hostname.replace(/^www\./, ""), ...p.slice(0, 3)].join("/");
  } catch {
    return u;
  }
}

/**
 * A Jira comment as Markdown for the timeline: Jira's wiki marks (bold, lists, code, quotes, [text|url]) converted, a bare [https://…] a link,
 * a mention [~name] as @name, an attached picture (!name.png|thumbnail!) named — and Windows line ends gone.
 */
export function jiraForDisplay(body: string): string {
  const s = body
    .replace(/\r\n?/g, "\n")
    .replace(/\[~(?:accountid:)?([^\]\s]+)\]/g, "@$1")
    .replace(/!([^!\n|]+\.(?:png|jpe?g|gif|webp|svg))(?:\|[^!\n]*)?!/gi, "🖼 $1")
    .replace(/\[(https?:\/\/[^\]|\s]+)\](?!\()/g, (_, u: string) => `[${shortUrl(u)}](${u})`);
  return jiraToMarkdown(s);
}

/**
 * The newest check of a job's acceptance criteria. A check on the test system (an agent step of a stage after review, up to the stage the
 * job is in) once one started: while it runs (or waits for its turn) its ticks start empty and fill in from what it says; one done that
 * ticked none leaves the one before. Else the last checker (QA — a review's checkers too, on a board without a team): at it again, it
 * starts empty the same way; done, its report counts once its verdict for this round is there — and past the checkers (your review, the
 * stages after), until a new round of implementation clears it. None: null.
 */
async function newestCheck(rowId: number, dbId: number, state: string, verdicts: Record<string, string>): Promise<{ name: string; report: string; run?: number; live?: boolean } | null> {
  const jobs = await import("./jobs");
  const st = await import("./after-stages");
  const props = getPage(rowId)?.props ?? {};
  const stages = st.afterStages(dbId);
  const at = state === "Fertig" ? stages.length - 1 : stages.findIndex((s) => s.name === state);
  if (at >= 0) {
    const states = st.stepStates(rowId);
    const started = stages
      .slice(0, at + 1)
      .flatMap((stage) => stage.steps.filter((x) => x.kind === "agent").map((step) => ({ stage, step, s: states[`${stage.id}.${step.id}`] })))
      .filter((x) => x.s && x.s.s !== "open" && x.s.s !== "skipped");
    for (const c of started.reverse()) {
      const run = c.s!.run;
      if (c.s!.s === "running" || c.s!.s === "waiting") return { name: c.step.name, report: run ? await saidBy(run) : "", ...(run ? { run } : {}), live: true };
      const report = String(props[jobs.stepProp(c.stage.id, c.step.id)] ?? "");
      if (acChecks(report).size) return { name: c.step.name, report, ...(run ? { run } : {}) };
    }
  }
  const last = jobs.gatesFor(dbId, props).at(-1);
  if (!last) return null;
  if (state === last.name) {
    const id = jobs.runOf(props[jobs.JOB.run]);
    const status = id ? (await jobs.jobDeps()).run(id)?.status : undefined;
    if (id && (status === "queued" || status === "running")) return { name: last.name, report: await saidBy(id), run: id, live: true };
  }
  const report = String(props[jobs.reportProp(last.id)] ?? "");
  const past = state === "Zur Prüfung" || state === "Fertig" || at >= 0;
  return verdicts[last.id] || (past && report.trim()) ? { name: last.name, report } : null;
}

/** The column after the one a job is in, on its way — its checkers', your review, the stages after it. None: before the checkers, or past the last. */
async function columnAfter(jobRow: number, dbId: number, state: string): Promise<string | null> {
  const jobs = await import("./jobs");
  const order = [...jobs.gatesFor(dbId, getPage(jobRow)?.props).map((g) => g.name), "Zur Prüfung", ...(await import("./after-stages")).afterStages(dbId).map((s) => s.name)];
  const at = order.indexOf(state);
  return at >= 0 && at < order.length - 1 ? order[at + 1] : null;
}

/** The newest open todo on the ticket whose actions merge its merge request (gitlab-merge), for the next step's button. */
async function mergeOffer(key: string | null, job: Workbench["job"]): Promise<Workbench["merge"]> {
  const own = async () => {
    const mr = job ? await ownMr(job.rowId) : null;
    return mr && job ? { todo: 0, index: 0, ref: `!${mr.iid}`, text: "", then: await columnAfter(job.rowId, job.dbId, job.state) } : null;
  };
  // (no ticket — a merge request's review: only its own merge request)
  if (!key || !(await import("@/plugins/state")).isInstalled("todos")) return own();
  const { listTodos } = await import("@/lib/todos/store");
  const open = listTodos({ ticket: key, status: "open", byWorker: false })
    .filter((x) => !x.mergedInto)
    .sort((a, b) => b.id - a.id);
  for (const todo of open) {
    const index = todo.ops.findIndex((o) => o.type === "gitlab-merge");
    if (index < 0) continue;
    const op = todo.ops[index] as { iid?: number | string };
    return { todo: todo.id, index, ref: `!${op.iid ?? "?"}`, text: todo.text, then: job ? await columnAfter(job.rowId, job.dbId, job.state) : null };
  }
  return own();
}

/**
 * A job's own merge request to merge on your click (no todo offers it): open, not merged, and the job's checks through — it waits in
 * "Zur Prüfung" (QA approved it, or you did). None: null.
 */
async function ownMr(jobRow: number): Promise<{ project: string; iid: number } | null> {
  const jobs = await import("./jobs");
  const state = jobs.stateOf(jobRow);
  const row = getPage(jobRow);
  if (state !== "Zur Prüfung" || !row) return null;
  // (a merge request's review — checked, and approved by a colleague elsewhere: the merge request it reviews, unless GitLab has it merged or closed)
  const rv = jobs.reviewOf(row.props);
  if (rv) return reviewMergeable(rv, q<{ state: string | null }>("select state from gitlab_items where kind = 'mr' and url = ? limit 1", rv.url)[0]?.state ?? null);
  return ownMergeable(state, (await jobs.jobPanels([{ id: jobRow, cells: row.props }]))[jobRow]);
}
/** The merge request a review job checked, to merge: on GitLab, not merged or closed as far as the sync knows (`state`: its state there; null: unknown). */
export function reviewMergeable(rv: Pick<import("./jobs").ReviewTarget, "host" | "project" | "iid">, state: string | null): { project: string; iid: number } | null {
  if (rv.host !== "gitlab" || (state && !/opened/i.test(state))) return null;
  return { project: rv.project, iid: rv.iid };
}
/** Whether a job's panel shows its own merge request open to merge — in "Zur Prüfung", on GitLab, opened, not merged. */
export function ownMergeable(state: string, panel: Pick<import("./jobs").JobPanel, "mrPipeline" | "links" | "review"> | undefined): { project: string; iid: number } | null {
  const mr = panel?.mrPipeline;
  if (state !== "Zur Prüfung" || panel?.review || !mr || mr.host !== "gitlab" || mr.merged || !/opened/i.test(panel?.links?.mr?.state ?? "")) return null;
  return { project: mr.project, iid: mr.iid };
}

/**
 * The merge an open todo on the ticket offers, run by your click on its next step (as the todo's own button runs it) — then its job on into
 * the column after the one it is in, whose checker or steps start there (QA after Code Review; Testing after your review, which waits for
 * the test system). `rowId`: the ticket's row or its job. { ok, message, moved } or { ok: false, error }.
 */
export async function mergeFromNextStep(rowId: number, todoId: number, index: number): Promise<{ ok: true; message: string; moved: string | null } | { ok: false; error: string }> {
  const { t } = await import("@/lib/i18n/server");
  const { src, job } = rowsOf(rowId);
  const key = (cellByName(src, "ticketkey", "Key") ?? cellByName(job, "ticketkey", "Key") ?? "").toUpperCase();
  // (no todo: the job's own merge request, its checks through — merged as GitLab's merge would, on this click)
  if (Number(todoId) === 0) {
    const own = job ? await ownMr(job) : null;
    if (!own || !job) return { ok: false, error: t("There is no open merge request of this job to merge (any more).") };
    let message: string;
    try {
      const run = (await import("@/plugins/actions/run")).RUNNERS["gitlab-merge"];
      if (!run) throw new Error(t("GitLab isn't installed."));
      message = (await run({ type: "gitlab-merge", project: own.project, iid: own.iid, source: "" }, { todo: null, note: () => {} } as never)).what;
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    const jobs = await import("./jobs");
    jobs.jobLog(job, `⎇ !${own.iid} merged (your click)`);
    const jobDb = getPage(job)?.dbId;
    const next = jobDb ? await columnAfter(job, jobDb, jobs.stateOf(job) ?? "") : null;
    if (next) jobs.moveJob(job, next);
    return { ok: true, message, moved: next };
  }
  const { getTodo } = await import("@/lib/todos/store");
  const todo = getTodo(Number(todoId));
  if (!todo || todo.status !== "open" || todo.ops[Number(index)]?.type !== "gitlab-merge") return { ok: false, error: t("That merge isn't on an open todo (any more).") };
  if (!key || ((todo.ticket ?? "").toUpperCase() !== key && !todo.alsoTickets.map((x) => x.toUpperCase()).includes(key))) return { ok: false, error: t("That todo isn't on this ticket.") };
  let message: string;
  try {
    message = (await (await import("@/plugins/todos/engine")).runOpsAsYou(todo.id, [Number(index)])).message;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  // (merged: the job on — its next column's checker or steps take it from there)
  let moved: string | null = null;
  const jobDb = job ? getPage(job)?.dbId : null;
  if (job && jobDb) {
    const jobs = await import("./jobs");
    const next = await columnAfter(job, jobDb, jobs.stateOf(job) ?? "");
    if (next) {
      jobs.moveJob(job, next);
      moved = next;
    }
  }
  return { ok: true, message, moved };
}

/** What a worker said so far (its own words — not what it was told), for the ticks it gives while it works. Read at most every few seconds. */
const said = new Map<number, { at: number; text: string }>();
async function saidBy(runId: number): Promise<string> {
  const had = said.get(runId);
  if (had && Date.now() - had.at < 4000) return had.text;
  let text = "";
  try {
    text = (await import("@/lib/work/log")).readLog(runId).lines.flatMap((l) => (l.k === "say" ? [l.text] : [])).join("\n");
  } catch {
    // (no log yet: nothing said)
  }
  if (said.size > 50) said.clear();
  said.set(runId, { at: Date.now(), text });
  return text;
}

export async function ticketWorkbench(rowId: number): Promise<Workbench> {
  let { src, job } = rowsOf(rowId);
  let jobRow = job ? getPage(job) : null;
  // (a merge request's review whose ticket isn't on it yet — sent before that was done, or its key read later: taken now from the one it
  // names or you chose, and linked to that ticket's row)
  const rv = jobRow ? (await import("./jobs")).reviewOf(jobRow.props) : null;
  if (rv && jobRow && !src && !cellByName(job, "ticketkey", "Key")) {
    const jr = await import("./job-review");
    if (jr.reviewTicket(rv)) {
      await jr.keyReviewRow(jobRow.id, rv).catch(() => {});
      ({ src, job } = rowsOf(rowId));
      jobRow = job ? getPage(job) : null;
    }
  }
  const srcRow = src ? getPage(src) : null;
  const jobDb = jobRow?.dbId ? getDatabase(jobRow.dbId) : null;
  const key = (cellByName(src, "ticketkey", "Key") ?? cellByName(job, "ticketkey", "Key") ?? null)?.toUpperCase() ?? null;
  const ticket = key ? q<{ summary: string; status: string | null; url: string | null; issue_type: string | null; priority: string | null; assignee: string | null; description: string | null }>("select summary, status, url, issue_type, priority, assignee, description from jira_tickets where key = ?", key)[0] : undefined;

  // ---- where it stands: its agent board's columns (from Ready to Fertig), the one it is in now
  const jobs = await import("./jobs");
  let stages: WorkStage[] = [];
  let groups: StageGroup[] = [];
  let checked: { name: string; report: string; run?: number; live?: boolean } | null = null;
  let jobInfo: Workbench["job"] = null;
  if (jobRow && jobDb) {
    const state = jobs.stateOf(jobRow.id) ?? "Eingang";
    jobInfo = { rowId: jobRow.id, dbId: jobDb.page.id, board: jobDb.page.title, state, after: (jobDb.schema.agents?.after ?? []).map((x) => x.name), gates: jobs.gatesFor(jobDb.page.id, jobRow.props).map((g) => g.name), ...(state === "Rückfrage" && jobRow.props[jobs.JOB.stage] ? { asking: String(jobRow.props[jobs.JOB.stage]) } : {}) };
    const names = (jobDb.schema.properties.find((p) => p.id === jobs.JOB.status)?.options ?? []).map((o) => o.name).filter((n) => !["Eingang", "Offen", "Rückfrage", "Fehlgeschlagen"].includes(n));
    // (asking you: it stands where it asked from)
    const at = state === "Rückfrage" ? String(jobRow.props[jobs.JOB.stage] ?? "") || "In Arbeit" : state === "Fehlgeschlagen" || state === "Eingang" || state === "Offen" ? "" : state;
    const now = names.indexOf(at);
    let verdicts: Record<string, "pass" | "changes"> = {};
    try {
      verdicts = JSON.parse(String(jobRow.props[jobs.JOB.verdicts] ?? "{}")) as typeof verdicts;
    } catch {
      // none
    }
    checked = await newestCheck(jobRow.id, jobDb.page.id, state, verdicts);
    const byName = Object.fromEntries((jobDb.schema.agents?.team ?? []).map((a) => [a.name, verdicts[a.id]]));
    stages = names.map((name, i) => ({ name, state: now < 0 ? "next" : i < now ? "done" : i === now ? "now" : "next", ...(byName[name] ? { verdict: byName[name] } : {}), ...(i === now && state === "Rückfrage" ? { asking: true } : {}) }));
    // The way as stages, each with its own steps: Umsetzung (its columns, Planung … Zur Prüfung), each stage after review (its steps), Fertig.
    const after = jobDb.schema.agents?.after ?? [];
    const afterNames = after.map((x) => x.name);
    const map = jobDb.schema.agents?.jira ?? {};
    const st = await import("./after-stages");
    const jiraStatus = st.jiraOfJob(jobRow.id)?.status?.trim().toLowerCase() ?? "";
    const jiraOf = (...cols: string[]) => {
      const col = cols.map((c) => map[c]).find(Boolean);
      return col ? { jira: col, ...(jiraStatus === col.trim().toLowerCase() ? { jiraHere: true } : {}) } : {};
    };
    const impl = stages.filter((s) => !afterNames.includes(s.name) && s.name !== "Fertig" && s.name !== "Obsolete");
    const inStage = afterNames.indexOf(state);
    const finished = state === "Fertig";
    // (group 0 the implementation, 1… the stages after review)
    const groupState = (i: number): WorkStage["state"] => {
      if (finished) return "done";
      if (inStage >= 0) return i < inStage + 1 ? "done" : i === inStage + 1 ? "now" : "next";
      return i === 0 && impl.some((s) => s.state !== "next") ? "now" : "next";
    };
    // (in a later stage the implementation's columns all count as done)
    if (inStage >= 0 || finished) for (const s of impl) s.state = "done";
    const states = st.stepStates(jobRow.id);
    // The merge request is a step of its own at the end of the implementation: it waits for a colleague's approval, then for the merge.
    if (after.length || finished) {
      const mr = (await jobs.jobPanels([{ id: jobRow.id, cells: jobRow.props }]))[jobRow.id]?.links?.mr ?? null;
      const mrState = mr?.state ?? "";
      const open = /opened/i.test(mrState);
      const mrDone = /merged/i.test(mrState) || inStage >= 0 || finished;
      const by = /approved \(([^)]+)\)/i.exec(mrState)?.[1];
      impl.push({ name: by && open && !mrDone ? `Merge request (${by})` : "Merge request", state: mrDone ? "done" : open ? "now" : "next", ...(open && !mrDone ? { waits: /approved/i.test(mrState) ? ("merge" as const) : ("approval" as const) } : {}) });
      // (the merge request is open: your own review is behind it)
      if (open && !mrDone) for (const s of impl) if (s.name === "Zur Prüfung") s.state = "done";
    }
    groups = [
      { name: "Umsetzung", state: groupState(0), ...jiraOf("In Arbeit", "Planung"), ...(impl.some((s) => s.asking) ? { asking: true } : {}), steps: impl },
      ...after.map((a, i) => ({
        name: a.name,
        state: groupState(i + 1),
        ...jiraOf(a.name),
        steps: a.steps.map((s): WorkStage => {
          const st = states[`${a.id}.${s.id}`];
          const x = st?.s;
          const waits = st ? deployWait({ kind: s.kind, s: st.s, deploy: st.deploy }) : null;
          return { name: s.name, state: x === "done" || x === "skipped" ? "done" : x === "running" || x === "waiting" || x === "failed" ? "now" : "next", ...(x === "failed" || x === "skipped" ? { ended: x } : {}), ...(waits ? { waits } : {}) };
        }),
      })),
      { name: "Fertig", state: finished ? "now" : "next", ...jiraOf("Fertig"), steps: [] },
    ];
  }
  const repoHit = key ? (await import("@/lib/repos")).repoForTicket(key)?.repo : null;
  const repo = repoHit ? { id: repoHit.id, name: repoHit.name } : null;
  const boards = jobInfo ? [] : q<{ id: number }>("select id from ws_pages where kind = 'database' and archived_at is null").flatMap((x) => (getDatabase(x.id)?.schema.jobs ? [{ id: x.id, title: getDatabase(x.id)!.page.title }] : []));

  // ---- the timeline
  const items: TimelineItem[] = [];
  const push = (x: TimelineItem) => x.at && items.push(x);
  if (key) {
    const jcs = q<{ id: string; author: string | null; at: string; body: string }>("select id, author, at, body from jira_comments where ticket = ? order by at desc limit 40", key);
    // (each with whether it is done: an open one is what someone still waits for)
    const done = (await import("@/lib/resolved")).resolvedCommentIds(jcs.map((c) => c.id));
    for (const c of jcs)
      push({ id: `jc${c.id}`, at: c.at, kind: "comment", title: "Kommentar in Jira", by: c.author ?? undefined, body: jiraForDisplay(c.body).slice(0, 3000), markdown: true, ...(ticket?.url ? { url: ticket.url } : {}), comment: { id: c.id, ticket: key, resolved: done.has(c.id) }, ref: `jira-comment:${c.id}` });
    for (const g of q<{ key: string; kind: string; title: string; body: string | null; author: string | null; state: string | null; created_at: string | null; updated_at: string | null; url: string | null; ref: string | null; branch: string | null }>(
      "select key, kind, title, body, author, state, created_at, updated_at, url, ref, branch from gitlab_items where kind in ('mr','comment') and (upper(title) like ? or upper(coalesce(branch,'')) like ? or upper(coalesce(body,'')) like ?) limit 80",
      `%${key}%`,
      `%${key}%`,
      `%${key}%`,
    ))
      push(
        g.kind === "mr"
          ? { id: `mr${g.key}`, at: g.created_at ?? g.updated_at ?? "", kind: "mr", title: `Merge Request ${g.ref ?? ""} ${g.state ? `(${g.state})` : ""}`.trim(), body: [g.title, g.branch ? `${g.branch}` : ""].filter(Boolean).join(" — "), by: g.author ?? undefined, url: g.url ?? undefined, ref: `gitlab:${g.key}` }
          : { id: `gc${g.key}`, at: g.created_at ?? "", kind: "comment", title: "Kommentar im Merge Request", body: (g.body ?? g.title).slice(0, 1500), by: g.author ?? undefined, url: g.url ?? undefined, ref: `gitlab:${g.key}` },
      );
    // the agents' runs: started, ended (what they said), what they changed in the code
    for (const r of q<{ id: number; provider: string; model: string | null; status: string; summary: string | null; git_summary: string | null; branch: string | null; started_at: string | null; finished_at: string | null; queued_at: string | null; duration_ms: number | null; error: string | null; text: string | null }>(
      "select r.id, r.provider, r.model, r.status, r.summary, r.git_summary, r.branch, r.started_at, r.finished_at, r.queued_at, r.duration_ms, r.error, t.text from work_runs r left join todos t on t.id = r.todo_id where r.ticket = ? and r.provider <> 'zeff' order by coalesce(r.finished_at, r.started_at, r.queued_at) desc limit 80",
      key,
    )) {
      const who = `${r.provider === "copilot" ? "Copilot" : r.provider === "claude" ? "Claude" : r.provider === "codex" ? "ChatGPT" : r.provider}${r.model ? ` · ${r.model}` : ""}`;
      const what = (r.text ?? "").replace(/^\d+\.\s*/, "").slice(0, 120);
      push({ id: `rs${r.id}`, at: r.started_at ?? r.queued_at ?? "", kind: "agent", title: `W-${r.id} gestartet: ${what || "Auftrag"}`, by: who });
      if (r.finished_at) {
        const mins = r.duration_ms ? Math.round(r.duration_ms / 60000) : null;
        push({ id: `rf${r.id}`, at: r.finished_at, kind: "agent", title: `W-${r.id} ${r.status === "done" ? "fertig" : r.status === "cancelled" ? "gestoppt" : r.status === "failed" ? "fehlgeschlagen" : r.status}${mins ? ` nach ${mins} min` : ""}`, by: who, body: (r.summary ?? r.error ?? "").slice(0, 1500) || undefined });
        const files = filesOf(r.git_summary);
        if (files.length) push({ id: `rc${r.id}`, at: r.finished_at, kind: "code", title: `Code geändert: ${files.length} ${files.length === 1 ? "Datei" : "Dateien"}${r.branch ? ` auf ${r.branch}` : ""}`, by: who, files });
      }
    }
    for (const e of q<{ id: number; event: string; text: string | null; note: string | null; actor: string | null; at: string; from_status: string | null }>(
      "select e.id, e.event, coalesce(e.text, t.text) text, e.note, e.actor, e.at, e.from_status from todo_events e left join todos t on t.id = e.todo_id where e.ticket = ? and e.event in ('added','done','dismissed','reopened','created','completed') order by e.at desc limit 80",
      key,
    ))
      push({ id: `te${e.id}`, at: e.at, kind: "todo", title: `${e.event === "done" || e.event === "completed" ? "Todo erledigt" : e.event === "dismissed" ? "Todo verworfen" : e.event === "reopened" ? "Todo wieder offen" : "Todo angelegt"}: ${(e.text ?? "").slice(0, 160)}`, by: e.actor ?? undefined });
    for (const tt of q<{ id: number; minutes: number; note: string | null; reported_by: string | null; at: string }>(
      "select id, minutes, note, reported_by, at from todo_time where ticket = ? or todo_id in (select id from todos where ticket = ?) order by at desc limit 80",
      key,
      key,
    ))
      push({ id: `tt${tt.id}`, at: tt.at, kind: "time", title: `${tt.minutes} min gebucht${tt.note ? `: ${tt.note}` : ""}`, by: tt.reported_by ?? undefined });
    // the Teams messages that name it or one of its branches (a colleague's instruction about its merge request …) — as sources, so one a todo came from is shown once
    for (const m of (await import("@/lib/work/ticket-brief")).ticketChats(key))
      push({ id: `tm${m.key}`, at: m.sent_at, kind: "source", title: `Teams${m.place ? ` · ${m.place}` : ""}`, by: m.sender_name ?? undefined, body: m.text.slice(0, 3000), ...(m.link ? { url: m.link } : {}), ref: `teams:${m.key}` });
    // what its todos came from, whatever its kind: one already on it (its Jira or merge request comment) only gets the todos it led to
    const had = new Map(items.flatMap((x) => (x.ref ? [[x.ref, x] as const] : [])));
    let shown = 0;
    for (const s of await ticketSources(key)) {
      const same = had.get(s.ref!);
      if (same) same.todos = s.todos;
      else if (shown++ < SOURCES_SHOWN) push(s);
    }
  }
  // the rows' own history: the Jira row (status, scope: title and description, priority, assignee …), the job (the agents' events, plan, reports, verdicts, result)
  const actorName = (a: string) => (a === "ai" ? "Agent" : a === "source" ? "Jira" : "Du");
  if (src)
    for (const a of q<{ id: number; at: string; actor: string; field: string; old: string; new: string }>("select id, at, actor, field, old, new from ws_activity where page_id = ? order by id desc limit 80", src)) {
      if (a.field === "event" || !SRC_FIELDS.test(a.field)) continue;
      const scope = /^(title|text)$/i.test(a.field);
      push({
        id: `sa${a.id}`,
        at: a.at,
        kind: a.field.toLowerCase() === "status" ? "status" : scope ? "scope" : "field",
        title: a.field.toLowerCase() === "status" ? `Jira-Status: ${a.old || "—"} → ${a.new || "—"}` : a.field === "text" ? "Beschreibung geändert" : a.field === "title" ? `Titel geändert: ${a.new}` : `${a.field}: ${a.old || "—"} → ${a.new || "—"}`,
        by: actorName(a.actor),
      });
    }
  if (job) {
    const team = jobDb?.schema.agents?.team ?? [];
    // The results in full: the history keeps only a result's first words — the rest is in the field (this round) and folded on the page (earlier ones).
    const { docToMarkdown } = await import("./doc");
    const plain = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
    const earlier = earlierResults(jobRow?.content).map((r) => ({ label: r.label, text: docToMarkdown({ type: "doc", content: r.blocks }).trim(), told: false }));
    const current = String(jobRow?.props[jobs.JOB.result] ?? "").trim();
    const results = [...earlier, ...(current ? [{ label: "", text: current, told: false }] : [])].map((r) => ({ r, key: plain(r.text) }));
    /** The full result a line of the history begins — marked as told. */
    const full = (start: string) => {
      const k = plain(start).slice(0, 150);
      const hit = k.length >= 20 ? results.find((x) => !x.r.told && x.key.startsWith(k)) : undefined;
      if (!hit) return null;
      hit.r.told = true;
      return hit.r;
    };
    for (const a of q<{ id: number; at: string; actor: string; field: string; old: string; new: string }>("select id, at, actor, field, old, new from ws_activity where page_id = ? order by id desc limit 80", job)) {
      if (a.field === "event") {
        const text = a.new.replace(/^🤖\s*/, "");
        const verdict = /asks for changes|ÄNDERUNGEN/i.test(text) ? "changes" : /approved/i.test(text) ? "pass" : undefined;
        push({ id: `je${a.id}`, at: a.at, kind: verdict ? "review" : "agent", title: text, ...(verdict ? { verdict } : {}), by: "Agenten-Board" });
        continue;
      }
      if (JOB_NOISE.test(a.field) || !a.new) continue;
      const gate = team.find((g) => `Bericht: ${g.name}` === a.field);
      if (gate) push({ id: `jr${a.id}`, at: a.at, kind: "review", title: `${gate.title ?? gate.name}: Bericht`, body: a.new, by: gate.title ?? gate.name });
      else if (a.field === "Urteil") push({ id: `jv${a.id}`, at: a.at, kind: "review", title: `Urteil: ${a.new}`, verdict: /ÄNDERUNG|CHANGES/i.test(a.new) ? "changes" : "pass", by: "Prüfer" });
      else if (a.field === "Plan") push({ id: `jp${a.id}`, at: a.at, kind: "scope", title: a.old ? "Plan geändert" : "Plan geschrieben", body: a.new, by: actorName(a.actor) });
      else if (a.field === "Ergebnis") {
        const r = full(a.new);
        push({ id: `jx${a.id}`, at: a.at, kind: "agent", title: r?.label ? `Ergebnis der Umsetzung (auf der Seite: ${r.label})` : "Ergebnis der Umsetzung", body: r ? r.text.slice(0, 8000) : a.new, by: actorName(a.actor) });
      }
      else if (a.field === "Testanleitung") push({ id: `jt${a.id}`, at: a.at, kind: "review", title: "Testanleitung geschrieben", body: a.new, by: "QA" });
      else if (a.field === "Rückfrage") push({ id: `jq${a.id}`, at: a.at, kind: "agent", title: "Rückfrage an dich", body: a.new, by: "Agent" });
      else if (a.field === "Anweisung") push({ id: `ji${a.id}`, at: a.at, kind: "scope", title: "Anweisung geändert", body: a.new, by: actorName(a.actor) });
    }
    // An earlier result no line of the history stands for: where its run ended (a run unknown: where the job began).
    earlier.forEach((r, i) => {
      if (r.told) return;
      const run = /^W-(\d+)$/.exec(r.label)?.[1];
      const when = run ? q<{ at: string | null }>("select coalesce(finished_at, started_at, queued_at) at from work_runs where id = ?", Number(run))[0]?.at : null;
      push({ id: `jo${job}-${i}`, at: when ?? jobRow?.createdAt ?? "", kind: "agent", title: `Früheres Ergebnis (${r.label})`, body: r.text.slice(0, 8000), by: "Agenten-Board" });
    });
  }
  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const times = items.filter((x) => x.kind === "time");
  const booked = times.reduce((s, x) => s + (Number(/^(\d+)/.exec(x.title)?.[1]) || 0), 0);
  const description = ticket?.description?.trim() || null;
  const criteria = description ? acceptanceCriteria(description) : [];
  let checks: Workbench["checks"] = null;
  if (checked && criteria.length) {
    const found = acChecks(checked.report);
    const run = checked.run ?? (key ? q<{ id: number }>("select r.id from work_runs r join todos t on t.id = r.todo_id where r.ticket = ? and t.text like ? and r.status = 'done' order by r.id desc limit 1", key, `${checked.name}: %`)[0]?.id : undefined);
    // (a check running now shows even with nothing ticked yet: the ticks cleared, filled in as it goes)
    if (found.size || checked.live) checks = { by_name: checked.name, run: run ?? null, by: criteria.map((_, i) => found.get(i + 1) ?? null), ...(checked.live ? { live: true } : {}) };
  }
  return {
    key,
    title: srcRow?.title ?? jobRow?.title ?? "",
    jira: key || srcRow ? { status: ticket?.status ?? cellByName(src, "Status"), url: ticket?.url ?? cellByName(src, "Jira"), type: ticket?.issue_type ?? cellByName(src, "Type"), priority: ticket?.priority ?? cellByName(src, "Priority"), assignee: ticket?.assignee ?? cellByName(src, "Assignee"), sprint: cellByName(src, "Sprint") } : null,
    job: jobInfo,
    boards,
    stages,
    groups,
    repo,
    description,
    criteria,
    checks,
    merge: key || jobInfo ? await mergeOffer(key, jobInfo) : null,
    // The adaptive slot ticket.panels (docs/adaptive-slots.md): plugins' slotItems for it and their ticketPanels, as before.
    panels: key ? (await (await import("@/rsi/slots")).hostCandidates("ticket.panels")).map((c) => ({ key: c.id, block: c.block, weight: c.weight, why: c.why, plugin: c.plugin })) : [],
    booked,
    bookings: times.length,
    timeline: items.slice(0, 200),
  };
}

/** A ticket's todo on its page: the todo, and what it came from (the Teams message, the mail, the comment …). */
/** How many of the sources its todos came from a ticket's timeline shows (the newest). */
const SOURCES_SHOWN = 60;

/**
 * What the ticket's todos came from — a Teams message, a mail, a comment, a note, a document, a connector's issue: any kind of source
 * (lib/todos/shared.ts sourceEntry), often one that doesn't name the ticket (a todo put on the ticket afterwards brings its sources
 * along) — as timeline entries with what they say, newest first, each once with the todos it led to (`ref`: its source key). A
 * dismissed todo's are not the ticket's. One without a time of its own (a Jira ticket) stands at its todo's.
 */
export async function ticketSources(key: string): Promise<TimelineItem[]> {
  const [{ listTodos }, { todoSources }, { sourcesOf, sourceEntry }, { lastGoodRun }] = await Promise.all([import("@/lib/todos/store"), import("@/lib/todos/sources"), import("@/lib/todos/shared"), import("@/lib/runs/store")]);
  const todos = listTodos({ ticket: key, status: "all", byWorker: false }).filter((t) => !t.mergedInto && t.status !== "dismissed");
  if (!todos.length) return [];
  const sources = todoSources(todos, lastGoodRun()?.tickets ?? []);
  const out = new Map<string, TimelineItem>();
  for (const todo of todos)
    for (const s of sourcesOf(todo.refs, sources)) {
      const e = sourceEntry(s);
      const had = out.get(e.key);
      if (had) {
        if (!had.todos!.includes(todo.id)) had.todos!.push(todo.id);
        continue;
      }
      const title = [e.label, e.where].filter(Boolean).join(" · ") + (e.title ? `: ${e.title}` : "");
      out.set(e.key, { id: `src:${e.key}`, at: e.at || todo.createdAt, kind: "source", title, ...(e.by ? { by: e.by } : {}), ...(e.text.trim() ? { body: e.text.trim().slice(0, 3000) } : {}), ...(e.url ? { url: e.url } : {}), ref: e.key, todos: [todo.id] });
    }
  return [...out.values()].sort((a, b) => b.at.localeCompare(a.at));
}

export type TicketTodo = { todo: import("@/lib/todos/shared").TodoView; from: import("@/lib/todos/shared").TodoSource[] };

/** How many closed todos a ticket's page shows (the newest). */
const CLOSED_SHOWN = 40;

/**
 * Your todos on a ticket, all together, each with what it came from — open first, then the closed ones (the newest; `closed`: how many
 * there are). What a worker on the ticket is given too (brief.ts): what you see here is what it works with.
 */
export async function ticketTodos(rowId: number): Promise<{ key: string | null; todos: TicketTodo[]; closed: number }> {
  const { src, job } = rowsOf(rowId);
  const key = (cellByName(src, "ticketkey", "Key") ?? cellByName(job, "ticketkey", "Key") ?? null)?.toUpperCase() ?? null;
  if (!key) return { key: null, todos: [], closed: 0 };
  const [{ listTodos }, { todoSources }, { sourcesOf }, { lastGoodRun }] = await Promise.all([import("@/lib/todos/store"), import("@/lib/todos/sources"), import("@/lib/todos/shared"), import("@/lib/runs/store")]);
  const all = listTodos({ ticket: key, status: "all", byWorker: false }).filter((t) => !t.mergedInto);
  const open = all.filter((t) => t.status === "open");
  const closed = all.filter((t) => t.status !== "open").sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
  const shown = [...open, ...closed.slice(0, CLOSED_SHOWN)];
  const sources = todoSources(shown, lastGoodRun()?.tickets ?? []);
  return { key, todos: shown.map((todo) => ({ todo, from: sourcesOf(todo.refs, sources) })), closed: closed.length };
}
