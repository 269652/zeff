"use client";

import { PipelineProgress } from "./pipeline-progress";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { TodoBlock } from "@/components/todos/TodoBlock";
import { jobRequestAction, checkTestLinksAction, answerJobAction, answerJobWorkerAction, setJobModelAction, setJobAutoAction, approvePlanAction, proposeJobDeliveryAction, restartStageAction, replanJobAction, runJobDeliveryAction, setCellAction, cleanupJobAction, setJobReportDraftAction, setJobReportShotAction, jobRemoteAction } from "../actions";
import type { JobPanel as JobPanelData } from "../jobs";
import { Markdown } from "@/components/Markdown";
import { testLinks } from "../test-links";
import { latestLine } from "../worker-activity";
import { FixIt } from "./fix-it";
import { ActivityList } from "./activity-list";
import { WS_CHANGED } from "./ChatPanel";
import { StageSteps } from "./stage-steps";

/**
 * What a job's card shows beneath its cells: the question a worker waits on (with the box to answer it), the branch and merge request
 * as links, the ticket's todos (the agent writes and ticks them; you add more), and — in review — the delivery Zeff proposes (push,
 * merge request) folded in.
 */
/**
 * New requests on the job's ticket (a comment asking for more, read by the AI): what it asks — and the buttons to send the job back into
 * implementation with exactly that (the ticket back into progress too), or to leave the job as it is.
 */
function NewRequest({ r }: { r: NonNullable<JobPanelData["requests"]>[number] }) {
  const t = useT();
  const [doing, setDoing] = useState<"take" | "drop" | null>(null);
  const [gone, setGone] = useState(false);
  const [open, setOpen] = useState(false);
  if (gone) return null;
  // At once: gone from here, said so — back if the server says no.
  const decide = async (take: boolean) => {
    setDoing(take ? "take" : "drop");
    setGone(true);
    if (take) toast(t("Back into implementation — the job is “In Arbeit”."), { tone: "ok" });
    const res = await jobRequestAction(r.todoId, take);
    setDoing(null);
    if (!res.ok) {
      setGone(false);
      return toast(res.error ?? t("That didn't work."), { tone: "error" });
    }
    window.dispatchEvent(new Event(WS_CHANGED));
  };
  return (
    <div className="rounded-md bg-amber-50 p-2 text-sm ring-1 ring-amber-300 dark:bg-amber-950/40 dark:ring-amber-800">
      <div className="font-medium [overflow-wrap:anywhere] text-amber-900 dark:text-amber-200">📝 {r.text}</div>
      <button type="button" className="mt-0.5 cursor-pointer text-xs text-amber-800 underline dark:text-amber-300" onClick={() => setOpen((v) => !v)}>
        {open ? t("Hide what the agent is told") : t("What the agent is told")}
      </button>
      {open && <Markdown text={r.instruction} className="mt-1 !text-xs" />}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <button type="button" disabled={!!doing} onClick={() => void decide(true)} className="cursor-pointer rounded bg-amber-600 px-2 py-0.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-60">
          {doing === "take" ? t("Sending it back …") : t("Back into implementation with these")}
        </button>
        <button type="button" disabled={!!doing} onClick={() => void decide(false)} className="cursor-pointer rounded px-2 py-0.5 text-xs text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100 disabled:opacity-60 dark:text-amber-200 dark:ring-amber-800 dark:hover:bg-amber-900/40">
          {doing === "drop" ? "…" : t("Not needed")}
        </button>
      </div>
    </div>
  );
}

/** `todosShown`: the card has its own todos chip (it has a ticket key) — this panel doesn't show them twice. */
export function JobPanel({ rowId, panel, todosShown = false, noStage = false }: { rowId: number; panel: JobPanelData; todosShown?: boolean; /** The stage's steps shown elsewhere (the workbench, above it). */ noStage?: boolean }) {
  const t = useT();
  // The delivery is open while the job waits for your check, or while it has steps to run — unless you folded it.
  const [folded, setOpen] = useState<boolean | null>(null);
  const open = folded ?? (panel.state === "Zur Prüfung" || !!panel.after || panel.delivery?.status === "open");
  const [todosOpen, setTodosOpen] = useState(false);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState(panel.plan ?? "");
  const [editPlan, setEditPlan] = useState(false);
  const [allSteps, setAllSteps] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  // (while its agent works — plans or implements — the board reads itself again every few seconds: its progress, its questions, its next column)
  const working = panel.worker?.status === "running" || panel.worker?.status === "queued";
  useEffect(() => {
    if (!working) return;
    // (not while the tab is hidden; the board reads one at a time — a slow read is never asked for twice)
    const id = setInterval(() => document.visibilityState === "visible" && window.dispatchEvent(new Event(WS_CHANGED)), 5000);
    return () => clearInterval(id);
  }, [working]);
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  // A permission answered here: hidden at once (the session takes a moment to let go of it — the next look would show it again), the board read again shortly after.
  // What a worker that isn't at work waits for, said where it says that it waits.
  const waitsFor = panel.permission
    ? t("Waiting for your permission: {what}", { what: panel.permission.title.slice(0, 80) })
    : panel.question
      ? t("Waiting for your answer to its question")
      : panel.waiting?.length
        ? t("Waiting for you: {what}", { what: panel.waiting[0].slice(0, 80) })
        : panel.said
          ? t("Waiting for your reply")
          : panel.worker?.status === "queued"
            ? t("Waiting for a free worker")
            : t("Turn finished — Zeff takes the next step by itself");
  const askKey = panel.permission ? `${panel.permission.title}|${panel.permission.detail ?? ""}` : "";
  const [answeredAsk, setAnsweredAsk] = useState<string | null>(null);
  // (once the session has let go of it, the same question asked again later shows again)
  useEffect(() => {
    if (!askKey) setAnsweredAsk(null);
  }, [askKey]);
  // A reply sent: its box goes at once (the next look at the board may take a while) — a new message of the agent shows again.
  const [answeredSaid, setAnsweredSaid] = useState<string | null>(null);
  // The same for the job's question: gone with your click (back if the answer didn't get through).
  const [answeredQuestion, setAnsweredQuestion] = useState<string | null>(null);
  // (the board has caught up: the same words asked again later show again)
  if (answeredQuestion !== null && !panel.question) setAnsweredQuestion(null);
  if (answeredSaid !== null && !panel.said) setAnsweredSaid(null);
  const planChanged = plan !== (panel.plan ?? "");
  const changed = () => window.dispatchEvent(new Event(WS_CHANGED));
  const stop = { onClick: (e: React.MouseEvent) => e.stopPropagation(), onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation() };

  /** `okText`: what the toast says — a function when it depends on the answer. Whether it worked. */
  const act = async <R extends { ok: true } | { ok: false; error: string }>(fn: () => Promise<R>, okText: string | ((r: Extract<R, { ok: true }>) => string)): Promise<boolean> => {
    setBusy(true);
    let r: R;
    try {
      r = await fn();
    } catch (e) {
      // (the call itself failed — the server away, this page older than the server: said, and the button is yours again, not turning for good)
      toast(e instanceof Error && e.message ? e.message : t("That didn't reach Zeff — try again."), { tone: "error" });
      changed();
      return false;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      toast(r.error, { tone: "error" });
      changed();
      return false;
    }
    toast(typeof okText === "string" ? okText : okText(r as Extract<R, { ok: true }>), { tone: "ok" });
    changed();
    return true;
  };

  const send = async () => {
    if (!answer.trim() || busy) return;
    setAnsweredQuestion(panel.question ?? null);
    // (the toast says where the job went: on with the agent — or to you, when it could not go on)
    const sent = await act(
      () => answerJobAction(rowId, answer),
      (r) => (r.state === "Zur Prüfung" || r.state === "Fehlgeschlagen" ? t("Answered — the job is now in “{state}”.", { state: r.state }) : t("Answered — the agent goes on.")),
    );
    // (an answer that didn't get through stays in the box)
    if (sent) setAnswer("");
    else setAnsweredQuestion(null);
  };

  // The delivery step at work (its button turns and says what it does), and what the steps did (with their links) — kept on the box.
  const [running, setRunning] = useState<number | null>(null);
  const [delivered, setDelivered] = useState<string[]>([]);
  const deliver = async (at: number) => {
    setBusy(true);
    setRunning(at);
    let r: Awaited<ReturnType<typeof runJobDeliveryAction>>;
    try {
      r = await runJobDeliveryAction(rowId, [at]);
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : String(e) } as typeof r;
    } finally {
      setBusy(false);
      setRunning(null);
    }
    if (!r.ok) {
      toast(r.error, { tone: "error" });
      return changed();
    }
    setDelivered((v) => [...v, ...r.done]);
    toast(r.done.join(" · ") || t("Done."), { tone: "ok" });
    changed();
  };

  const d = panel.delivery;
  // A delivery to run (open); a dismissed or finished one leaves room to propose it again for what the worker did since.
  const hasPush = !!d?.delivers && d.status === "open";
  // (the report for the ticket alone — a round after the delivery — is shown too: its screenshots, its button)
  const shown = !!d && (d.delivers || d.ops.length > 0);
  const todos = panel.todos ?? [];
  const doneCount = todos.filter((x) => x.status === "done").length;
  const link = "inline-flex max-w-full items-center gap-1 truncate rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700";
  return (
    <div className="mt-1.5 space-y-1.5" {...stop}>
      {!noStage && (panel.after || panel.jiraMove) && <StageSteps rowId={rowId} after={panel.after} jiraMove={panel.jiraMove} />}
      {panel.requests?.map((r) => <NewRequest key={r.todoId} r={r} />)}
      {panel.question && panel.question === answeredQuestion && busy && <div className="text-xs text-zinc-500">{t("Sending your answer …")}</div>}
      {panel.question && panel.question !== answeredQuestion && (
        <div className="rounded-md bg-amber-50 p-2 text-sm ring-1 ring-amber-300 dark:bg-amber-950/40 dark:ring-amber-800">
          <div className="font-medium [overflow-wrap:anywhere] text-amber-800 dark:text-amber-300">❓ {panel.question}</div>
          <textarea
            className="input mt-1.5 w-full text-sm"
            rows={2}
            value={answer}
            readOnly={busy}
            placeholder={t("Your answer …")}
            aria-label={t("Your answer")}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
            }}
          />
          <button type="button" className="btn btn-primary btn-sm mt-1" disabled={busy || !answer.trim()} aria-busy={!!busy || undefined} onClick={() => void send()}>
            {t("Answer")}
          </button>
        </div>
      )}

      {panel.worker && (
        <div className="flex flex-wrap items-center gap-1.5">
          <WorkerBadge worker={panel.worker} />
          {/* (one line: the agent, its mode, its model) */}
          {panel.worker.models && (
            <>
              <select
                className="input w-auto min-w-0 flex-1 py-0.5 text-xs"
                value={panel.worker.auto ? "auto" : "ask"}
                disabled={busy}
                aria-label={t("The agent's mode")}
                title={t("Whether this job's workers ask before they act: the one at work is switched at once, every later one starts that way")}
                onChange={(e) => {
                  const auto = e.target.value === "auto";
                  void act(
                    async () => {
                      const r = await setJobAutoAction(rowId, panel.worker!.run, auto);
                      if (r.ok) setTimeout(changed, 1500);
                      return r;
                    },
                    (r) => (r.now ? t("Mode switched.") : t("Saved — the next worker of this job starts that way.")),
                  );
                }}
              >
                <option value="auto">{t("Auto")}</option>
                <option value="ask">{t("Asks first")}</option>
              </select>
              <select
                className="input w-auto min-w-0 flex-1 py-0.5 text-xs"
                value={panel.worker.chosen ?? ""}
                disabled={busy}
                aria-label={t("The agent's model")}
                title={t("The model of this job's workers: the one at work is switched for its next step, every later one starts with it")}
                onChange={(e) => {
                  const model = e.target.value;
                  void act(
                    async () => {
                      const r = await setJobModelAction(rowId, panel.worker!.run, model);
                      if (r.ok) setTimeout(changed, 500);
                      return r;
                    },
                    (r) => (r.now ? t("Model switched — for this worker's next step and all later ones.") : t("Model saved — the next worker of this job starts with it.")),
                  );
                }}
              >
                <option value="">{t("Model: default")}</option>
                {panel.worker.models.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      )}
      {panel.plan === undefined && panel.planSteps && panel.planSteps.length > 0 && (
        <div className="min-w-0 overflow-hidden rounded-md bg-sky-50 p-2 text-sm ring-1 ring-sky-200 dark:bg-sky-950/40 dark:ring-sky-900">
          <div className="font-medium text-sky-800 dark:text-sky-300">
            📝 {t("The plan")} · {panel.planSteps.filter((x) => x.done).length}/{panel.planSteps.length}
          </div>
          <ol className="mt-1 space-y-1">
            {panel.planSteps.map((st, i) => (
              <li key={st.todoId ?? i} className="flex min-w-0 items-start gap-1.5 text-xs" title={st.text}>
                <span aria-hidden className={`mt-px shrink-0 ${st.done ? "text-emerald-600 dark:text-emerald-400" : "text-zinc-400"}`}>
                  {st.done ? "☑" : "☐"}
                </span>
                <span className={`min-w-0 line-clamp-1 [overflow-wrap:anywhere] ${st.done ? "text-zinc-500 line-through" : ""}`}>{st.text}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {/* (a checker at work: what it does is in its own row below, not in a second box) */}
      {panel.plan === undefined && working && panel.activity && !panel.team?.reports.some((r) => r.now) && (
        <div className="min-w-0 overflow-hidden rounded-md bg-indigo-50 p-2 text-sm ring-1 ring-indigo-200 dark:bg-indigo-950/40 dark:ring-indigo-900">
          <button type="button" className="flex w-full min-w-0 items-center gap-1 text-left text-xs font-semibold text-indigo-800 dark:text-indigo-300" aria-expanded={showActivity} onClick={() => setShowActivity((v) => !v)}>
            <span aria-hidden>{showActivity ? "▾" : "▸"}</span>
            <span className="shrink-0">{panel.worker?.busy === false ? `⏸ ${waitsFor}` : `⚙ ${panel.state && panel.state !== "In Arbeit" ? `${panel.state} …` : t("Working …")}`}</span>
            {panel.activity.length > 0 && <span className="ml-1 min-w-0 truncate font-normal text-indigo-700/80 dark:text-indigo-400/80">{latestLine(panel.activity)}</span>}
          </button>
          {showActivity && (
            <div className="mt-1.5 rounded bg-white/70 p-1.5 dark:bg-zinc-900/60">
              <ActivityList steps={panel.activity} />
            </div>
          )}
        </div>
      )}
      {panel.permission && panel.worker && answeredAsk !== askKey && (
        <div className="rounded-md bg-amber-50 p-2 text-sm ring-1 ring-amber-300 dark:bg-amber-950/40 dark:ring-amber-800">
          <div className="font-medium text-amber-800 dark:text-amber-300">🔐 {panel.permission.title}</div>
          {panel.permission.detail && <pre className="mt-1 max-h-32 overflow-auto font-mono text-xs whitespace-pre-wrap text-amber-900 dark:text-amber-200">{panel.permission.detail}</pre>}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {panel.permission.options.map((o) => (
              <button
                key={o.id}
                type="button"
                className={`btn btn-sm ${/allow|approve|yes/i.test(o.kind) ? "btn-primary" : ""}`}
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() =>
                  void act(async () => {
                    const r = await answerJobWorkerAction(panel.worker!.run, { option: o.id });
                    if (r.ok) {
                      setAnsweredAsk(askKey);
                      setTimeout(changed, 2000);
                    }
                    return r.ok ? { ok: true as const } : r;
                  }, t("Answered — the agent goes on."))
                }
              >
                {o.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {panel.said && panel.said !== answeredSaid && !panel.question && panel.worker && (
        <div className="rounded-md bg-amber-50 p-2 text-sm ring-1 ring-amber-300 dark:bg-amber-950/40 dark:ring-amber-800">
          <div className="font-medium text-amber-800 dark:text-amber-300">💬 {t("The agent waits for your reply")}</div>
          <div className="mt-1 max-h-32 overflow-auto text-xs whitespace-pre-wrap text-amber-900 dark:text-amber-200">{panel.said}</div>
          <textarea className="input mt-1.5 w-full text-sm" rows={2} value={answer} readOnly={busy} placeholder={t("Your answer …")} aria-label={t("Your answer")} onChange={(e) => setAnswer(e.target.value)} />
          <button
            type="button"
            className="btn btn-primary btn-sm mt-1"
            disabled={busy || !answer.trim()}
            aria-busy={busy || undefined}
            onClick={() => void act(async () => { const r = await answerJobWorkerAction(panel.worker!.run, { text: answer }); if (r.ok) { setAnswer(""); setAnsweredSaid(panel.said ?? null); } return r.ok ? { ok: true as const } : r; }, t("Sent — the agent goes on."))}
          >
            {t("Answer")}
          </button>
        </div>
      )}
      {panel.waiting && panel.waiting.length > 0 && !panel.permission && (
        <a
          href={`/work?run=${panel.worker?.run ?? ""}`}
          className="block rounded-md bg-amber-50 p-2 text-sm ring-1 ring-amber-300 hover:bg-amber-100 dark:bg-amber-950/40 dark:ring-amber-800"
          title={t("Open its session to answer")}
        >
          <div className="font-medium text-amber-800 dark:text-amber-300">🔐 {t("Waits for you")}</div>
          {panel.waiting.map((w, i) => (
            <div key={i} className="truncate text-xs text-amber-900 dark:text-amber-200">
              {w}
            </div>
          ))}
          <div className="mt-0.5 text-xs text-amber-700 underline dark:text-amber-400">{t("Open the session to allow or answer")} →</div>
        </a>
      )}
      {panel.plan !== undefined && (
        <div className="min-w-0 overflow-hidden rounded-md bg-sky-50 p-2 text-sm ring-1 ring-sky-200 dark:bg-sky-950/40 dark:ring-sky-900">
          {panel.state === "Planung" ? (
            <button type="button" className="flex w-full items-center gap-1 text-left text-xs font-semibold text-sky-800 dark:text-sky-300" aria-expanded={showActivity} onClick={() => setShowActivity((v) => !v)}>
              <span aria-hidden>{showActivity ? "▾" : "▸"}</span> {t("📝 Planning …")}
              {panel.activity && panel.activity.length > 0 && <span className="ml-auto min-w-0 truncate font-normal text-sky-700/80 dark:text-sky-400/80">{latestLine(panel.activity)}</span>}
            </button>
          ) : (
            <div className="text-xs font-semibold text-sky-800 dark:text-sky-300">{t("📝 Plan to check")}</div>
          )}
          {panel.state === "Planung" && showActivity && (
            <div className="mt-1.5 rounded bg-white/70 p-1.5 dark:bg-zinc-900/60">
              <ActivityList steps={panel.activity ?? []} />
            </div>
          )}
          {panel.planSteps && panel.planSteps.length > 0 && !editPlan && (
            <ol className="mt-1.5 space-y-1">
              {panel.planSteps.map((st, i) => (
                <li key={st.todoId ?? i} className="flex min-w-0 items-start gap-1.5 text-xs" title={st.text}>
                  <span aria-hidden className={`mt-px shrink-0 ${st.done ? "text-emerald-600 dark:text-emerald-400" : "text-zinc-400"}`}>
                    {st.done ? "☑" : "☐"}
                  </span>
                  <span className={`min-w-0 [overflow-wrap:anywhere] ${allSteps ? "" : "line-clamp-2"} ${st.done ? "text-zinc-500 line-through" : ""}`}>
                    <span className="mr-1 font-medium text-zinc-500">{i + 1}.</span>
                    {st.text}
                  </span>
                </li>
              ))}
              <li>
                <button type="button" className="text-xs text-sky-700 hover:underline dark:text-sky-400" onClick={() => setAllSteps((v) => !v)}>
                  {allSteps ? t("Shorter") : t("Each step in full")}
                </button>
              </li>
            </ol>
          )}
          {panel.state === "Plan prüfen" ? (
            <>
              {(editPlan || !panel.planSteps?.length) && <textarea className="input mt-1.5 w-full font-mono text-xs" rows={Math.min(16, Math.max(4, plan.split(String.fromCharCode(10)).length + 1))} value={plan} readOnly={busy} aria-label={t("The plan")} onChange={(e) => setPlan(e.target.value)} />}
              <div className="mt-1 flex flex-wrap gap-1.5">
                {panel.planSteps && panel.planSteps.length > 0 && (
                  <button type="button" className="btn btn-sm" onClick={() => setEditPlan((v) => !v)}>
                    {editPlan ? t("Show the steps") : t("Edit the plan")}
                  </button>
                )}
                {planChanged && (
                  <button type="button" className="btn btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void act(async () => { const r = await setCellAction(rowId, "job_plan", plan); return r.ok ? { ok: true as const } : r; }, t("Plan saved."))}>
                    {t("Save the plan")}
                  </button>
                )}
                <button type="button" className="btn btn-sm" disabled={busy} aria-expanded={noteOpen} onClick={() => setNoteOpen((v) => !v)}>
                  {t("Plan again …")}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !plan.trim()}
                  aria-busy={busy || undefined}
                  onClick={() =>
                    void act(async () => {
                      if (planChanged) {
                        const s = await setCellAction(rowId, "job_plan", plan);
                        if (!s.ok) return s;
                      }
                      const r = await approvePlanAction(rowId);
                      return r.ok ? { ok: true as const } : r;
                    }, t("Approved — to Ready."))
                  }
                >
                  {t("Approve the plan")}
                </button>
              </div>
              {noteOpen && (
                <div className="mt-1.5 space-y-1.5 rounded-md bg-white/70 p-1.5 dark:bg-zinc-900/60">
                  {[
                    t("First do what can be done now — put the open questions last"),
                    t("Smaller steps — each one testable on its own"),
                    t("Leave out what isn't asked for in the ticket"),
                  ].map((q) => (
                    <label key={q} className="flex items-start gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-3.5 shrink-0 accent-sky-600"
                        checked={note.split("\n").includes(q)}
                        onChange={(e) => setNote((cur) => (e.target.checked ? [...cur.split("\n").filter(Boolean), q] : cur.split("\n").filter((x) => x !== q)).join("\n"))}
                      />
                      <span>{q}</span>
                    </label>
                  ))}
                  <textarea className="input w-full text-xs" rows={2} value={note} placeholder={t("What should be different in the plan …")} aria-label={t("Your note on the plan")} onChange={(e) => setNote(e.target.value)} />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    aria-busy={busy || undefined}
                    onClick={() =>
                      void act(async () => {
                        const r = await replanJobAction(rowId, note);
                        if (r.ok) (setNote(""), setNoteOpen(false));
                        return r.ok ? { ok: true as const } : r;
                      }, t("The agent plans again."))
                    }
                  >
                    {note.trim() ? t("Plan again with this") : t("Plan again")}
                  </button>
                </div>
              )}
            </>
          ) : (
            panel.plan && !panel.planSteps?.length && <pre className="mt-1 max-h-48 overflow-auto font-mono text-xs whitespace-pre-wrap">{panel.plan}</pre>
          )}
        </div>
      )}

      {panel.state === "Fehlgeschlagen" && <FixIt rowId={rowId} kind="job-failed" />}
      {panel.team && <TeamReports rowId={rowId} team={panel.team} activity={working ? panel.activity : undefined} waiting={panel.worker?.busy === false ? waitsFor : undefined} />}
      {panel.recheck && (
        <div className="flex flex-wrap items-center gap-1.5" {...stop}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            aria-busy={busy || undefined}
            title={t("Stops the check if it is still running and starts it again — e.g. once the VPN or the build environment is up")}
            onClick={() => void act(async () => { const r = await restartStageAction(rowId); return r.ok ? { ok: true as const } : r; }, t("{name} checks again.", { name: panel.recheck! }))}
          >
            ↻ {t("Check again")} · {panel.recheck}
          </button>
        </div>
      )}

      {panel.links && (panel.links.branch || panel.links.mr) && (
        <div className="flex flex-wrap items-center gap-1">
          {panel.links.branch &&
            (panel.links.branch.url ? (
              <a className={link} href={panel.links.branch.url} target="_blank" rel="noreferrer" title={panel.links.branch.name}>
                ⎇ <span className="truncate">{panel.links.branch.name}</span> ↗
              </a>
            ) : (
              <span className={link} title={t("Only on this computer so far — not pushed")}>
                ⎇ <span className="truncate">{panel.links.branch.name}</span>
              </span>
            ))}
          {panel.links.mr && (
            <a className={`${link} ${/merged/i.test(panel.links.mr.state ?? "") ? "!bg-violet-100 dark:!bg-violet-950" : /opened/i.test(panel.links.mr.state ?? "") ? "!bg-emerald-100 dark:!bg-emerald-950" : ""}`} href={panel.links.mr.url} target="_blank" rel="noreferrer" title={panel.links.mr.state ?? ""}>
              MR {panel.links.mr.label} ↗
            </a>
          )}
        </div>
      )}

      {panel.ticket && !todosShown && (
        <div>
          <button
            type="button"
            aria-expanded={todosOpen}
            onClick={() => setTodosOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            title={t("The todos on {ticket} — the agent writes and ticks them, you add more", { ticket: panel.ticket })}
          >
            {todosOpen ? "▾" : "▸"} {todos.length ? `☑ ${doneCount}/${todos.length}` : t("+ Todo")}
          </button>
          {todosOpen && (
            <div className="mt-1.5">
              <TodoBlock k={panel.ticket} todos={todos} onChanged={changed} compact />
            </div>
          )}
        </div>
      )}

      {(panel.state === "Zur Prüfung" || panel.state === "Fertig") && (
        <div className="flex flex-wrap items-center gap-1.5">
          {!hasPush && (
            <button type="button" className="btn btn-sm" disabled={busy} aria-busy={!!busy || undefined} onClick={() => void act(() => proposeJobDeliveryAction(rowId), t("Delivery proposed."))} title={t("Look at the worker's branch and propose push and merge request")}>
              ⚡ {t("Propose delivery")}
            </button>
          )}
        </div>
      )}

      {panel.uncommitted && panel.uncommitted.length > 0 && <Uncommitted rowId={rowId} files={panel.uncommitted} />}

      {d && shown && (
        <div>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="inline-flex max-w-full items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-xs text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
            title={d.text}
          >
            {open ? "▾" : "▸"} <span className="truncate">{d.status === "done" ? `✓ ${t("Delivered")}` : `⚡ ${t("Delivery")}`}</span>
          </button>
          {open && (
            <div className="mt-1 space-y-1.5 rounded-md border border-indigo-200 p-2 text-xs dark:border-indigo-900">
              <div className="text-zinc-700 dark:text-zinc-200">{d.text}</div>
              {d.status === "done" ? (
                <div className="text-emerald-700 dark:text-emerald-400">{d.note || t("Done.")}</div>
              ) : d.status === "dismissed" ? (
                <div className="text-zinc-400">{t("Dismissed.")}</div>
              ) : (
                <DeliverySteps rowId={rowId} d={d} jira={panel.jira} busy={busy} running={running} held={!!panel.uncommitted?.length} onRun={(at) => void deliver(at)} />
              )}
              {panel.mrPipeline && <PipelineProgress host={panel.mrPipeline.host} project={panel.mrPipeline.project} iid={panel.mrPipeline.iid} merged={panel.mrPipeline.merged} />}
              {panel.jira && d.status === "open" && <JiraShots rowId={rowId} jira={panel.jira} />}
              {(delivered.length > 0 || panel.links?.branch?.url || panel.links?.mr || panel.jira?.url) && (
                <div className="space-y-0.5 border-t border-indigo-100 pt-1.5 dark:border-indigo-900">
                  <div className="flex flex-wrap items-center gap-1">
                    {panel.links?.branch?.url && (
                      <a className={link} href={panel.links.branch.url} target="_blank" rel="noreferrer" title={t("The branch on GitLab")}>
                        ⎇ <span className="truncate">{panel.links.branch.name}</span> ↗
                      </a>
                    )}
                    {panel.links?.mr && (
                      <a className={link} href={panel.links.mr.url} target="_blank" rel="noreferrer" title={panel.links.mr.state ?? ""}>
                        MR {panel.links.mr.label}
                        {panel.links.mr.state ? ` · ${panel.links.mr.state}` : ""} ↗
                      </a>
                    )}
                    {panel.jira?.url && (
                      <a className={link} href={panel.jira.url} target="_blank" rel="noreferrer">
                        🎫 {panel.jira.ticket} ↗
                      </a>
                    )}
                  </div>
                  {delivered.map((line, i) => (
                    <div key={i} className="[overflow-wrap:anywhere] text-emerald-800 dark:text-emerald-300">
                      ✓ <Linked text={line} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {panel.jira && <JiraReport jira={panel.jira} />}
    </div>
  );
}

const PROVIDER_NAMES: Record<string, string> = { copilot: "Copilot", claude: "Claude", codex: "Codex", agent: "Agent" };

/** Which AI works on it: its backend and model — turning while it is at it. */
export function WorkerBadge({ worker }: { worker: { provider: string; model?: string | null; status?: string; run?: number; busy?: boolean } }) {
  // (turning only while it works — a session waiting for you, or left open, is still "running")
  const working = worker.busy ?? worker.status === "running";
  const name = PROVIDER_NAMES[worker.provider] ?? worker.provider;
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-medium text-violet-800 dark:bg-violet-950 dark:text-violet-300" title={`${name}${worker.model ? ` · ${worker.model}` : ""}${worker.status ? ` — ${worker.status}` : ""}`}>
      {working && <span className="zeff-spinner zeff-spinner-sweep inline-block size-2.5 rounded-full border-2 border-current border-t-transparent" aria-hidden />}
      <span className="truncate">
        {name}
        {worker.model ? ` · ${worker.model}` : ""}
      </span>
    </span>
  );
}

/**
 * A report to read and use: its Markdown (links to click), its text to select — the board's card around it isn't dragged while the
 * mouse is on it —, a command or other code copied by a click, and the whole of it by its button.
 */
function ReportText({ text }: { text: string }) {
  const t = useT();
  const copy = (value: string) =>
    void navigator.clipboard.writeText(value).then(
      () => toast(t("Copied."), { tone: "ok" }),
      () => toast(t("That didn't work."), { tone: "error" }),
    );
  const held = useRef<HTMLElement | null>(null);
  const drag = (on: boolean, from?: HTMLElement) => {
    if (!on) held.current = from?.closest<HTMLElement>('[draggable="true"]') ?? null;
    if (held.current) held.current.draggable = on;
  };
  // (closed or gone while the mouse is on it: the card is draggable again)
  useEffect(() => () => void (held.current && (held.current.draggable = true)), []);
  return (
    <div className="mt-1 cursor-text select-text" onPointerEnter={(e) => drag(false, e.currentTarget)} onPointerLeave={() => drag(true)}>
      <div className="flex justify-end">
        <button type="button" className="btn btn-sm" onClick={() => copy(text)}>
          ⧉ {t("Copy")}
        </button>
      </div>
      <div
        className="max-h-72 overflow-auto [overflow-wrap:anywhere] [&_code]:cursor-copy"
        onClick={(e) => {
          const code = (e.target as HTMLElement).closest("code, pre");
          if (code && !window.getSelection()?.toString()) copy(code.textContent ?? "");
        }}
      >
        <Markdown text={text} className="!text-xs" />
      </div>
    </div>
  );
}

/** The places to test it, taken from the how-to-test text: each link by its name, with what its line says about it — always in view. */
function TestLinks({ rowId, text }: { rowId: number; text: string }) {
  const t = useT();
  const links = testLinks(text);
  // Does each page answer now? Asked when shown, every 10 seconds while the tab is looked at, and at once when you come back to it —
  // a server that stopped turns its link red again.
  const [states, setStates] = useState<Record<string, { ok: boolean; status: number | null }>>({});
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let gone = false;
    const ask = async () => {
      if (document.visibilityState === "hidden") return;
      const r = await checkTestLinksAction(rowId);
      // (no answer about them: nothing stays green from before)
      if (!gone) setStates(r.ok ? r.states : {});
    };
    void ask();
    const every = setInterval(ask, 10000);
    document.addEventListener("visibilitychange", ask);
    return () => {
      gone = true;
      clearInterval(every);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [rowId, text, again]);
  if (!links.length) return null;
  const down = links.some((l) => states[l.href] && !states[l.href].ok);
  return (
    <div className="rounded-md bg-emerald-50 p-1.5 ring-1 ring-emerald-200 dark:bg-emerald-950/30 dark:ring-emerald-900" data-test-links>
      <div className="mb-1 text-xs font-semibold">🔗 {t("Test it here")}</div>
      <ul className="space-y-1">
        {links.map((l) => (
          <li key={l.href} className="text-xs [overflow-wrap:anywhere]">
            <div className="flex items-start gap-2">
              <a href={l.href} target="_blank" rel="noreferrer" draggable={false} className="min-w-0 font-medium text-indigo-600 underline decoration-indigo-300 hover:decoration-indigo-600 dark:text-indigo-400" title={l.href}>
                {l.label} ↗
              </a>
              <div className={`ml-auto shrink-0 text-right text-[11px] font-medium ${!states[l.href] ? "text-zinc-400" : states[l.href].ok ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400"}`} role="status" data-link-state={states[l.href] ? (states[l.href].ok ? "up" : "down") : "checking"}>
                {!states[l.href] ? t("checking …") : states[l.href].ok ? `✓ ${t("loads")}` : states[l.href].status ? `✕ ${t("answers with error {status}", { status: states[l.href].status! })}` : `✕ ${t("not reachable — is it started?")}`}
              </div>
            </div>
            {l.note && <div className="text-[11px] text-zinc-500">{l.note}</div>}
          </li>
        ))}
      </ul>
      {down && (
        <div className="mt-1.5">
          <FixIt rowId={rowId} kind="test-links" onCheck={() => setAgain((n) => n + 1)} />
        </div>
      )}
    </div>
  );
}

/** A team's reports on the card: each checker's (its verdict; the one at work now), why it came to you as it is, and how you test it yourself. */
function TeamReports({ rowId, team, activity, waiting }: { rowId: number; team: NonNullable<JobPanelData["team"]>; /** What the checker at work does right now, and whether it only waits. */ activity?: JobPanelData["activity"]; waiting?: string }) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  const item = (key: string, head: React.ReactNode, text: string, tone: string, steps?: JobPanelData["activity"]) => (
    <li key={key} className={`min-w-0 overflow-hidden rounded-md p-1.5 ring-1 ${tone}`}>
      <button type="button" className="flex w-full min-w-0 items-center gap-1 text-left text-xs font-semibold" aria-expanded={open === key} onClick={() => setOpen((v) => (v === key ? null : key))}>
        <span aria-hidden>{open === key ? "▾" : "▸"}</span>
        {head}
      </button>
      {open === key && !!steps?.length && (
        <div className="mt-1.5 rounded bg-white/70 p-1.5 dark:bg-zinc-900/60">
          <ActivityList steps={steps} />
        </div>
      )}
      {open === key && (text || !steps?.length) && <ReportText text={text || t("Nothing yet …")} />}
    </li>
  );
  return (
    <div className="space-y-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {team.note && <div className="rounded-md bg-amber-50 p-1.5 text-xs text-amber-900 ring-1 ring-amber-300 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-800">⚠ {team.note}</div>}
      {team.howto && team.reports.some((r) => r.now || r.stale) && <div className="text-[11px] font-medium text-amber-700 dark:text-amber-400">⏳ {t("Being checked again — the links and test instructions may be outdated until it is done.")}</div>}
      {team.howto && <TestLinks rowId={rowId} text={team.howto} />}
      <ul className="space-y-1">
        {team.reports.map((r) =>
          item(
            r.name,
            <>
              <span className="shrink-0">{r.name}</span>
              {r.now && !!activity?.length && <span className="min-w-0 truncate font-normal text-indigo-700/80 dark:text-indigo-400/80">{latestLine(activity)}</span>}
              {r.now ? (
                <span className="ml-auto shrink-0 font-normal text-zinc-500">{waiting ? `⏸ ${waiting}` : r.stale ? `⏳ ${t("new report being written …")}` : t("checking …")}</span>
              ) : r.stale ? (
                <span className="ml-auto shrink-0 font-normal text-zinc-500">{t("outdated — to be checked again")}</span>
              ) : r.verdict === "pass" ? (
                <span className="ml-auto shrink-0 text-emerald-700 dark:text-emerald-400">✓ {t("approved")}</span>
              ) : r.verdict === "changes" ? (
                <span className="ml-auto shrink-0 text-rose-700 dark:text-rose-400">✗ {t("changes needed")}</span>
              ) : r.was ? (
                <span className="ml-auto shrink-0 font-normal text-zinc-500" title={t("The work changed since — not checked again.")}>
                  {r.was.verdict === "pass" ? `✓ ${t("approved")}` : `✗ ${t("changes needed")}`}
                  {r.was.at ? ` · ${new Date(r.was.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}` : ""} · {t("changed since")}
                </span>
              ) : null}
            </>,
            r.stale && r.text ? `> ⏳ ${t("Outdated: this is the report of the previous round.")}

${r.text}` : r.text,
            r.now ? "bg-indigo-50 ring-indigo-200 dark:bg-indigo-950/40 dark:ring-indigo-900" : r.stale ? "bg-zinc-50 opacity-60 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-800" : r.verdict === "changes" ? "bg-rose-50 ring-rose-200 dark:bg-rose-950/30 dark:ring-rose-900" : "bg-zinc-50 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-800",
            r.now ? activity : undefined,
          ),
        )}
      </ul>
      {!!team.rounds && <div className="text-[11px] text-zinc-500">{t("{n} round(s) sent back", { n: team.rounds })}</div>}
      {!!team.checks?.length && (
        <details className="text-[11px] text-zinc-600 dark:text-zinc-400">
          <summary className="cursor-pointer select-none">{t("Check history ({n})", { n: team.checks.length })}</summary>
          <ol className="mt-1 space-y-0.5 pl-1">
            {[...team.checks].reverse().map((c, i) => (
              <li key={`${c.at}-${i}`} className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="tabular-nums text-zinc-500">{new Date(c.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</span>
                <span className="font-medium">{c.name}</span>
                <span className={c.verdict === "pass" ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400"}>{c.verdict === "pass" ? `✓ ${t("approved")}` : `✗ ${t("changes needed")}`}</span>
                {c.commit && <code className="text-zinc-500">{c.commit.slice(0, 8)}</code>}
                {c.run && <span className="text-zinc-500">W-{c.run}</span>}
                {c.answer && <span className="text-zinc-500">{t("with your answer")}</span>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

/** A line with its addresses as links (what a delivery step did: the merge request's, the ticket's). */
function Linked({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s)]+)/g);
  return (
    <>
      {parts.map((x, i) =>
        /^https?:\/\//.test(x) ? (
          <a key={i} href={x} target="_blank" rel="noreferrer" className="underline">
            {x.replace(/^https?:\/\/[^/]+/, "").slice(0, 60) || x} ↗
          </a>
        ) : (
          <span key={i}>{x}</span>
        ),
      )}
    </>
  );
}

/** What a step does while it runs — a push waits for the repo's git hooks, so it says so. */
const RUNNING: Record<string, string> = { "git-push": "Pushing … (the repo's git hooks run first)", "gitlab-open-mr": "Opening the merge request …", "gitlab-merge": "Merging …", "git-merge-main": "Merging …", "jira-report": "Reporting on Jira …" };

/**
 * The delivery's steps as buttons, one group per branch (an earlier branch's apart, marked; the job's branch now first) — the report for
 * the Jira ticket last, ready once the merge request is merged. The step at work turns and says what it does.
 */
function DeliverySteps({ rowId, d, jira, busy, running, held = false, onRun }: { rowId: number; d: NonNullable<JobPanelData["delivery"]>; jira?: JobPanelData["jira"]; busy: boolean; running: number | null; /** Changes not committed: no push until they are. */ held?: boolean; onRun: (at: number) => void }) {
  const t = useT();
  // (a push only when its remote answers — GitLab, GitHub, Bitbucket …: asked when the box opens, kept a minute on the server)
  // (push, open the merge request, merge: each needs the remote's host)
  const REMOTE = ["git-push", "gitlab-open-mr", "gitlab-merge"];
  const pushes = d.ops.some((o) => REMOTE.includes(o.type));
  const [remote, setRemote] = useState<{ ok: boolean; host: string | null; error?: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = useCallback(
    async (again = false) => {
      setAsking(true);
      const r = await jobRemoteAction(rowId, again);
      setAsking(false);
      setRemote(r.ok ? r.remote : { ok: false, host: null, error: r.error });
    },
    [rowId],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the remote asked when the steps show (a git call: not with the page)
    if (pushes) void ask();
  }, [pushes, ask]);
  const unreachable = pushes && !!remote && !remote.ok;
  const groups = new Map<string, typeof d.ops>();
  for (const o of d.ops) {
    const key = o.type === "jira-report" ? "~jira" : (o.branch ?? "");
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  const branches = [...groups.keys()].filter((k) => k && k !== "~jira");
  const several = branches.length > 1;
  const order = [...groups.keys()].sort((x, y) => (x === "~jira" ? 1 : y === "~jira" ? -1 : x === d.current ? -1 : y === d.current ? 1 : 0));
  const label = (o: (typeof d.ops)[number]) =>
    o.type === "git-push" ? `⬆ ${t("Push")}` : o.type === "gitlab-open-mr" ? `⎇ ${t("Open MR")}` : o.type === "gitlab-merge" ? `⎇ ${t("Merge")}` : o.type === "git-merge-main" ? `⎇ ${t("Merge into main")}` : o.type === "jira-report" ? `🎫 ${o.label}` : o.label;
  // (the one step to do next — the first of the job's branch, not one waiting for the merge — is the primary button)
  const next = order.flatMap((key) => (several && key !== "~jira" && !!d.current && key !== d.current ? [] : groups.get(key)!)).find((o) => !(o.type === "jira-report" && !jira?.merged))?.at;
  return (
    <div className="space-y-1.5">
      {unreachable && (
        <div className="flex flex-wrap items-center gap-1.5 rounded bg-red-50 px-1.5 py-1 text-[11px] text-red-800 ring-1 ring-red-200 dark:bg-red-950/30 dark:text-red-300 dark:ring-red-900">
          <span>⚠ {t("{host} doesn't answer — no push, no merge request until it does", { host: remote?.host ?? "origin" })}</span>
          {remote?.error && <span className="truncate opacity-80" title={remote.error}>({remote.error})</span>}
          <button type="button" disabled={asking} aria-busy={asking || undefined} onClick={() => void ask(true)} className="ml-auto cursor-pointer rounded px-1.5 ring-1 ring-red-300 hover:bg-red-100 disabled:cursor-wait dark:ring-red-800 dark:hover:bg-red-900/40">
            {asking ? t("asking …") : `↻ ${t("Ask again")}`}
          </button>
        </div>
      )}
      {order.map((key) => {
        const ops = groups.get(key)!;
        const old = several && key !== "~jira" && !!d.current && key !== d.current;
        return (
          <div key={key || "-"} className={old ? "rounded border border-dashed border-zinc-300 p-1.5 opacity-70 dark:border-zinc-700" : ""}>
            {key !== "~jira" && key && several && (
              <div className="mb-1 truncate text-[11px] text-zinc-500" title={key}>
                ⎇ {key} {key === d.current ? <span className="font-medium text-indigo-700 dark:text-indigo-300">· {t("the job's branch now")}</span> : old ? `· ${t("an earlier branch")}` : ""}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {ops.map((o) => {
                const waitsForMerge = o.type === "jira-report" && !jira?.merged;
                const primary = o.at === next;
                const offline = REMOTE.includes(o.type) && (unreachable || (asking && !remote));
                const blocked = offline || (o.type === "git-push" && (held || d.ops.some((x) => x.at < o.at && x.type === "git-merge-main")));
                return (
                  <button
                    key={o.at}
                    type="button"
                    className={`btn btn-sm ${primary ? "btn-primary" : ""}`}
                    disabled={busy || blocked}
                    aria-busy={running === o.at || undefined}
                    title={offline && unreachable ? t("{host} doesn't answer — not until it does", { host: remote?.host ?? "origin" }) : offline ? t("Asking the remote …") : blocked && held ? t("Not everything is committed — clean up first") : waitsForMerge ? t("Usually once the merge request is merged: {what}", { what: o.label }) : o.label}
                    onClick={() => onRun(o.at)}
                  >
                    {/* (the turning ring: the button's own while it is busy — globals.css) */}
                    {running === o.at ? t(RUNNING[o.type] ?? "Running …") : label(o)}
                  </button>
                );
              })}
              {groups.get(key)!.some((o) => o.type === "jira-report") && (
                <span className="text-[11px] text-zinc-500">{jira?.merged ? t("MR merged — ready") : t("waits for the merged MR")}{jira?.shots.length ? ` · ${t("{n} screenshot(s)", { n: jira.shots.length })}` : ` · ${t("no screenshots yet")}`}</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Changes on the job's branch that aren't committed: the push waits. "Clean up" sends its agent once more — it commits what belongs to the
 * work, drops leftovers, and comes straight back (no Code Review, no QA). At once: the card says it is at it.
 */
function Uncommitted({ rowId, files }: { rowId: number; files: string[] }) {
  const t = useT();
  const [sent, setSent] = useState(false);
  const go = async () => {
    setSent(true);
    toast(t("The agent cleans up — straight back to you, without Code Review and QA."), { tone: "ok" });
    const r = await cleanupJobAction(rowId);
    if (!r.ok) {
      setSent(false);
      return toast(r.error ?? t("That didn't work."), { tone: "error" });
    }
    window.dispatchEvent(new Event(WS_CHANGED));
  };
  return (
    <div className="rounded-md bg-amber-50 p-2 text-xs ring-1 ring-amber-300 dark:bg-amber-950/40 dark:ring-amber-800">
      <div className="font-medium text-amber-900 dark:text-amber-200">⚠ {t("{n} changed file(s) not committed — no push until they are", { n: files.length })}</div>
      <ul className="mt-0.5 list-inside list-disc text-amber-800 dark:text-amber-300">
        {files.slice(0, 6).map((f) => (
          <li key={f} className="truncate font-mono" title={f}>
            {f}
          </li>
        ))}
        {files.length > 6 && <li>… {t("{n} more", { n: files.length - 6 })}</li>}
      </ul>
      <button type="button" disabled={sent} onClick={() => void go()} className="mt-1.5 cursor-pointer rounded bg-amber-600 px-2 py-0.5 font-medium text-white hover:bg-amber-700 disabled:cursor-wait disabled:opacity-60">
        {sent ? t("The agent is cleaning up …") : `🧹 ${t("Clean up with the agent (skips Code Review and QA)")}`}
      </button>
    </div>
  );
}

/**
 * The report for the Jira ticket before it goes: QA's screenshots (a click opens one big) and the comment — edit it here; your text is
 * posted as you wrote it ("Zeff's draft" writes it anew).
 */
function JiraShots({ rowId, jira }: { rowId: number; jira: NonNullable<JobPanelData["jira"]> }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(jira.draft?.body ?? "");
  const [draft, setDraft] = useState(jira.draft);
  const [big, setBig] = useState<string | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the server's draft taken over while you don't edit it
    if (!editing) setDraft(jira.draft);
  }, [jira.draft, editing]);
  const [removed, setRemoved] = useState<string[]>(jira.removed ?? []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the server's list taken over
    setRemoved(jira.removed ?? []);
  }, [jira.removed]);
  const src = (name: string) => `/api/workspace/job-shots/${rowId}/${encodeURIComponent(name)}`;
  // A screenshot out of the report (or back in): at once — back if the server says no.
  const toggle = async (name: string, keep: boolean) => {
    const before = removed;
    setRemoved(keep ? removed.filter((x) => x !== name) : [...removed, name]);
    const r = await setJobReportShotAction(rowId, name, keep);
    if (!r.ok) {
      setRemoved(before);
      return toast(r.error ?? t("That didn't work."), { tone: "error" });
    }
    setRemoved(r.removed);
    setDraft((d) => (d ? { body: r.body, edited: r.edited } : d));
    // (the report step's button says how many go)
    window.dispatchEvent(new Event(WS_CHANGED));
  };
  const kept = jira.shots.length - jira.shots.filter((s) => removed.includes(s)).length;
  const save = async (body: string | null) => {
    const before = draft;
    // At once: shown as saved — back if the server says no.
    if (body !== null) setDraft({ body, edited: true });
    setEditing(false);
    const r = await setJobReportDraftAction(rowId, body);
    if (!r.ok) {
      setDraft(before);
      return toast(r.error ?? t("That didn't work."), { tone: "error" });
    }
    setDraft({ body: r.body, edited: r.edited });
    toast(body === null ? t("Zeff's draft again.") : t("Saved — posted as you wrote it."), { tone: "ok" });
  };
  return (
    <div className="space-y-1.5 border-t border-indigo-100 pt-1.5 dark:border-indigo-900">
      {jira.shots.length > 0 && (
        <div>
          <div className="mb-1 font-medium text-zinc-600 dark:text-zinc-300">
            📷 {t("Screenshots of the test run")} · {kept === jira.shots.length ? jira.shots.length : t("{n} of {all} go to Jira", { n: kept, all: jira.shots.length })}
          </div>
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
            {jira.shots.map((s) => {
              const out = removed.includes(s);
              return (
                <div key={s} className={`relative overflow-hidden rounded ring-1 ${out ? "ring-zinc-200 opacity-40 dark:ring-zinc-800" : "ring-zinc-200 hover:ring-indigo-400 dark:ring-zinc-700"}`}>
                  <button type="button" onClick={() => setBig(s)} className="block w-full cursor-zoom-in" title={s}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- a local screenshot, served as it is */}
                    <img src={src(s)} alt={s} loading="lazy" className={`aspect-video w-full bg-zinc-50 object-cover object-top dark:bg-zinc-900 ${out ? "grayscale" : ""}`} />
                    <div className={`truncate px-1 py-0.5 text-left text-[10px] text-zinc-500 ${out ? "line-through" : ""}`}>{s}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggle(s, out)}
                    className="absolute top-1 right-1 cursor-pointer rounded-full bg-white/90 px-1.5 text-[11px] leading-5 text-zinc-700 shadow ring-1 ring-zinc-300 hover:bg-red-50 hover:text-red-700 dark:bg-zinc-900/90 dark:text-zinc-200 dark:ring-zinc-700"
                    title={out ? t("Put it back into the report") : t("Leave it out: not attached, not in the comment")}
                    aria-label={out ? t("Put {name} back", { name: s }) : t("Leave {name} out", { name: s })}
                  >
                    {out ? "↺" : "✕"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {big && (
        <div role="dialog" aria-label={big} className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/70 p-4" onClick={() => setBig(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a local screenshot, served as it is */}
          <img src={src(big)} alt={big} className="max-h-full max-w-full rounded shadow-2xl" />
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">{big}</div>
        </div>
      )}
      {draft && (
        <div>
          <div className="mb-1 flex items-center gap-2">
            <span className="font-medium text-zinc-600 dark:text-zinc-300">💬 {t("The comment for {ticket}", { ticket: jira.ticket })}</span>
            {draft.edited && <span className="rounded bg-indigo-50 px-1 text-[10px] text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">{t("your text")}</span>}
            {!editing && (
              <button type="button" className="ml-auto cursor-pointer text-indigo-700 hover:underline dark:text-indigo-300" onClick={() => { setText(draft.body); setEditing(true); }}>
                ✎ {t("Edit")}
              </button>
            )}
          </div>
          {editing ? (
            <div>
              <textarea className="input w-full font-mono text-xs" rows={Math.min(18, Math.max(6, text.split("\n").length + 1))} value={text} onChange={(e) => setText(e.target.value)} aria-label={t("The comment")} />
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <button type="button" className="btn btn-primary btn-sm" disabled={!text.trim()} onClick={() => void save(text)}>
                  {t("Save")}
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>
                  {t("Cancel")}
                </button>
                {draft.edited && (
                  <button type="button" className="btn btn-sm" onClick={() => void save(null)} title={t("Written anew from the merge request, QA's report and the newest screenshots")}>
                    ↺ {t("Zeff's draft")}
                  </button>
                )}
                <span className="text-[11px] text-zinc-500">{t("A screenshot shows where its line ![](name.png) is.")}</span>
              </div>
            </div>
          ) : (
            <div className="max-h-56 overflow-auto rounded bg-zinc-50 p-1.5 dark:bg-zinc-900">
              <Markdown text={draft.body.replace(/!\[[^\]]*\]\(([^)\s]+)\)/g, "📷 $1")} className="!text-xs" />
            </div>
          )}
          {!draft.edited && <div className="mt-0.5 text-[11px] text-zinc-500">{t("Zeff writes it anew when it is posted (with the merge request then).")}</div>}
        </div>
      )}
    </div>
  );
}

/** How the job's report to its Jira ticket stands (lib/jira/outbox.ts): in Zeff's mirror and on its way, on Jira, or not reached. */
function JiraReport({ jira }: { jira: NonNullable<JobPanelData["jira"]> }) {
  const t = useT();
  const r = jira.reported;
  if (!r) return null;
  if (r.status === "sent")
    return (
      <div className="rounded-md bg-emerald-50 p-1.5 text-xs text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:ring-emerald-900" title={r.done}>
        ✓ {t("On Jira: {ticket}", { ticket: jira.ticket })} · {new Date(r.at).toLocaleString()} — <span className="opacity-80">{r.done}</span>
      </div>
    );
  return (
    <div className={`rounded-md p-1.5 text-xs ring-1 ${r.status === "failed" ? "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/30 dark:text-red-300 dark:ring-red-900" : "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/30 dark:text-sky-300 dark:ring-sky-900"}`}>
      {r.status === "failed" ? `✖ ${t("Didn't reach Jira: {error}", { error: r.error ?? "?" })}` : `⏳ ${t("In Zeff's Jira mirror — the Jira sync sends it to {ticket}", { ticket: jira.ticket })}`}
      {r.done && <span className="opacity-80"> · {r.done}</span>}
      {r.status === "waiting" && r.error && <div className="mt-0.5 text-amber-700 dark:text-amber-400">⚠ {t("Last try: {error} — tried again at the next sync", { error: r.error })}</div>}
    </div>
  );
}
