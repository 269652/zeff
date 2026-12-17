/**
 * The chat on a job (its ticket's detail view). Two kinds of message:
 *  - a question ("ask"): answered in seconds by a quick AI call that has the ticket, the job, its reports and the branch's changes
 *    (`quick`); asked "in the code" (`deep`), a worker reads the implementer's folder and answers — nothing changes, the card stays;
 *  - an instruction ("work"): the implementer goes on with just that. `skip`: its result comes straight back to you
 *    ("Zur Prüfung"), without the team's checkers; `checks: "last"`: only the team's last checker (QA) checks it — the ones before keep
 *    their verdicts (a pull, a fix for QA: no new code review).
 * Kept per job in ws_job_chat. Server only.
 */
import fs from "node:fs";
import { getSqlite } from "@/db";
import { chosenFor } from "./job-model";
import { getPage } from "./store";
import type { JobDeps } from "./jobs";

export type ChatEntry = {
  id: number;
  at: string;
  mode: "ask" | "work";
  text: string;
  skip: boolean;
  /** Only the team's last checker checks the round (the ones before skipped). */
  checks?: "last";
  run: number | null;
  answer: string | null;
  status: "working" | "done" | "failed";
  /** Answered by the quick AI call (not a worker in the code). */
  quick?: boolean;
  /** The quick answer says a look in the code would be surer. */
  needsCode?: boolean;
  /** What its worker does right now (its newest step) — while it works. */
  progress?: string;
  /** The worker's question this message answers — a reply to a Rückfrage, shown as question and answer. */
  feedback?: string;
};

type Row = { id: number; row_id: number; at: string; mode: "ask" | "work"; text: string; skip: number; run_id: number | null; todo_id: number | null; answer: string | null; failed: number; quick: number; needs_code: number; question: string | null };

function db() {
  const d = getSqlite();
  d.exec("create table if not exists ws_job_chat (id integer primary key, row_id integer not null, at text not null, mode text not null, text text not null, skip integer not null default 0, run_id integer, todo_id integer, answer text, failed integer not null default 0)");
  const cols = new Set((d.prepare("pragma table_info(ws_job_chat)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("quick")) d.exec("alter table ws_job_chat add column quick integer not null default 0");
  if (!cols.has("needs_code")) d.exec("alter table ws_job_chat add column needs_code integer not null default 0");
  if (!cols.has("question")) d.exec("alter table ws_job_chat add column question text");
  return d;
}

/** Whether this run does an instruction from the chat that comes straight back to you. */
export const skipsChecks = (rowId: number, runId: number): boolean => !!db().prepare("select 1 from ws_job_chat where row_id = ? and run_id = ? and mode = 'work' and skip = 1").get(rowId, runId);
/** A round from the chat that only the team's last checker checks (skip = 2). */
export const checksFromLast = (rowId: number, runId: number): boolean => !!db().prepare("select 1 from ws_job_chat where row_id = ? and run_id = ? and mode = 'work' and skip = 2").get(rowId, runId);

/** A quick answer waits at most this long — then it says so (and offers the look in the code). */
const QUICK_MS = 3 * 60000;

/** What the quick answer knows: the ticket, the job's instruction and result, the checkers' reports, the branch's changes, the chat so far. */
async function quickContext(rowId: number): Promise<string> {
  const jobs = await import("./jobs");
  const row = getPage(rowId)!;
  const ticket = await jobs.linkedTicket(rowId);
  const p = row.props;
  const reports = row.dbId ? jobs.gatesOf(row.dbId).map((g) => [g.name, String(p[jobs.reportProp(g.id)] ?? "").trim()] as const).filter(([, x]) => x) : [];
  const implId = Number(/^W-(\d+)$/.exec(String(p[jobs.JOB.implRun] ?? p[jobs.JOB.run] ?? ""))?.[1]) || null;
  const impl = implId ? (await import("@/lib/work/store")).getRun(implId) : undefined;
  let code = "";
  if (impl?.cwd && fs.existsSync(/*turbopackIgnore: true*/ impl.cwd)) {
    const { git } = await import("@/lib/work/git");
    const g = (args: string[]) => {
      try {
        return git(impl.cwd!, args, 20000);
      } catch {
        return "";
      }
    };
    const base = g(["merge-base", "origin/main", "HEAD"]) || impl.baseSha || "";
    const branch = g(["rev-parse", "--abbrev-ref", "HEAD"]);
    const commits = base ? g(["log", "--oneline", "-20", `${base}..HEAD`]) : "";
    const stat = base ? g(["diff", "--stat", base]) : "";
    const diff = base ? g(["diff", "-U2", base]) : "";
    code = [`Branch: ${branch}`, commits && `Commits:\n${commits}`, stat && `Geänderte Dateien:\n${stat}`, diff && `Diff (gekürzt):\n${diff.slice(0, 14000)}`].filter(Boolean).join("\n\n");
  }
  const before = (db().prepare("select text, answer from ws_job_chat where row_id = ? and mode = 'ask' and answer is not null and failed = 0 order by id desc limit 4").all(rowId) as { text: string; answer: string }[]).reverse();
  return [
    `## Job „${row.title}“`,
    ...ticket.lines,
    String(p[jobs.JOB.instruction] ?? "").trim() && `\n### Auftrag\n${String(p[jobs.JOB.instruction]).slice(0, 3000)}`,
    String(p[jobs.JOB.result] ?? "").trim() && `\n### Stand der Umsetzung (Bericht des Agenten)\n${String(p[jobs.JOB.result]).slice(0, 4000)}`,
    ...reports.map(([n, x]) => `\n### Bericht: ${n}\n${x.slice(0, 2500)}`),
    String(p[jobs.JOB.howto] ?? "").trim() && `\n### So testest du\n${String(p[jobs.JOB.howto]).slice(0, 1500)}`,
    code && `\n### Code auf dem Branch\n${code}`,
    ...(before.length ? ["\n### Schon gefragt", ...before.map((x) => `Frage: ${x.text}\nAntwort: ${x.answer.slice(0, 1200)}`)] : []),
  ]
    .filter(Boolean)
    .join("\n");
}

type QuickAi = (prompt: string) => Promise<{ answer?: string; needsCode?: boolean } | null | undefined>;
let quickAi: QuickAi | undefined;
/** The tests' stand-in for the AI of the quick answers (undefined: the real one). */
export function useChatAi(fn: QuickAi | undefined): void {
  quickAi = fn;
}

/** The quick answers on their way (the tests wait for them). */
const answering = new Set<Promise<void>>();
export const quickAnswersDone = (): Promise<unknown> => Promise.all([...answering]);

const realQuickAi: QuickAi = async (prompt) => {
  const { runAi } = await import("@/lib/ai");
  const r = await runAi<{ answer?: string; needsCode?: boolean }>(prompt, { type: "object", required: ["answer", "needsCode"], properties: { answer: { type: "string" }, needsCode: { type: "boolean" } } }, { urgent: true, timeoutMs: QUICK_MS, maxBudgetUsd: 0.3 });
  return r.output;
};

/** The quick answer to a question (in the background): written into its row — or why there is none. */
async function answerQuick(rowId: number, id: number, question: string): Promise<void> {
  try {
    const out = await (quickAi ?? realQuickAi)(
      [
        "Du beantwortest eine Frage des Nutzers zu einem Ticket, an dem ein KI-Agent gearbeitet hat — aus dem Kontext unten (Ticket, Auftrag, Berichte, die Änderungen auf dem Branch).",
        "Antworte auf Deutsch, kurz und konkret, in Markdown (Dateipfade, Beispiele, wo es hilft). Erfinde nichts: Was der Kontext nicht hergibt, sagst du so.",
        "needsCode: true, wenn eine sichere Antwort einen Blick in den Code über den gezeigten Diff hinaus braucht (dann sag in der Antwort, was du nachsehen würdest).",
        "",
        await quickContext(rowId),
        "",
        "## Die Frage",
        question,
      ].join("\n"),
    );
    const answer = String(out?.answer ?? "").trim();
    if (!answer) throw new Error("The AI gave no answer.");
    db().prepare("update ws_job_chat set answer = ?, needs_code = ?, failed = 0 where id = ?").run(answer, out?.needsCode ? 1 : 0, id);
  } catch (e) {
    db().prepare("update ws_job_chat set answer = ?, failed = 1, needs_code = 1 where id = ?").run(`No quick answer: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500), id);
  }
}

export async function sendJobChat(rowId: number, v: { text: string; mode: "ask" | "work"; skip?: boolean; /** Which checkers check the round: all (default), only the last, none (as skip). */ checks?: "all" | "last" | "none"; /** A question for a worker in the code (slower) — not the quick answer. */ deep?: boolean; /** Not shown in the chat (it is kept there another way) — the worker is told all the same. */ silent?: boolean }, deps?: JobDeps): Promise<{ id: number } | void> {
  const text = v.text.trim();
  if (!text) throw new Error("A message is needed.");
  const jobs = await import("./jobs");
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error("This isn't a job.");
  // A question: in the chat at once, answered in seconds in the background.
  if (v.mode === "ask" && !v.deep) {
    const id = Number(db().prepare("insert into ws_job_chat (row_id, at, mode, text, skip, quick) values (?, ?, 'ask', ?, 0, 1)").run(rowId, new Date().toISOString(), text).lastInsertRowid);
    const p: Promise<void> = answerQuick(rowId, id, text).finally(() => answering.delete(p));
    answering.add(p);
    return { id };
  }
  const d = deps ?? (await jobs.jobDeps());
  const checks = v.checks ?? (v.skip ? "none" : "all");
  // (skip: 1 none of the checkers, 2 only the last one)
  const insert = (run: number, todo: number) =>
    !v.silent &&
    db().prepare("insert into ws_job_chat (row_id, at, mode, text, skip, run_id, todo_id) values (?, ?, ?, ?, ?, ?, ?)").run(rowId, new Date().toISOString(), v.mode, text, v.mode !== "work" ? 0 : checks === "none" ? 1 : checks === "last" ? 2 : 0, run, todo);

  if (v.mode === "work") {
    // The implementer is at work right now: it is told — no second round queued behind it.
    const runOf = (x: unknown) => Number(/^W-(\d+)$/.exec(String(x ?? ""))?.[1]) || null;
    const now = runOf(row.props[jobs.JOB.run]);
    const implementing = now && (runOf(row.props[jobs.JOB.implRun]) ?? now) === now ? d.run(now) : undefined;
    if (implementing?.status === "running" && implementing.todoId && d.message) {
      const told = await d
        .message(implementing.id, `Neue Anweisung des Nutzers, während du arbeitest — sie geht vor:\n${text}`)
        .then((r) => r !== false)
        // (just finishing, or no session that takes messages: a round of its own, below)
        .catch(() => false);
      if (told) {
        insert(implementing.id, implementing.todoId);
        return;
      }
    }
    const shots = await import("./job-shots");
    const extra = [
      "### Anweisung des Nutzers aus dem Chat — nur diese",
      text,
      "",
      "Diese Runde ist nur für diese Anweisung — das ersetzt die Regel oben, alle offenen Todos abzuarbeiten. Setz sie um, prüf, was du geändert hast, committe es auf deinem Branch (nicht pushen — Zeff schlägt die Lieferung vor; Uncommittetes wird nicht geliefert), schreib „Ergebnis“ neu (mit „Zum Prüfen“-Links) und beende deine Runde.",
      checks === "last" ? "Danach prüft nur der letzte Prüfer des Teams (QA) — die Prüfer davor (Code Review) werden übersprungen, Zeff schickt es selbst dorthin. Prüfen oder QA machen sollst du in dieser Runde nicht selbst." : checks === "none" ? "Danach geht es ohne Prüfer direkt an den Nutzer." : "",
      "",
      // (screenshots asked for — or made to show the change: where the ticket's report takes them from; an empty folder changes nothing)
      shots.shotsInstruction(shots.newShotsDir(rowId)).replace("### Screenshots vom Testlauf", "### Screenshots (falls du welche machst oder neu machen sollst)"),
      "Neue Screenshots gehören in diesen Ordner — nicht nur in test-results o. ä.: Nur von hier nimmt Zeff sie für den Bericht ans Ticket (die neuesten ersetzen die alten). Mach dort einen vollständigen Satz, nicht nur die geänderten.",
    ].join("\n");
    const r = await jobs.dispatchJob(rowId, d, { chat: true, extra, ...(checks === "last" ? { keepVerdicts: true } : {}) });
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

/** What you answered to what the worker asked or said (from the card): in the chat as a feedback — its question, your answer. */
export function recordFeedback(rowId: number, runId: number | null, question: string | undefined, answer: string, todoId?: number | null): void {
  db()
    .prepare("insert into ws_job_chat (row_id, at, mode, text, skip, run_id, todo_id, question) values (?, ?, 'work', ?, 0, ?, ?, ?)")
    .run(rowId, new Date().toISOString(), answer.trim(), runId, todoId ?? null, (question ?? "").trim().slice(0, 1500) || null);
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
    if (r.quick) {
      // (a quick answer still out after its time — the server restarted, say: said so)
      if (r.answer === null && !r.failed && Date.now() - Date.parse(r.at) > QUICK_MS + 30000) {
        r.answer = "No quick answer came — ask again, or let a worker look in the code.";
        r.failed = 1;
        db().prepare("update ws_job_chat set answer = ?, failed = 1, needs_code = 1 where id = ?").run(r.answer, r.id);
      }
      out.push({ id: r.id, at: r.at, mode: "ask", text: r.text, skip: false, run: null, answer: r.answer, status: r.failed ? "failed" : r.answer !== null ? "done" : "working", quick: true, needsCode: !!r.needs_code });
      continue;
    }
    if (r.question) {
      out.push({ id: r.id, at: r.at, mode: "work", text: r.text, skip: false, run: r.run_id, answer: null, status: "done", feedback: r.question });
      continue;
    }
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
    // (a worker at it: its newest step, for the chat to show)
    const progress = status === "working" && r.run_id ? (await import("./worker-activity")).latestLine(await (await import("./jobs")).recentActivity(r.run_id, 8)) : "";
    out.push({ id: r.id, at: r.at, mode: r.mode, text: r.text, skip: r.skip === 1, ...(r.skip === 2 ? { checks: "last" as const } : {}), run: r.run_id, answer: r.answer, status, ...(progress ? { progress } : {}) });
  }
  return out;
}
