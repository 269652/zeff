import { cachedStatement, getSqlite } from "@/db";
import { errorMessage } from "@/lib/errors";
import { getDatabase, getPage } from "./store";
import * as jobs from "./jobs";

/**
 * Feedback on a job's merge request, looked at every minute: the comments colleagues write there (a thread to resolve, a note) read
 * straight from GitLab's API — not only when the GitLab sync comes by — and kept with the sync's items (the ticket's timeline, the
 * feedback step and the new requests read them there). What is open and not yet handed to the agent is offered on the job's card:
 * "Implement the feedback" sends it back into implementation with exactly those comments (after-stages.ts backWithFeedback — as the
 * feedback step's "back"). Each comment is handed once. Server only.
 */

/** The columns where a merge request isn't there yet, or the job is over: not looked at. */
const NOT_WATCHED = ["Eingang", "Planung", "Plan prüfen", "Ready", "Fertig"];
const EVERY_MS = 60_000;
/** At most this many merge requests read in one pass (a big board: the rest in the next). */
const PER_PASS = 12;

export type MrRef = { project: string; iid: number };
export type FeedbackNote = { key: string; url: string; by: string; at: string; text: string; mr: string; resolvable: boolean };

// (made once per connection — a board's every job reads it)
const ready = new WeakSet<object>();
function table() {
  const db = getSqlite();
  if (!ready.has(db)) {
    db.exec("create table if not exists ws_mr_feedback (row_id integer not null, note text not null, at text not null, primary key (row_id, note))");
    ready.add(db);
  }
  return db;
}

/** The comments handed to the job's agent already (their keys). */
function handed(rowId: number): Set<string> {
  table();
  return new Set((cachedStatement("select note from ws_mr_feedback where row_id = ?").all(rowId) as { note: string }[]).map((r) => r.note));
}

/** The merge requests a job is about: a review's own; else those the sync knows of its ticket (its key in their title or branch). */
export async function jobMrs(rowId: number, cells?: Record<string, unknown>): Promise<MrRef[]> {
  const props = cells ?? getPage(rowId)?.props;
  const rv = jobs.reviewOf(props);
  const out: MrRef[] = rv && rv.host === "gitlab" ? [{ project: rv.project, iid: rv.iid }] : [];
  const key = (await jobs.linkedTicket(rowId)).key.trim().toUpperCase() || String(props?.ticketkey ?? "").trim().toUpperCase();
  if (/^[A-Z][A-Z0-9]+-\d+$/.test(key)) {
    try {
      const { listGitlabItems } = await import("@/lib/gitlab/store");
      const whole = new RegExp(`(^|[^A-Za-z0-9])${key}(?![0-9])`, "i");
      for (const m of listGitlabItems({ q: key, kind: "mr", limit: 20 }))
        if (whole.test(m.title ?? "") || whole.test(m.branch ?? "")) {
          const iid = Number(/^!(\d+)$/.exec(m.ref ?? "")?.[1]);
          if (iid && m.project && !out.some((x) => x.project === m.project && x.iid === iid)) out.push({ project: m.project, iid });
        }
    } catch {
      // (no GitLab here)
    }
  }
  return out;
}

/** Every name you go by where tickets live: your own comments are no feedback. */
async function myNames(): Promise<Set<string>> {
  const me = new Set<string>();
  try {
    for (const n of await (await import("@/plugins/jira-lage/me")).jiraMeNames()) me.add(n.trim().toLowerCase());
  } catch {
    // (no Jira here)
  }
  return me;
}

/**
 * The feedback waiting on a job's merge requests: per thread, its comments not yours — a thread GitLab can resolve while it is open, a
 * plain comment once (the newest of a thread whose last word isn't yours) — not handed to its agent yet. Oldest first.
 */
export async function openFeedback(rowId: number, opts: { me?: Set<string>; cells?: Record<string, unknown> } = {}): Promise<FeedbackNote[]> {
  const mrs = await jobMrs(rowId, opts.cells);
  if (!mrs.length) return [];
  const me = opts.me ?? (await myNames());
  const done = handed(rowId);
  const row = getPage(rowId);
  const since = Date.parse(row?.createdAt ?? "") || 0;
  const { conversationsOf } = await import("@/lib/gitlab/store");
  const out: FeedbackNote[] = [];
  for (const [, list] of conversationsOf(mrs.map((m) => `mr:${m.project}!${m.iid}`), 400)) {
    const threads = new Map<string, typeof list>();
    for (const c of list) threads.set(c.thread ?? c.key, [...(threads.get(c.thread ?? c.key) ?? []), c]);
    for (const notes of threads.values()) {
      const sorted = [...notes].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      const last = sorted[sorted.length - 1];
      const mine = (by: string | null) => !!by && me.has(by.trim().toLowerCase());
      const resolvable = sorted.some((n) => n.state === "unresolved" || n.state === "resolved");
      // (a resolvable thread: while it is open; a plain comment: new since the job, its last word not yours)
      if (resolvable ? !sorted.some((n) => n.state === "unresolved") : mine(last.author) || Date.parse(last.createdAt ?? "") <= since) continue;
      for (const n of sorted) {
        if (mine(n.author) || done.has(n.key)) continue;
        if (!resolvable && n !== last) continue;
        out.push({ key: n.key, url: n.url ?? "", by: n.author ?? "?", at: n.createdAt ?? "", text: n.body ?? "", mr: n.ref ?? "", resolvable });
      }
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

let running: Promise<number> | null = null;
let last = 0;
const lastError = new Map<number, string>();
/** Where the last pass stopped (a job's row id): the next goes on after it — every job comes round, not only the board's first. */
let after = 0;

/** One job's merge requests read from GitLab now and kept (its comments with them). How many were read. */
export async function readJobMrs(rowId: number): Promise<number> {
  const { gitlabMrNotes } = await import("@/lib/gitlab/reply");
  const { keepGitlabItems } = await import("@/lib/gitlab/sync");
  let n = 0;
  for (const mr of await jobMrs(rowId)) {
    try {
      await keepGitlabItems(await gitlabMrNotes(mr.project, mr.iid));
      n++;
      lastError.delete(rowId);
    } catch (e) {
      const why = errorMessage(e).slice(0, 300);
      // (said once in its log, not every minute)
      if (lastError.get(rowId) !== why) jobs.jobLog(rowId, `⚠ the comments of !${mr.iid} couldn't be read from GitLab: ${why}`);
      lastError.set(rowId, why);
    }
  }
  return n;
}

/**
 * One pass over the jobs with a merge request (between the work and Fertig): their comments read from GitLab — at most every minute, one
 * pass at a time (the boards' settling calls it often). How many merge requests were read.
 */
export function watchMrFeedback(force = false): Promise<number> {
  if (running) return running;
  if (!force && Date.now() - last < EVERY_MS) return Promise.resolve(0);
  last = Date.now();
  running = (async () => {
    let n = 0;
    try {
      const db = getSqlite();
      const dbs = (db.prepare("select id from ws_pages where kind = 'database' and archived_at is null").all() as { id: number }[]).filter((x) => getDatabase(x.id)?.schema.jobs);
      const watched: number[] = [];
      for (const { id: dbId } of dbs)
        for (const r of db.prepare("select id from ws_pages where db_id = ? and archived_at is null and template = 0 order by id").all(dbId) as { id: number }[]) {
          const state = jobs.stateOf(r.id) ?? "";
          if (state && !NOT_WATCHED.includes(state)) watched.push(r.id);
        }
      watched.sort((a, b) => a - b);
      // (on from where the last pass stopped, round again at the end)
      const from = watched.findIndex((id) => id > after);
      const order = from < 0 ? watched : [...watched.slice(from), ...watched.slice(0, from)];
      for (const id of order) {
        if (n >= PER_PASS) break;
        after = id;
        n += await readJobMrs(id);
      }
    } finally {
      running = null;
    }
    return n;
  })();
  return running;
}

/**
 * "Implement the feedback" (the card): the open comments on its merge requests handed to its agent — back into implementation with
 * exactly those (each once), as a feedback step's "back" does. Read from GitLab first, so what was written a moment ago is in.
 */
export async function feedbackToWork(rowId: number, opts: { /** Read GitLab first (default) — off: what the sync has. */ read?: boolean } = {}): Promise<{ notes: number; said: string }> {
  const row = getPage(rowId);
  if (!row?.dbId || !getDatabase(row.dbId)?.schema.jobs) throw new Error("Not a job.");
  const state = jobs.stateOf(rowId) ?? "";
  if (state === "In Arbeit" && jobs.liveRun(row.props[jobs.JOB.run], (await jobs.jobDeps()).run)) throw new Error("The agent is at work on it now — tell it in the job's chat.");
  if (opts.read !== false) await readJobMrs(rowId).catch(() => 0);
  const notes = await openFeedback(rowId);
  if (!notes.length) throw new Error("No open feedback on its merge request.");
  const instruction = [
    "### Rückmeldung im Merge-Request umsetzen",
    "Kollegen haben im Merge-Request kommentiert. Setz jeden Punkt um (Datei und Zeile stehen vorn, wo der Kommentar am Code steht); ist einer schon erledigt oder nicht umzusetzen, sag im Ergebnis, warum.",
    "",
    ...notes.map((n) => `- ${n.by} (${n.mr}, ${n.at.slice(0, 16).replace("T", " ")})${n.url ? ` ${n.url}` : ""}:\n  ${n.text.replace(/\s*\n\s*/g, "\n  ").slice(0, 3000)}`),
  ].join("\n");
  const { backWithFeedback } = await import("./after-stages");
  const said = await backWithFeedback(rowId, instruction, { from: "aus den Kommentaren im Merge-Request", notes: notes.map((n) => ({ ...n, resolvable: n.resolvable })) });
  const at = new Date().toISOString();
  const put = table().prepare("insert or ignore into ws_mr_feedback (row_id, note, at) values (?, ?, ?)");
  for (const n of notes) put.run(rowId, n.key, at);
  jobs.jobLog(rowId, `the merge request's feedback handed to the agent (${notes.length}: ${notes.map((n) => n.key).join(", ")})`);
  return { notes: notes.length, said };
}
