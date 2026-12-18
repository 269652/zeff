"use client";

import { useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Markdown } from "@/components/Markdown";
import { toast } from "@/components/Toaster";
import { answerJobAction } from "../../actions/pages";
import { answerJobWorkerAction, jobRequestAction } from "../../actions/ai";
import type { JobPanel as JobPanelData } from "../../jobs";
import { BODY, HEAD, Notice, NoticeTitle } from "./notice";
import { postJson, warmUp } from "./post-json";
import { notifyChanged, type JobAct } from "./use-job-act";

/** What the agent asks of you, each as one box: a request from the ticket, its question, its words, a permission, a session that waits. */

type Request = NonNullable<JobPanelData["requests"]>[number];

/**
 * New requests on the job's ticket (comments asking for more, read by the AI) — all in one box: each with a tick for whether it goes
 * into the next round (all ticked to begin with) and what the agent is told; one button sends the job back into implementation with the
 * ticked ones, as one round (the ticket back into progress too). "Not needed" on one leaves the job as it is for that one; what isn't
 * ticked stays for later.
 */
export function NewRequests({ rs }: { rs: Request[] }) {
  const t = useT();
  const [doing, setDoing] = useState<"take" | number | null>(null);
  const [gone, setGone] = useState<number[]>([]);
  const [off, setOff] = useState<number[]>([]);
  const [open, setOpen] = useState<number[]>([]);
  const [skip, setSkip] = useState(false);
  const shown = rs.filter((r) => !gone.includes(r.todoId));
  if (!shown.length) return null;
  const ticked = shown.filter((r) => !off.includes(r.todoId));
  const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  // At once: gone from here, said so — back if the server says no.
  const decide = async (ids: number[], take: boolean) => {
    setDoing(take ? "take" : ids[0]);
    setGone((g) => [...g, ...ids]);
    if (take) toast(skip ? t("Back into implementation without code review and QA — the job is “In Arbeit”.") : t("Back into implementation — the job is “In Arbeit”."), { tone: "ok" });
    const res = await jobRequestAction(ids, take, take && skip);
    setDoing(null);
    if (!res.ok) {
      setGone((g) => g.filter((x) => !ids.includes(x)));
      return toast(res.error ?? t("That didn't work."), { tone: "error" });
    }
    notifyChanged();
  };
  const many = shown.length > 1;
  return (
    <Notice tone="amber">
      <NoticeTitle tone="amber">📝 {many ? t("{n} new requests on the ticket — tick what goes into the next round", { n: shown.length }) : shown[0].text}</NoticeTitle>
      <ul className={many ? "mt-1 space-y-1.5" : ""}>
        {shown.map((r) => (
          <li key={r.todoId} className={many ? "rounded bg-white/50 p-1.5 dark:bg-black/10" : ""}>
            {many && (
              <label className={`flex cursor-pointer items-start gap-1.5 text-sm font-medium ${HEAD.amber}`}>
                <input type="checkbox" className="mt-1" checked={!off.includes(r.todoId)} disabled={!!doing} onChange={() => setOff((o) => toggle(o, r.todoId))} />
                <span>{r.text}</span>
              </label>
            )}
            <div className={`flex flex-wrap items-center gap-x-3 ${many ? "pl-5" : ""}`}>
              <button type="button" className="mt-0.5 cursor-pointer text-xs text-amber-800 underline dark:text-amber-300" aria-expanded={open.includes(r.todoId)} onClick={() => setOpen((o) => toggle(o, r.todoId))}>
                {open.includes(r.todoId) ? t("Hide what the agent is told") : t("What the agent is told")}
              </button>
              {many && (
                <button type="button" className="mt-0.5 cursor-pointer text-xs text-zinc-600 underline dark:text-zinc-400" disabled={!!doing} onClick={() => void decide([r.todoId], false)} title={t("This one isn't needed — the job stays as it is for it")}>
                  {doing === r.todoId ? "…" : t("Not needed")}
                </button>
              )}
            </div>
            {open.includes(r.todoId) && <Markdown text={r.instruction} className={`mt-1 !text-xs ${many ? "pl-5" : ""}`} />}
          </li>
        ))}
      </ul>
      <label className={`mt-1.5 flex items-center gap-1.5 text-xs ${BODY.amber}`} title={t("Small changes: the round comes straight back to you, no code review and QA agent checks it")}>
        <input type="checkbox" checked={skip} disabled={!!doing} onChange={(e) => setSkip(e.target.checked)} />
        {t("Without code review and QA")}
      </label>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={!!doing || !ticked.length}
          aria-busy={doing === "take" || undefined}
          onClick={() => void decide(ticked.map((r) => r.todoId), true)}
          className="btn btn-sm border-amber-600 bg-amber-600 text-white hover:bg-amber-700 dark:border-amber-600 dark:bg-amber-600 dark:text-white dark:hover:bg-amber-700"
        >
          {doing === "take" ? t("Sending it back …") : many ? t("Back into implementation with the ticked ({n})", { n: ticked.length }) : t("Back into implementation with these")}
        </button>
        {!many && (
          <button type="button" disabled={!!doing} onClick={() => void decide([shown[0].todoId], false)} className="btn btn-sm">
            {doing === shown[0].todoId ? "…" : t("Not needed")}
          </button>
        )}
      </div>
    </Notice>
  );
}

/** The answer's box: a few quick answers, your own words, a button. */
function AnswerField({ answer, setAnswer, busy, placeholder, onSend, primary, onCtrlEnter }: { answer: string; setAnswer: (v: string) => void; busy: boolean; placeholder: string; onSend: () => void; primary: boolean; onCtrlEnter?: () => void }) {
  const t = useT();
  return (
    <>
      <textarea
        className="input mt-1.5 w-full text-sm"
        rows={2}
        value={answer}
        readOnly={busy}
        placeholder={placeholder}
        aria-label={t("Your answer")}
        onChange={(e) => setAnswer(e.target.value)}
        onKeyDown={(e) => {
          if (onCtrlEnter && e.key === "Enter" && (e.metaKey || e.ctrlKey)) onCtrlEnter();
        }}
      />
      <button type="button" className={`btn btn-sm mt-1 ${primary ? "btn-primary" : ""}`} disabled={busy || !answer.trim()} aria-busy={busy || undefined} onClick={onSend}>
        {t("Answer")}
      </button>
    </>
  );
}

/** The quick answers of a box: each a button. */
function Choices({ options, busy, label, onPick, lead }: { options?: string[]; busy: boolean; label: string; onPick: (o: string) => void; lead?: React.ReactNode }) {
  if (!options?.length && !lead) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {lead}
      {options?.map((o) => (
        <button key={o} type="button" className="btn btn-sm" disabled={busy} onClick={() => onPick(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

/** The question the job waits on (Rückfrage): options to pick, your own words. Gone with your click — back if the answer didn't get through. */
export function QuestionBox({ rowId, panel, job }: { rowId: number; panel: JobPanelData; job: JobAct }) {
  const t = useT();
  const [answer, setAnswer] = useState("");
  const [answered, setAnswered] = useState<string | null>(null);
  // (the board has caught up: the same words asked again later show again)
  if (answered !== null && !panel.question) setAnswered(null);
  if (!panel.question) return null;
  const send = async (choice?: string) => {
    const said = (choice ?? answer).trim();
    if (!said || job.busy) return;
    setAnswered(panel.question ?? null);
    // (the toast says where the job went: on with the agent — or to you, when it could not go on)
    const sent = await job.act(
      () => answerJobAction(rowId, said),
      (r) => (r.state === "Zur Prüfung" || r.state === "Fehlgeschlagen" ? t("Answered — the job is now in “{state}”.", { state: r.state }) : t("Answered — the agent goes on.")),
    );
    if (sent) setAnswer("");
    else setAnswered(null); // (an answer that didn't get through stays in the box)
  };
  if (panel.question === answered) return job.busy ? <div className="text-xs text-zinc-500">{t("Sending your answer …")}</div> : null;
  return (
    <Notice tone="amber">
      <NoticeTitle tone="amber">❓ {panel.question}</NoticeTitle>
      <Choices options={panel.options} busy={job.busy} label={t("Answers on offer")} onPick={(o) => void send(o)} />
      <AnswerField answer={answer} setAnswer={setAnswer} busy={job.busy} placeholder={t("Your answer …")} primary onSend={() => void send()} onCtrlEnter={() => void send()} />
    </Notice>
  );
}

/**
 * The agent's own words when it waits for a reply (its turn ended without a question form): confirm, pick, or write — sent to its session
 * and kept in the chat as feedback. Dismissed with the ✕ until it says something new.
 */
export function SaidBox({ rowId, panel, job }: { rowId: number; panel: JobPanelData; job: JobAct }) {
  const t = useT();
  const [answer, setAnswer] = useState("");
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (dismissed !== null && !panel.said) setDismissed(null);
  const waiting = !!panel.said && !panel.question && !panel.replyDrafts && !!panel.worker;
  useEffect(() => {
    // (the route a reply goes to is compiled when the box shows, not at the click)
    if (waiting) warmUp("/api/workspace/job-reply");
  }, [waiting]);
  if (!waiting || panel.said === dismissed) return null;
  // The box goes at once (the next look at the board may take a while) and comes back if the send fails.
  const reply = async (text: string) => {
    setDismissed(panel.said ?? null);
    setAnswer("");
    const r = await postJson("/api/workspace/job-reply", { runId: panel.worker!.run, text, rowId, said: panel.said });
    if (r.ok) toast(t("Sent — the agent goes on."), { tone: "ok" });
    else {
      setDismissed(null);
      setAnswer(text);
      toast(r.error, { tone: "error" });
    }
    notifyChanged();
  };
  return (
    <Notice tone="amber">
      <div className={`flex items-center gap-1 font-medium ${HEAD.amber}`}>
        <span>💬 {t("The agent waits for your reply")}</span>
        <button type="button" className="icon-btn ml-auto !size-5" title={t("Dismiss — answer later")} aria-label={t("Dismiss")} onClick={() => setDismissed(panel.said ?? null)}>
          ✕
        </button>
      </div>
      <div className={`mt-1 max-h-32 overflow-auto text-xs whitespace-pre-wrap ${BODY.amber}`}>{panel.said}</div>
      <Choices
        options={panel.options}
        busy={job.busy}
        label={t("Quick answers")}
        onPick={(o) => void reply(o)}
        lead={
          <button type="button" className="btn btn-sm btn-primary" disabled={job.busy} onClick={() => void reply(t("Yes, confirmed — go ahead."))}>
            ✓ {t("Confirm")}
          </button>
        }
      />
      <AnswerField answer={answer} setAnswer={setAnswer} busy={job.busy} placeholder={t("Or write your answer …")} primary={false} onSend={() => void reply(answer)} />
    </Notice>
  );
}

/** A permission the agent asks for (run this command, change that file): the options as buttons — gone at once, the next look at the board would show it again. */
export function PermissionBox({ rowId, panel, job }: { rowId: number; panel: JobPanelData; job: JobAct }) {
  const t = useT();
  const key = panel.permission ? `${panel.permission.title}|${panel.permission.detail ?? ""}` : "";
  const [answered, setAnswered] = useState<string | null>(null);
  // (once the session has let go of it, the same question asked again later shows again)
  if (!key && answered !== null) setAnswered(null);
  const p = panel.permission;
  if (!p || !panel.worker || answered === key) return null;
  return (
    <Notice tone="amber">
      <NoticeTitle tone="amber">🔐 {p.title}</NoticeTitle>
      {p.detail && <pre className={`mt-1 max-h-32 overflow-auto font-mono text-xs whitespace-pre-wrap ${BODY.amber}`}>{p.detail}</pre>}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {p.options.map((o) => (
          <button
            key={o.id}
            type="button"
            className={`btn btn-sm ${/allow|approve|yes/i.test(o.kind) ? "btn-primary" : ""}`}
            disabled={job.busy}
            aria-busy={job.busy || undefined}
            onClick={() =>
              void job.act(async () => {
                const r = await answerJobWorkerAction(panel.worker!.run, { option: o.id, rowId, said: p.title, label: o.name });
                if (r.ok) {
                  setAnswered(key);
                  setTimeout(notifyChanged, 2000);
                }
                return r.ok ? { ok: true as const } : r;
              }, t("Answered — the agent goes on."))
            }
          >
            {o.name}
          </button>
        ))}
      </div>
    </Notice>
  );
}

/** The agent's session waits for you somewhere else (several things at once): a link into it. */
export function WaitingLink({ panel }: { panel: JobPanelData }) {
  const t = useT();
  if (!panel.waiting?.length || panel.permission) return null;
  return (
    <a href={`/work?run=${panel.worker?.run ?? ""}`} className="block rounded-md bg-amber-50 p-2 text-sm ring-1 ring-amber-300 hover:bg-amber-100 focus-visible:ring-2 dark:bg-amber-950/40 dark:ring-amber-800" title={t("Open its session to answer")}>
      <NoticeTitle tone="amber">🔐 {t("Waits for you")}</NoticeTitle>
      {panel.waiting.map((w, i) => (
        <div key={i} className={`truncate text-xs ${BODY.amber}`}>
          {w}
        </div>
      ))}
      <div className="mt-0.5 text-xs text-amber-700 underline dark:text-amber-400">{t("Open the session to allow or answer")} →</div>
    </a>
  );
}
