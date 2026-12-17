import { cachedStatement, getSqlite } from "@/db";
import { errorMessage } from "@/lib/errors";

/**
 * A job's merge request after it was merged: what colleagues still wrote there (a thread not resolved, a comment) is feedback like a Jira
 * comment — read by the feedback step and by the new requests (comment-triage.ts) until the ticket is done. Sent back for it, the job
 * remembers the merge request it had (merged already — it is no sign the new round is in) and the threads it answers: those are
 * resolved in GitLab once the round's own merge request is there. What GitLab says comes from its sync (src/lib/gitlab). Server only.
 */

export type MrNote = { key: string; url: string; by: string; at: string; text: string; mr: string; resolvable: boolean };

const iso = (s: string | null | undefined): string => {
  const ms = Date.parse(String(s ?? ""));
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString();
};

/** The ticket's merge requests (its key in the title or branch) as Zeff has them synced. */
async function mrsOf(ticket: string) {
  const key = ticket.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return [];
  const { listGitlabItems } = await import("@/lib/gitlab/store");
  const whole = new RegExp(`(^|[^A-Za-z0-9])${key}(?![0-9])`, "i");
  return listGitlabItems({ q: key, kind: "mr", limit: 50 }).filter((m) => whole.test(m.title ?? "") || whole.test(m.branch ?? ""));
}

/**
 * The comments on the ticket's merge requests since `since`, not resolved, not yours (`me`: your names, lower case), no bot's — oldest
 * first. `at` as ISO time (GitLab writes its own offsets).
 */
export async function mrNotesSince(ticket: string, since: string, me: string[]): Promise<MrNote[]> {
  try {
    const mrs = await mrsOf(ticket);
    if (!mrs.length) return [];
    const { conversationsOf } = await import("@/lib/gitlab/store");
    const from = Date.parse(since) || 0;
    const mine = new Set(me.map((n) => n.trim().toLowerCase()).filter(Boolean));
    const out: MrNote[] = [];
    for (const [, list] of conversationsOf(mrs.map((m) => m.key), 200))
      for (const c of list) {
        const at = iso(c.createdAt);
        if (!at || Date.parse(at) <= from || c.state === "resolved") continue;
        if (c.author && mine.has(c.author.trim().toLowerCase())) continue;
        out.push({ key: c.key, url: c.url ?? "", by: c.author ?? "?", at, text: c.body ?? "", mr: c.ref ?? "", resolvable: c.state === "unresolved" });
      }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  } catch {
    // (no GitLab here)
    return [];
  }
}

// (made once per connection, not checked again on every read — a board's every job read it)
const ready = new WeakSet<object>();
function table() {
  const db = getSqlite();
  if (!ready.has(db)) {
    db.exec("create table if not exists ws_mr_rework (row_id integer primary key, old_mr text, notes text not null, at text not null)");
    ready.add(db);
  }
  return db;
}

export type Rework = { oldMr: string | null; notes: string[]; at: string };

/** What a job sent back after its merge remembers: the merge request it had, the threads it answers. */
export function reworkOf(rowId: number): Rework | null {
  const r = (table(), cachedStatement("select old_mr, notes, at from ws_mr_rework where row_id = ?")).get(rowId) as { old_mr: string | null; notes: string; at: string } | undefined;
  if (!r) return null;
  let notes: string[] = [];
  try {
    notes = (JSON.parse(r.notes) as unknown[]).filter((x): x is string => typeof x === "string");
  } catch {
    // (none)
  }
  return { oldMr: r.old_mr, notes, at: r.at };
}

/**
 * The job sent back into implementation: the merge request it has now (merged — its own state no sign of the new round) and the GitLab
 * threads the round answers (their links), kept — added to what an earlier send-back kept, still open.
 */
export function noteRework(rowId: number, v: { oldMr: string | null; notes: string[] }): void {
  const was = reworkOf(rowId);
  const notes = [...new Set([...(was?.notes ?? []), ...v.notes.filter(Boolean)])];
  table()
    .prepare("insert or replace into ws_mr_rework (row_id, old_mr, notes, at) values (?, ?, ?, ?)")
    .run(rowId, was?.oldMr ?? v.oldMr, JSON.stringify(notes), was?.at ?? new Date().toISOString());
}

export function clearRework(rowId: number): void {
  table().prepare("delete from ws_mr_rework where row_id = ?").run(rowId);
}

/** The merge request the job has now — when it is merged (a send-back after it needs a new one). */
export async function mergedMrOf(rowId: number): Promise<string | null> {
  const { getPage } = await import("./store");
  const jobs = await import("./jobs");
  const row = getPage(rowId);
  if (!row) return null;
  // (a review: its merge request, as the sync has it)
  const rv = jobs.reviewOf(row.props);
  if (rv) {
    const { gitlabItemsByKeys } = await import("@/lib/gitlab/store");
    const it = gitlabItemsByKeys([`mr:${rv.project}!${rv.iid}`]).get(`mr:${rv.project}!${rv.iid}`);
    if (it) return /merged/i.test(it.state ?? "") ? `!${rv.iid}` : null;
  }
  const mr = (await jobs.jobPanels([{ id: row.id, cells: row.props }]))[row.id]?.links?.mr;
  return mr && /merged/i.test(mr.state ?? "") ? mr.label : null;
}

/** The threads among these comments (by their keys) GitLab resolves — their links. */
export async function resolvableNotes(keys: string[]): Promise<string[]> {
  try {
    const { gitlabItemsByKeys } = await import("@/lib/gitlab/store");
    return [...gitlabItemsByKeys(keys.filter((k) => k.startsWith("note:"))).values()].filter((i) => i.state === "unresolved" && i.url).map((i) => i.url!);
  } catch {
    return [];
  }
}

/**
 * Whether the job's merge request counts for going on: one sent back after its merge waits until the round has its own (another than the
 * merged one it had) — then the threads it answered are resolved in GitLab (once; what fails is said in its log).
 */
export async function reworkReady(rowId: number, mr: { label: string; state: string | null } | null | undefined, log: (line: string) => void): Promise<boolean> {
  const rw = reworkOf(rowId);
  if (!rw) return true;
  if (!mr || (rw.oldMr && mr.label === rw.oldMr)) return false;
  if (rw.notes.length) {
    const { resolveGitlabThread } = await import("@/lib/gitlab/reply");
    const { setGitlabState } = await import("@/lib/gitlab/store");
    for (const url of rw.notes) {
      try {
        const r = await resolveGitlabThread(url, true);
        const id = /#note_(\d+)/.exec(url)?.[1];
        if (r.resolvable && id) setGitlabState(`note:${id}`, "resolved");
        log(`GitLab thread resolved (the round is in ${mr.label}): ${url}`);
      } catch (e) {
        // (said in the job's log — resolve it in GitLab by hand)
        log(`⚠ GitLab thread not resolved: ${url} — ${errorMessage(e)}`);
      }
    }
  }
  clearRework(rowId);
  return true;
}
