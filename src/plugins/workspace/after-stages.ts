import fs from "node:fs";
import path from "node:path";
import { getSqlite } from "@/db";
import { t } from "@/lib/i18n/server";
import type { AfterStage, StageStep } from "./model/schema";
import { getDatabase, getPage, setCell } from "./store";
import * as jobs from "./jobs";

/**
 * The stages after your review (schema.agents.after): once its delivery is merged a job goes on from "Zur Prüfung" into the first of them —
 * Testing, Abnahme … — each its own column with steps done in their order: Zeff checks the test system answers (`reachable`), an agent
 * does what it is told (`agent`), an agent writes the Jira comment that waits for you as a draft with its screenshots (`jira-draft`),
 * you tick it off (`manual`). All done: on to the next stage, after the last "Fertig". The Jira ticket follows only when you say so: where
 * the board maps its columns to Jira's (schema.agents.jira) and Jira stands behind, the card offers the move. Server only.
 */

export type StepStatus = "open" | "running" | "waiting" | "done" | "failed" | "skipped";
/** How a step of a job stands: its run or todo, what it found, when it was last looked at. */
export type StepState = { s: StepStatus; note?: string; at?: string; run?: number; todo?: number };
/** A stage's steps on the card. */
export type StageView = { stage: string; steps: { key: string; name: string; kind: StageStep["kind"]; s: StepStatus; note?: string; run?: number; todo?: number }[]; next: string };

const RECHECK_MS = 2 * 60_000;

export const afterStages = (dbId: number): AfterStage[] => getDatabase(dbId)?.schema.agents?.after ?? [];

/** The stage after review a job is in (none: it is in no such column). */
export function afterStageOf(dbId: number, state: string | null | undefined): { stage: AfterStage; at: number; stages: AfterStage[] } | null {
  const stages = afterStages(dbId);
  const at = state ? stages.findIndex((s) => s.name === state) : -1;
  return at < 0 ? null : { stage: stages[at], at, stages };
}

const keyOf = (stage: AfterStage, step: StageStep) => `${stage.id}.${step.id}`;

export function stepStates(rowId: number): Record<string, StepState> {
  try {
    const v = JSON.parse(String(getPage(rowId)?.props[jobs.JOB.steps] ?? "{}")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, StepState>) : {};
  } catch {
    return {};
  }
}

function setStep(rowId: number, key: string, v: StepState | null): void {
  const all = stepStates(rowId);
  if (v) all[key] = { ...v, at: new Date().toISOString() };
  else delete all[key];
  setCell(rowId, jobs.JOB.steps, JSON.stringify(all));
}

/** A stage begun anew (the card came into its column): its steps start over. */
export function resetStage(rowId: number, stage: AfterStage): void {
  const all = stepStates(rowId);
  let changed = false;
  for (const step of stage.steps)
    if (all[keyOf(stage, step)]) {
      delete all[keyOf(stage, step)];
      changed = true;
    }
  if (changed) setCell(rowId, jobs.JOB.steps, JSON.stringify(all));
}

/** The column after a stage: the next stage, after the last one "Fertig". */
const nextOf = (x: { at: number; stages: AfterStage[] }) => x.stages[x.at + 1]?.name ?? "Fertig";

/** What the card shows of the stage it is in. */
export function stageView(rowId: number, dbId: number, state: string | null | undefined): StageView | null {
  const x = afterStageOf(dbId, state);
  if (!x) return null;
  const all = stepStates(rowId);
  return {
    stage: x.stage.name,
    next: nextOf(x),
    steps: x.stage.steps.map((step) => {
      const st = all[keyOf(x.stage, step)];
      return { key: keyOf(x.stage, step), name: step.name, kind: step.kind, s: st?.s ?? "open", ...(st?.note ? { note: st.note } : {}), ...(st?.run ? { run: st.run } : {}), ...(st?.todo ? { todo: st.todo } : {}) };
    }),
  };
}

// ---- the test system's address

/** {ticket} and {branch} in a step's URL or expected text, filled in. */
function fill(text: string, v: { ticket: string; branch: string }): string {
  return text.replaceAll("{ticket}", v.ticket).replaceAll("{branch}", v.branch);
}

/** The test system of the ticket's repo (what the knowledge plugin picked for it) — none: not known. */
async function testSystem(ticket: string): Promise<string | null> {
  if (!ticket) return null;
  try {
    const { listRepos, repoForTicket } = await import("@/lib/repos");
    const repo = repoForTicket(ticket, listRepos())?.repo;
    if (!repo) return null;
    const { getRepoSystems } = await import("@/plugins/knowledge/repo-systems-store");
    return getRepoSystems(repo.id)?.systems?.find((s) => s.env === "test")?.url ?? null;
  } catch {
    return null; // (the knowledge plugin not there)
  }
}

/** Whether a page answers — and, with `expect`, says that. */
async function reachable(url: string, expect: string): Promise<{ ok: boolean; note: string }> {
  if (!expect) {
    const { checkLink } = await import("./link-check");
    const r = await checkLink(url, 10_000);
    return { ok: r.ok, note: r.ok ? t("{url} answers ({status})", { url, status: String(r.status) }) : r.status ? t("{url} answers {status}", { url, status: String(r.status) }) : t("{url} doesn't answer", { url }) };
  }
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "follow" });
    const body = await res.text();
    if (!res.ok) return { ok: false, note: t("{url} answers {status}", { url, status: String(res.status) }) };
    return body.includes(expect) ? { ok: true, note: t("{url} answers and shows “{expect}”", { url, expect }) } : { ok: false, note: t("{url} answers, but doesn't show “{expect}” yet — not deployed?", { url, expect }) };
  } catch (e) {
    return { ok: false, note: `${t("{url} doesn't answer", { url })} (${(e as Error).message || String(e)})` };
  }
}

// ---- what an agent of a step is told

async function stepInstruction(rowId: number, stage: AfterStage, step: StageStep, url: string | null, shotsDir: string | null): Promise<string> {
  const row = getPage(rowId)!;
  const db = getDatabase(row.dbId!)!;
  const ticket = await jobs.linkedTicket(rowId);
  const field = jobs.stepFieldName(stage.name, step.name);
  const result = String(row.props[jobs.JOB.result] ?? "").trim();
  const howto = String(row.props[jobs.JOB.howto] ?? "").trim();
  const reports = jobs.gatesOf(row.dbId!).flatMap((g) => {
    const text = String(row.props[jobs.reportProp(g.id)] ?? "").trim();
    return text ? ["", `#### ${g.name}`, text] : [];
  });
  // (the steps of this stage before it: what they found)
  const before = stage.steps.slice(0, stage.steps.findIndex((x) => x.id === step.id)).flatMap((x) => {
    const text = String(row.props[jobs.stepProp(stage.id, x.id)] ?? "").trim();
    const st = stepStates(rowId)[keyOf(stage, x)];
    return text ? ["", `#### ${x.name}`, text] : st?.note ? ["", `#### ${x.name}`, st.note] : [];
  });
  const draft = step.kind === "jira-draft";
  return [
    `## ${stage.name}: ${step.name} — Auftrag aus dem Workspace „${db.page.title}“, Zeile ${rowId}`,
    `**${row.title}**`,
    ...ticket.lines,
    "",
    "Die Umsetzung ist geprüft und gemergt — es geht jetzt um den Stand auf dem Testsystem, nicht um den Code.",
    ...(url ? [`Testsystem: ${url}`] : []),
    ...(result ? ["", "### Was der Umsetzer berichtet", result] : []),
    ...(reports.length ? ["", "### Berichte der Prüfer", ...reports] : []),
    ...(howto ? ["", "### Die Testanleitung (lokal) der Prüfer", howto] : []),
    ...(before.length ? ["", `### Was die Schritte vor dir in „${stage.name}“ ergeben haben`, ...before] : []),
    "",
    `### Deine Aufgabe: ${step.name}`,
    step.instruction || (draft ? DEFAULT_DRAFT : "Erledige den Schritt gründlich."),
    "",
    "### So arbeitest du",
    "- Du änderst keinen Code, committest nichts und pushst nicht.",
    draft
      ? `- Schreib mit workspace_update_row (row: ${rowId}) ins Feld „${field}“ den Kommentar für das Jira-Ticket (Markdown, für Menschen, die das Ticket testen). Er geht nicht von selbst raus: Er wartet als Entwurf, den der Nutzer liest, ändert und selbst postet. Poste NICHTS selbst in Jira.`
      : `- Schreib mit workspace_update_row (row: ${rowId}) ins Feld „${field}“ deinen Bericht (Markdown): was du gemacht und gefunden hast. Beende ihn mit einer Zeile „Urteil: FREIGEGEBEN“ (der Schritt ist erledigt), „Urteil: ÄNDERUNGEN NÖTIG“ (etwas stimmt nicht — sag was) oder „Urteil: BLOCKIERT“ (du kannst es nicht zu Ende bringen — sag, was du brauchst).`,
    ...(shotsDir ? ["", (await import("./job-shots")).shotsInstruction(shotsDir)] : []),
    "- Den Status der Zeile änderst du nicht — Zeff bringt die Karte weiter.",
    "- Fehlt dir etwas (ein Zugang, das Testsystem antwortet nicht): ruf todo_needs_input mit deiner Frage auf und warte.",
  ]
    .join("\n")
    .trim();
}

const DEFAULT_DRAFT =
  "Schreib die Testanleitung für das Jira-Ticket, geprüft auf dem Testsystem: Beginne mit „*Bereit zum Testen auf dem Testsystem.*“, dann je Akzeptanzkriterium eine Zeile mit dem Link zur Seite auf dem Testsystem (vollständige URL als Markdown-Link), was man dort tut und was man sieht, wenn es stimmt. Öffne jeden Link selbst und prüf, dass es dort so ist — was nicht stimmt, schreib dazu. Mach dabei Screenshots vom Testsystem (siehe unten) und führ sie im Feld unter „## Screenshots“ mit je einer Zeile auf, was sie zeigen.";

/** A step's report as the Jira comment: its screenshot list replaced by the pictures themselves (as the outbox attaches them). */
export async function draftWithShots(report: string, shots: string[]): Promise<string> {
  const { jiraFileName } = await import("@/lib/jira/outbox");
  const section = /\n?##\s*Screenshots[^\n]*\n([\s\S]*?)(?=\n##\s|$)/i.exec(report);
  const captions = new Map<string, string>();
  for (const m of (section?.[1] ?? "").matchAll(/^\s*[-*\d.]*\s*`?([\w.-]+\.(?:png|jpe?g|webp))`?\s*[—:–-]+\s*(.+)$/gim)) captions.set(m[1].toLowerCase(), m[2].trim());
  const text = (section ? report.replace(section[0], "") : report).trim();
  return [
    text,
    ...(shots.length
      ? ["", "*Screenshots vom Testsystem:*", ...shots.flatMap((s) => {
          const caption = captions.get(path.basename(s).toLowerCase());
          return [caption ? `${caption}:` : path.basename(s), `![](${jiraFileName(s)})`, ""];
        })]
      : []),
  ]
    .join("\n")
    .trim();
}

/** The draft a job's Jira step wrote, while it waits for you (job-shots.ts builds the report step from it) — none: no such draft now. */
export function currentDraft(rowId: number): { report: string } | null {
  const row = getPage(rowId);
  if (!row?.dbId) return null;
  const x = afterStageOf(row.dbId, jobs.stateOf(rowId));
  if (!x) return null;
  const all = stepStates(rowId);
  const step = x.stage.steps.find((s) => s.kind === "jira-draft" && all[keyOf(x.stage, s)]?.s === "waiting");
  const report = step ? String(row.props[jobs.stepProp(x.stage.id, step.id)] ?? "").trim() : "";
  return report ? { report } : null;
}

// ---- the stages, settled

const busy = new Set<number>();

/**
 * One pass over a job after review (settleJobs): from "Zur Prüfung" into the first stage once its delivery is merged; in a stage the next
 * step that isn't done taken one move further; all done — on. Whether something changed.
 */
export async function settleAfter(rowId: number, dbId: number, d: jobs.JobDeps): Promise<boolean> {
  if (busy.has(rowId)) return false;
  busy.add(rowId);
  try {
    const state = jobs.stateOf(rowId);
    const stages = afterStages(dbId);
    if (!stages.length) return false;
    if (state === "Zur Prüfung") {
      if (!(await merged(rowId))) return false;
      jobs.setState(rowId, stages[0].name);
      jobs.jobLog(rowId, `→ ${stages[0].name} (its merge request is merged)`);
      return true;
    }
    const x = afterStageOf(dbId, state);
    if (!x) return false;
    // (a step that got done goes straight on to the next one — a check that passes starts the agent after it at once)
    let moved = false;
    for (const step of x.stage.steps) {
      const key = keyOf(x.stage, step);
      const st = stepStates(rowId)[key];
      if (st?.s === "done" || st?.s === "skipped") continue;
      moved = (await moveStep(rowId, x.stage, step, st, d)) || moved;
      const now = stepStates(rowId)[key]?.s;
      if (now !== "done" && now !== "skipped") return moved;
    }
    // Every step done: on.
    const next = nextOf(x);
    jobs.setState(rowId, next);
    jobs.jobLog(rowId, `→ ${next} (${x.stage.name}: every step done)`);
    return true;
  } finally {
    busy.delete(rowId);
  }
}

/** Whether the job's work is merged: its merge request says so (looked at once a minute per job — it reads the job's links). */
const mergeLooked = new Map<number, number>();
async function merged(rowId: number): Promise<boolean> {
  const row = getPage(rowId);
  if (!row) return false;
  if (Date.now() - (mergeLooked.get(rowId) ?? 0) < 60_000) return false;
  mergeLooked.set(rowId, Date.now());
  const panel = (await jobs.jobPanels([{ id: row.id, cells: row.props }]))[row.id];
  return /merged/i.test(panel?.links?.mr?.state ?? "");
}

/** The branch of a job's work (for a step's URL that names it). */
async function branchOf(rowId: number): Promise<string> {
  const row = getPage(rowId);
  if (!row) return "";
  return String((await jobs.jobPanels([{ id: row.id, cells: row.props }]))[row.id]?.links?.branch?.name ?? "");
}

async function moveStep(rowId: number, stage: AfterStage, step: StageStep, st: StepState | undefined, d: jobs.JobDeps): Promise<boolean> {
  const key = keyOf(stage, step);
  const ticket = (await jobs.linkedTicket(rowId)).key?.trim().toUpperCase() ?? "";
  switch (step.kind) {
    case "manual":
      if (!st) {
        setStep(rowId, key, { s: "open" });
        return true;
      }
      return false;
    case "reachable": {
      // (looked at again every two minutes until it answers — a deployment takes its time)
      if (st?.at && Date.now() - Date.parse(st.at) < RECHECK_MS && st.s === "waiting") return false;
      const branch = /\{branch\}/.test(`${step.url ?? ""}${step.expect ?? ""}`) ? await branchOf(rowId) : "";
      const url = step.url ? fill(step.url, { ticket, branch }) : await testSystem(ticket);
      if (!url) {
        if (st?.s !== "failed") setStep(rowId, key, { s: "failed", note: t("No test system known for this ticket's repo — give the step a URL (the board's stages).") });
        return st?.s !== "failed";
      }
      const r = await reachable(url, step.expect ? fill(step.expect, { ticket, branch }) : "");
      setStep(rowId, key, { s: r.ok ? "done" : "waiting", note: r.note });
      if (r.ok) jobs.jobLog(rowId, `${stage.name}: ${step.name} ✓ — ${r.note}`);
      return true;
    }
    case "agent":
    case "jira-draft": {
      if (!st || st.s === "open") return start(rowId, stage, step, ticket, d);
      if (st.s === "running" && st.run) return follow(rowId, stage, step, st, ticket, d);
      // A draft waiting for you: done once you posted it (its step gone from the todo, or the todo closed).
      if (st.s === "waiting" && step.kind === "jira-draft" && st.todo) {
        const { getTodo } = await import("@/lib/todos/store");
        const todo = getTodo(st.todo);
        if (!todo || todo.status !== "open" || !todo.ops.some((o) => o.type === "jira-report")) {
          setStep(rowId, key, { s: todo?.status === "dismissed" ? "skipped" : "done", note: todo?.status === "dismissed" ? t("Dismissed — not posted.") : t("Posted to the ticket."), todo: st.todo });
          jobs.jobLog(rowId, `${stage.name}: ${step.name} ✓ (the comment went to ${ticket})`);
          return true;
        }
      }
      return false;
    }
  }
}

async function start(rowId: number, stage: AfterStage, step: StageStep, ticket: string, d: jobs.JobDeps): Promise<boolean> {
  const row = getPage(rowId)!;
  const db = getDatabase(row.dbId!)!;
  const url = await testSystem(ticket);
  const { newShotsDir } = await import("./job-shots");
  const shotsDir = step.kind === "jira-draft" ? newShotsDir(rowId) : null;
  const instruction = await stepInstruction(rowId, stage, step, url, shotsDir);
  // (the implementer's folder when it is still there: the agent may run the thing; else no folder — the test system is what it looks at)
  const implId = jobs.runOf(row.props[jobs.JOB.implRun]) ?? jobs.runOf(row.props[jobs.JOB.run]);
  const impl = implId ? d.run(implId) : undefined;
  const folder = impl?.repo && impl.cwd && fs.existsSync(/*turbopackIgnore: true*/ impl.cwd) && !/[\\/]work[\\/]scratch[\\/]?$/i.test(impl.cwd) ? impl.cwd : undefined;
  setCell(rowId, jobs.stepProp(stage.id, step.id), null);
  const todo = d.addTodo({ ticket, text: `${stage.name} – ${step.name}: ${row.title}`.slice(0, 300) });
  const run = d.dispatch(todo.id, { instruction, readOnly: true, setup: true, ...(db.schema.agents?.autopilot ? { autopilot: true } : {}), ...(folder ? { folder } : {}), ...(step.provider ? { provider: step.provider } : {}) });
  setStep(rowId, keyOf(stage, step), { s: "running", run: run.id, todo: todo.id });
  jobs.jobLog(rowId, `${stage.name}: ${step.name} → worker W-${run.id} (todo T-${todo.id})`);
  return true;
}

async function follow(rowId: number, stage: AfterStage, step: StageStep, st: StepState, ticket: string, d: jobs.JobDeps): Promise<boolean> {
  const key = keyOf(stage, step);
  const run = d.run(st.run!);
  if (!run) {
    setStep(rowId, key, { s: "failed", note: t("Its worker W-{run} is gone.", { run: String(st.run) }) });
    return true;
  }
  const field = jobs.stepProp(stage.id, step.id);
  const live = run.status === "queued" || run.status === "running";
  if (live) {
    // (a live session doesn't end by itself: its report written and its turn over — wrapped up)
    if (String(getPage(rowId)?.props[field] ?? "").trim() && (await jobs.turnEnded(st.run!))) {
      try {
        await (await import("@/lib/work/live-actions")).liveDo(st.run!, { do: "wrap-up" });
      } catch (e) {
        jobs.jobLog(rowId, `${stage.name}: ${step.name} — its session couldn't be wrapped up`, e);
      }
    }
    return false;
  }
  d.closeTodo(run.todoId);
  if (run.status !== "done") {
    setStep(rowId, key, { s: "failed", note: run.error || t("The worker ended: {status}.", { status: run.status }), run: st.run });
    jobs.jobLog(rowId, `${stage.name}: ${step.name} failed (W-${st.run} ${run.status})`);
    return true;
  }
  let report = String(getPage(rowId)?.props[field] ?? "").trim();
  if (!report) {
    let said = run.summary ?? "";
    try {
      said = (JSON.parse(run.result ?? "null") as { summary?: string } | null)?.summary ?? said;
    } catch {
      // keep the summary
    }
    report = said.trim();
    if (report) setCell(rowId, field, report);
  }
  if (step.kind === "agent") {
    const verdict = jobs.verdictOf(report);
    const ok = verdict === "pass" || verdict === null;
    setStep(rowId, key, { s: ok ? "done" : "failed", note: firstLine(report) || (ok ? t("Done.") : t("Not passed.")), run: st.run });
    jobs.jobLog(rowId, `${stage.name}: ${step.name} ${ok ? "✓" : `✗ (${verdict})`} (W-${st.run})`);
    return true;
  }
  // The Jira comment: a draft on a todo of its own, its button posts it — the job's delivery box shows it (screenshots, edit, post).
  if (!report || !ticket) {
    setStep(rowId, key, { s: "failed", note: report ? t("No Jira ticket linked.") : t("The agent wrote no comment."), run: st.run });
    return true;
  }
  const { addManualTodo, setTodoOps } = await import("@/lib/todos/store");
  const { latestShots } = await import("./job-shots");
  const shots = latestShots(rowId);
  const todo = addManualTodo({ ticket, text: `${stage.name}: Kommentar für ${ticket} posten` });
  setTodoOps(todo.id, [{ type: "jira-report", ticket, body: await draftWithShots(report, shots), files: shots }], undefined, true);
  await jobs.setDelivery(rowId, todo.id);
  setStep(rowId, key, { s: "waiting", note: t("The comment waits for you: read it, change it, post it."), run: st.run, todo: todo.id });
  jobs.jobLog(rowId, `${stage.name}: ${step.name} — draft for ${ticket} on T-${todo.id}`);
  return true;
}

const firstLine = (s: string) => s.split("\n").map((l) => l.replace(/^[#>*\s-]+/, "").trim()).find((l) => l && !/^urteil/i.test(l))?.slice(0, 200) ?? "";

// ---- your hand on a step

/** A step ticked off, taken back, started anew or skipped by you. */
export async function stepAction(rowId: number, key: string, what: "tick" | "untick" | "retry" | "skip"): Promise<void> {
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error("Not a job.");
  const x = afterStageOf(row.dbId, jobs.stateOf(rowId));
  const step = x?.stage.steps.find((s) => keyOf(x.stage, s) === key);
  if (!x || !step) throw new Error("The job isn't in that step's stage.");
  const st = stepStates(rowId)[key];
  if (what === "retry" || what === "skip") {
    // (its worker stopped if it is still at it)
    if (st?.run && st.s === "running") {
      const d = await jobs.jobDeps();
      try {
        d.cancel?.(st.run);
      } catch {
        // (gone already)
      }
    }
  }
  if (what === "tick") setStep(rowId, key, { s: "done", note: t("Ticked off by you.") });
  else if (what === "untick") setStep(rowId, key, { s: "open" });
  else if (what === "skip") setStep(rowId, key, { s: "skipped", note: t("Skipped by you.") });
  else setStep(rowId, key, null);
  jobs.jobLog(rowId, `${x.stage.name}: ${step.name} — ${what} (by you)`);
  // (what follows — the next step, the next stage — at once, not at the scheduler's next turn)
  void settleAfter(rowId, row.dbId, await jobs.jobDeps()).catch((e) => jobs.jobLog(rowId, "the stage couldn't go on", e));
}

// ---- Jira, following the board

/**
 * Where the Jira ticket should be now, when it stands behind the job: the board maps its columns to Jira's — the mapping of the job's column
 * (or of the last one before it that has one); Jira's status is a column before that, or none of the mapped ones. Null: nothing to offer.
 */
/** The job's Jira ticket as Zeff last read it: its column (status), and whether it is yours. Null: no ticket, or not read yet. */
export function jiraOfJob(rowId: number): { ticket: string; status: string | null; mine: boolean; url: string | null } | null {
  const row = getPage(rowId);
  if (!row) return null;
  const key = String(row.props.ticketkey ?? "").trim().toUpperCase() || linkedKey(rowId);
  if (!key) return null;
  try {
    const t = getSqlite().prepare("select status, mine, url from jira_tickets where key = ?").get(key) as { status: string | null; mine: number; url: string | null } | undefined;
    return t ? { ticket: key, status: t.status, mine: !!t.mine, url: t.url ?? null } : null;
  } catch {
    // (a store without all of the columns: its status is enough)
    const t = getSqlite().prepare("select status from jira_tickets where key = ?").get(key) as { status: string | null } | undefined;
    return t ? { ticket: key, status: t.status, mine: true, url: null } : null;
  }
}

/** The columns where the job is being worked on: a ticket not yours yet is offered to you there. */
const WORKING = ["Planung", "Plan prüfen", "In Arbeit", "Rückfrage"];

/**
 * What to do in Jira so it follows the board: the move (Jira stands behind the column the board maps the job's column to) and/or taking
 * the ticket over (the job is being worked on and the ticket isn't yours). Null: Jira is where it should be — nothing to offer.
 */
export function jiraMoveOffer(rowId: number): { to: string | null; from: string | null; ticket: string; assign: boolean } | null {
  const row = getPage(rowId);
  const db = row?.dbId ? getDatabase(row.dbId) : null;
  if (!row || !db) return null;
  const map = db.schema.agents?.jira ?? {};
  const state = jobs.stateOf(rowId);
  const jira = jiraOfJob(rowId);
  if (!jira || !state) return null;
  const assign = WORKING.includes(state) && !jira.mine;
  let to: string | null = null;
  const at = state === "Rückfrage" ? String(row.props[jobs.JOB.stage] ?? "") || "In Arbeit" : state;
  const columns = (db.schema.properties.find((p) => p.id === jobs.JOB.status)?.options ?? []).map((o) => o.name);
  const now = columns.indexOf(at);
  const target = now >= 0 ? columns.slice(0, now + 1).reverse().find((c) => map[c]) : undefined;
  const same = (a: string | null, b: string) => !!a && a.trim().toLowerCase() === b.trim().toLowerCase();
  if (target && !same(jira.status, map[target])) {
    // (Jira ahead of the job — in a column mapped to one after it: not moved back)
    const jiraAt = columns.findIndex((c) => map[c] && same(jira.status, map[c]));
    if (jiraAt <= columns.indexOf(target)) to = map[target];
  }
  if (!to && !assign) return null;
  return { to, from: jira.status, ticket: jira.ticket, assign };
}

/** The ticket key of a job's source row (its link), read without the worker's lines. */
function linkedKey(rowId: number): string {
  try {
    const src = (getSqlite().prepare("select source_row from ws_row_links where target_row = ?").get(rowId) as { source_row: number } | undefined)?.source_row;
    const p = src ? getPage(src) : null;
    return String(p?.props.ticketkey ?? "").trim().toUpperCase();
  } catch {
    return "";
  }
}

/** The ticket moved in Jira to where the board says it should be now (your click on the offer). */
export async function moveJiraAsBoard(rowId: number): Promise<string> {
  const offer = jiraMoveOffer(rowId);
  if (!offer) throw new Error("Jira is where the board says already.");
  const { runJiraOps, myJiraLogin } = await import("@/plugins/jira/run");
  const me = offer.assign ? await myJiraLogin() : null;
  if (offer.assign && !me && !offer.to) throw new Error("Zeff doesn't know your Jira login — sign in on the Jira page.");
  const ops = [...(me ? [{ type: "jira-assign" as const, ticket: offer.ticket, assignee: me }] : []), ...(offer.to ? [{ type: "jira-transition" as const, ticket: offer.ticket, to: offer.to }] : [])];
  const done = await runJiraOps(ops, () => {});
  try {
    if (offer.to) getSqlite().prepare("update jira_tickets set status = ? where key = ?").run(offer.to, offer.ticket);
    if (me) getSqlite().prepare("update jira_tickets set mine = 1 where key = ?").run(offer.ticket);
  } catch {
    // (the next sync says it)
  }
  const what = [me ? `→ ${me}` : "", offer.to ? `→ ${offer.to}` : ""].filter(Boolean).join(", ");
  jobs.jobLog(rowId, `Jira: ${offer.ticket} ${what} (by you)`);
  return done.join(" · ") || `${offer.ticket} ${what}`;
}
