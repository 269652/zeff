import fs from "node:fs";
import path from "node:path";
import { cachedStatement, getSqlite } from "@/db";
import { errorMessage } from "@/lib/errors";

/**
 * Writes to Jira as Zeff operations: a comment (with files attached, the ticket moved on after it) goes into Zeff's Jira mirror at once —
 * the ticket's comments show it — and into this outbox; the Jira sync sends what is waiting before it reads (and a write is sent right
 * away too, without waiting for the next sync). Sent, the mirror's copy takes Jira's comment id. A failure stays waiting with its error
 * and is tried again at the next sync (up to MAX_TRIES). Server only.
 */

export type OutboxEntry = { id: number; ticket: string; body: string; files: string[]; to: string | null; origin: string | null; status: "waiting" | "sent" | "failed"; tries: number; error: string | null; done: string | null; commentId: string | null; createdAt: string; sentAt: string | null };

const MAX_TRIES = 5;

const made = new WeakSet<object>();
function db() {
  const d = getSqlite();
  if (made.has(d)) return d;
  d.exec(`create table if not exists jira_outbox (
    id integer primary key autoincrement, ticket text not null, body text not null, files text not null default '[]', to_status text,
    origin text, status text not null default 'waiting', tries integer not null default 0, error text, done text, comment_id text,
    created_at text not null, sent_at text)`);
  // (the newest entry of a ticket — asked for each finished job of a board)
  d.exec("create index if not exists jira_outbox_origin on jira_outbox (origin, id)");
  made.add(d);
  return d;
}

const filesDir = () => path.join(path.dirname(path.resolve(/*turbopackIgnore: true*/ process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "zeff.db"))), "jira-outbox");
/** On Jira a picture shows inline only by a plain name: no spaces, brackets, ! or |. */
export const jiraFileName = (file: string) => path.basename(file).replace(/[^\w.-]+/g, "-");
const mirrorId = (id: number) => `zeff-out-${id}`;

type Row = { id: number; ticket: string; body: string; files: string; to_status: string | null; origin: string | null; status: OutboxEntry["status"]; tries: number; error: string | null; done: string | null; comment_id: string | null; created_at: string; sent_at: string | null };
const view = (r: Row): OutboxEntry => ({ id: r.id, ticket: r.ticket, body: r.body, files: JSON.parse(r.files) as string[], to: r.to_status, origin: r.origin, status: r.status, tries: r.tries, error: r.error, done: r.done, commentId: r.comment_id, createdAt: r.created_at, sentAt: r.sent_at });

/**
 * A comment for a ticket, as a Zeff operation: kept (its files copied — they are sent from there, under the plain names the comment shows
 * them by), shown in the mirror at once, sent by the sync. `to`: the status the ticket goes to once it is posted. `origin`: who wrote it
 * ("job:55389") — its state is asked by it.
 */
export function queueJiraComment(v: { ticket: string; body: string; files?: string[]; to?: string | null; origin?: string | null; author?: string }): OutboxEntry {
  const now = new Date().toISOString();
  const d = db();
  const id = Number(d.prepare("insert into jira_outbox (ticket, body, files, to_status, origin, created_at) values (?, ?, '[]', ?, ?, ?)").run(v.ticket.toUpperCase(), v.body, v.to?.trim() || null, v.origin ?? null, now).lastInsertRowid);
  const dir = path.join(filesDir(), String(id));
  const files = (v.files ?? []).map((f) => {
    fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
    const p = path.join(dir, jiraFileName(f));
    fs.copyFileSync(/*turbopackIgnore: true*/ f, p);
    return p;
  });
  d.prepare("update jira_outbox set files = ? where id = ?").run(JSON.stringify(files), id);
  // (in the mirror at once: the ticket's comments in Zeff show it — marked as on its way until Jira has it)
  d.prepare("insert or replace into jira_comments (id, ticket, author, at, body) values (?, ?, ?, ?, ?)").run(mirrorId(id), v.ticket.toUpperCase(), v.author ?? "Zeff", now, v.body);
  return view(d.prepare("select * from jira_outbox where id = ?").get(id) as Row);
}

/** The newest write of this origin ("job:55389") — null: none. */
export function latestOutbox(origin: string): OutboxEntry | null {
  const r = (db(), cachedStatement("select * from jira_outbox where origin = ? order by id desc limit 1")).get(origin) as Row | undefined;
  return r ? view(r) : null;
}

export function waitingOutbox(): OutboxEntry[] {
  return (db().prepare("select * from jira_outbox where status = 'waiting' order by id").all() as Row[]).map(view);
}

/** The comment id in jira_add_comment's answer ({ comment: { id } }, { id }, …), if any. */
function commentIdOf(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const o = payload as Record<string, unknown>;
  for (const v of [o.comment, o.result, o.data]) {
    const id = commentIdOf(v);
    if (id) return id;
  }
  return typeof o.id === "string" || typeof o.id === "number" ? String(o.id) : null;
}

/** Its steps, each kept as it is done — a retry does only what is left (a comment is never posted twice). */
type Step = "attached" | "posted" | "moved";
const stepsOf = (e: OutboxEntry): Set<Step> => new Set((e.done ?? "").split("\n").filter(Boolean).map((l) => l.split(":")[0] as Step));

/** One write sent: files attached, the comment posted, the ticket moved on — each step kept as done (`keep`) the moment it is. */
async function send(e: OutboxEntry, keep: (step: Step, line: string, commentId?: string | null) => void): Promise<void> {
  const had = stepsOf(e);
  const files = e.files.filter((f) => fs.existsSync(/*turbopackIgnore: true*/ f));
  const port = await import("./port-ops");
  if (await port.jiraPortOn()) {
    if (files.length && !had.has("attached")) {
      const [r] = await port.runJiraPortCalls([{ type: "attach", ticket: e.ticket, paths: files }]);
      if (!r?.ok) throw new Error(r?.error ?? "Jira gave no answer.");
      keep("attached", `${files.length} Datei(en) an ${e.ticket} angehängt`);
    }
    if (!had.has("posted")) {
      const [r] = await port.runJiraPortCalls([{ type: "post", ticket: e.ticket, body: e.body }]);
      if (!r?.ok) throw new Error(r?.error ?? "Jira gave no answer.");
      keep("posted", `Kommentar auf ${e.ticket} gepostet`, r.commentId ?? null);
    }
  } else if ((files.length && !had.has("attached")) || !had.has("posted")) {
    const { resultToPayload } = await import("./mcp-client");
    await port.runJiraSession(
      "Jira",
      async (call) => {
        if (files.length && !had.has("attached")) {
          const r = resultToPayload(await call("jira_update_issue", { issue_key: e.ticket, fields: "{}", attachments: JSON.stringify(files) })) as { attachment_results?: { success?: unknown[] } } | null;
          // (not attached: no comment with pictures that aren't there — it waits with the reason)
          const n = r?.attachment_results?.success?.length ?? 0;
          if (n < files.length) throw new Error(`Jira hat ${n} von ${files.length} Screenshot(s) angenommen — der Kommentar wartet.`);
          keep("attached", `${files.length} Datei(en) an ${e.ticket} angehängt`);
        }
        if (!had.has("posted")) keep("posted", `Kommentar auf ${e.ticket} gepostet`, commentIdOf(resultToPayload(await call("jira_add_comment", { issue_key: e.ticket, body: e.body }))));
      },
      180000,
    );
  }
  if (e.to && !had.has("moved")) {
    const { runJiraOps } = await import("@/plugins/jira/run");
    const moved = await runJiraOps([{ type: "jira-transition", ticket: e.ticket, to: e.to } as import("@/plugins/jira/run").JiraOp], () => {});
    keep("moved", moved.join(" · ") || `${e.ticket} → ${e.to}`);
  }
}

let flushing: Promise<number> | null = null;

/**
 * What waits in the outbox, sent — the sync's first step (and right after a write). One flush at a time: asked again meanwhile, the one
 * on its way answers. How many were sent.
 */
export function flushJiraOutbox(): Promise<number> {
  flushing ??= (async () => {
    let n = 0;
    try {
      for (const e of waitingOutbox()) {
        const d = db();
        const keep = (step: Step, line: string, commentId?: string | null) => {
          d.prepare("update jira_outbox set done = coalesce(done || char(10), '') || ? where id = ?").run(`${step}:${line}`, e.id);
          if (step === "posted" && commentId) {
            d.prepare("update jira_outbox set comment_id = ? where id = ?").run(commentId, e.id);
            // (the mirror's copy becomes Jira's comment — the next read keeps it by that id)
            d.prepare("update jira_comments set id = ? where id = ? and not exists (select 1 from jira_comments where id = ?)").run(commentId, mirrorId(e.id), commentId);
          }
        };
        try {
          await send(e, keep);
          d.prepare("update jira_outbox set status = 'sent', error = null, tries = tries + 1, sent_at = ? where id = ?").run(new Date().toISOString(), e.id);
          n++;
        } catch (err) {
          d.prepare("update jira_outbox set status = case when tries + 1 >= ? then 'failed' else 'waiting' end, error = ?, tries = tries + 1 where id = ?").run(MAX_TRIES, errorMessage(err), e.id);
          console.error(`[jira] outbox #${e.id} for ${e.ticket}:`, errorMessage(err));
        }
      }
    } finally {
      flushing = null;
    }
    return n;
  })();
  return flushing;
}

/** What was done of a write, as lines ("2 Datei(en) angehängt", "Kommentar gepostet", "BMG-1 → Testing"). */
export const doneLines = (e: OutboxEntry): string[] => (e.done ?? "").split("\n").filter(Boolean).map((l) => l.slice(l.indexOf(":") + 1));
