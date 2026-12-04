/**
 * The chat on a job (its ticket's detail view). Two kinds of message:
 *  - a question ("ask"): a worker reads the code in the implementer's folder and answers — nothing changes, the card stays;
 *  - an instruction ("work"): the implementer goes on with just that. `skip`: its result comes straight back to you
 *    ("Zur Prüfung"), without the team's checkers.
 * Kept per job in ws_job_chat. Server only.
 */
import fs from "node:fs";
import { getSqlite } from "@/db";
import { chosenFor } from "./job-model";
import { getPage } from "./store";
import type { JobDeps } from "./jobs";

export type ChatEntry = { id: number; at: string; mode: "ask" | "work"; text: string; skip: boolean; run: number | null; answer: string | null; status: "working" | "done" | "failed" };

type Row = { id: number; row_id: number; at: string; mode: "ask" | "work"; text: string; skip: number; run_id: number | null; todo_id: number | null; answer: string | null; failed: number };

function db() {
  const d = getSqlite();
  d.exec("create table if not exists ws_job_chat (id integer primary key, row_id integer not null, at text not null, mode text not null, text text not null, skip integer not null default 0, run_id integer, todo_id integer, answer text, failed integer not null default 0)");
  return d;
}

/** Whether this run does an instruction from the chat that comes straight back to you. */
export const skipsChecks = (rowId: number, runId: number): boolean => !!db().prepare("select 1 from ws_job_chat where row_id = ? and run_id = ? and mode = 'work' and skip = 1").get(rowId, runId);

export async function sendJobChat(rowId: number, v: { text: string; mode: "ask" | "work"; skip?: boolean }, deps?: JobDeps): Promise<void> {
  const text = v.text.trim();
  if (!text) throw new Error("A message is needed.");
  const jobs = await import("./jobs");
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error("This isn't a job.");
  const d = deps ?? (await jobs.jobDeps());
  const insert = (run: number, todo: number) =>
    db().prepare("insert into ws_job_chat (row_id, at, mode, text, skip, run_id, todo_id) values (?, ?, ?, ?, ?, ?, ?)").run(rowId, new Date().toISOString(), v.mode, text, v.mode === "work" && v.skip ? 1 : 0, run, todo);

  if (v.mode === "work") {
    const extra = [
      "### Anweisung des Nutzers aus dem Chat — nur diese",
      text,
      "",
      "Diese Runde ist nur für diese Anweisung — das ersetzt die Regel oben, alle offenen Todos abzuarbeiten. Setz sie um, prüf, was du geändert hast, committe es auf deinem Branch (nicht pushen — Zeff schlägt die Lieferung vor; Uncommittetes wird nicht geliefert), schreib „Ergebnis“ neu (mit „Zum Prüfen“-Links) und beende deine Runde.",
    ].join("\n");
    const r = await jobs.dispatchJob(rowId, d, { chat: true, extra });
    insert(r.run, r.todo);
    return;
  }

  const implId = Number(/^W-(\d+)$/.exec(String(row.props[jobs.JOB.implRun] ?? row.props[jobs.JOB.run] ?? ""))?.[1]) || null;
  const impl = implId ? d.run(implId) : undefined;
  const folder = impl?.repo && impl.cwd && fs.existsSync(/*turbopackIgnore: true*/ impl.cwd) ? impl.cwd : undefined;
  const before = (db().prepare("select text, answer from ws_job_chat where row_id = ? and mode = 'ask' and answer is not null order by id desc limit 4").all(rowId) as { text: string; answer: string }[]).reverse();
  const ticket = await jobs.linkedTicket(rowId);
  const instruction = [
    `## Frage des Nutzers zu „${row.title}“`,
    ...ticket.lines,
    String(row.props[jobs.JOB.result] ?? "").trim() ? `\n### Stand der Umsetzung\n${String(row.props[jobs.JOB.result])}` : "",
    ...(before.length ? ["\n### Schon gefragt", ...before.map((x) => `Frage: ${x.text}\nAntwort: ${x.answer.slice(0, 1500)}`)] : []),
    `\n### Die Frage\n${text}`,
    "\n### So antwortest du",
    "- Sieh im Code nach (im Ordner, in dem du bist) und antworte konkret, auf Deutsch, in Markdown: kurz, mit Dateipfaden und Beispielen, wo es hilft. Was du nicht geprüft hast, sagst du dazu.",
    "- Du änderst nichts: keine Datei, kein Commit, kein Status, keine Todos. Deine Antwort ist die Zusammenfassung am Ende.",
  ]
    .join("\n")
    .trim();
  const todo = d.addTodo({ ticket: ticket.key, text: `Frage: ${text}`.slice(0, 300) });
  const run = d.dispatch(todo.id, { instruction, readOnly: true, autopilot: true, ...(folder ? { folder } : {}), ...chosenFor(rowId) });
  insert(run.id, todo.id);
}

/** A job's messages, oldest first; a question's answer is taken from its run as soon as it has one. */
export async function jobChat(rowId: number, deps?: JobDeps): Promise<ChatEntry[]> {
  const rows = db().prepare("select * from ws_job_chat where row_id = ? order by id desc limit 30").all(rowId) as Row[];
  if (!rows.length) return [];
  const d = deps ?? (await (await import("./jobs")).jobDeps());
  const out: ChatEntry[] = [];
  for (const r of rows.reverse()) {
    const run = r.run_id ? d.run(r.run_id) : undefined;
    const live = run?.status === "running" || run?.status === "queued";
    if (r.mode === "ask" && r.answer === null && !r.failed) {
      let answer: string | null = null;
      if (run?.status === "done") {
        try {
          answer = (run.result ? (JSON.parse(run.result) as { summary?: string }).summary : null) ?? run.summary;
        } catch {
          answer = run.summary;
        }
      } else if (live && r.run_id) {
        // (a session that has said its answer and waits: that is the answer — and the session is closed)
        const said = (await d.waiting?.(r.run_id))?.said;
        if (said) {
          answer = said;
          try {
            await (await import("@/lib/work/live-actions")).liveDo(r.run_id, { do: "wrap-up" });
          } catch {
            /* (it ends by itself, or you stop it on the Code tab) */
          }
        }
      }
      const failed = !answer && !live;
      if (failed) answer = run?.error || "The worker ended without an answer.";
      if (answer) {
        db().prepare("update ws_job_chat set answer = ?, failed = ? where id = ?").run(answer, failed ? 1 : 0, r.id);
        r.answer = answer;
        r.failed = failed ? 1 : 0;
        if (r.todo_id) d.closeTodo(r.todo_id);
      }
    }
    const status = r.mode === "ask" ? (r.failed ? "failed" : r.answer !== null ? "done" : "working") : live ? "working" : run?.status === "done" ? "done" : "failed";
    out.push({ id: r.id, at: r.at, mode: r.mode, text: r.text, skip: !!r.skip, run: r.run_id, answer: r.answer, status });
  }
  return out;
}
