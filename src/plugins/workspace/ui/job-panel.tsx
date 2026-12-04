"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { TodoBlock } from "@/components/todos/TodoBlock";
import { checkTestLinksAction, answerJobAction, answerJobWorkerAction, setJobModelAction, setJobAutoAction, approvePlanAction, proposeJobDeliveryAction, restartStageAction, replanJobAction, runJobDeliveryAction, setCellAction } from "../actions";
import type { JobPanel as JobPanelData } from "../jobs";
import { Markdown } from "@/components/Markdown";
import { testLinks } from "../test-links";
import { latestLine } from "../worker-activity";
import { FixIt } from "./fix-it";
import { ActivityList } from "./activity-list";
import { WS_CHANGED } from "./ChatPanel";

/**
 * What a job's card shows beneath its cells: the question a worker waits on (with the box to answer it), the branch and merge request
 * as links, the ticket's todos (the agent writes and ticks them; you add more), and — in review — the delivery Zeff proposes (push,
 * merge request) folded in.
 */
/** `todosShown`: the card has its own todos chip (it has a ticket key) — this panel doesn't show them twice. */
export function JobPanel({ rowId, panel, todosShown = false }: { rowId: number; panel: JobPanelData; todosShown?: boolean }) {
  const t = useT();
  // The delivery is open from the start while the job waits for your check.
  const [open, setOpen] = useState(panel.state === "Zur Prüfung");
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

  const deliver = async (at: number) => {
    setBusy(true);
    const r = await runJobDeliveryAction(rowId, [at]);
    setBusy(false);
    if (!r.ok) {
      toast(r.error, { tone: "error" });
      return changed();
    }
    toast(r.done.join(" · ") || t("Done."), { tone: "ok" });
    changed();
  };

  const d = panel.delivery;
  // A delivery to run (open); a dismissed or finished one leaves room to propose it again for what the worker did since.
  const hasPush = !!d?.delivers && d.status === "open";
  const shown = !!d?.delivers;
  const todos = panel.todos ?? [];
  const doneCount = todos.filter((x) => x.status === "done").length;
  const link = "inline-flex max-w-full items-center gap-1 truncate rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700";
  return (
    <div className="mt-1.5 space-y-1.5" {...stop}>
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
          {panel.worker.models && (
            <div className="flex basis-full items-center gap-1.5">
              <select
                className="input min-w-0 flex-1 py-0.5 text-xs"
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
                <option value="auto">{t("Auto — no permission prompts")}</option>
                <option value="ask">{t("Asks before it acts")}</option>
              </select>
              <select
                className="input min-w-0 flex-1 py-0.5 text-xs"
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
                <option value="">{t("Model: as in the settings")}</option>
                {panel.worker.models.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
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
      {panel.team && <TeamReports rowId={rowId} team={panel.team} toReview={panel.state === "Zur Prüfung"} activity={working ? panel.activity : undefined} waiting={panel.worker?.busy === false ? waitsFor : undefined} />}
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

      {panel.state === "Zur Prüfung" && (
        <div className="flex flex-wrap items-center gap-1.5">
          {!hasPush && (
            <button type="button" className="btn btn-sm" disabled={busy} aria-busy={!!busy || undefined} onClick={() => void act(() => proposeJobDeliveryAction(rowId), t("Delivery proposed."))} title={t("Look at the worker's branch and propose push and merge request")}>
              ⚡ {t("Propose delivery")}
            </button>
          )}
        </div>
      )}

      {d && shown && (
        <div>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex max-w-full items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-xs text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
            title={d.text}
          >
            {open ? "▾" : "▸"} <span className="truncate">{d.status === "done" ? `✓ ${t("Delivered")}` : `⚡ ${t("Delivery")}`}</span>
          </button>
          {open && (
            <div className="mt-1 space-y-1 rounded-md border border-indigo-200 p-2 text-xs dark:border-indigo-900">
              <div className="text-zinc-700 dark:text-zinc-200">{d.text}</div>
              {d.status === "done" ? (
                <div className="text-emerald-700 dark:text-emerald-400">{d.note || t("Done.")}</div>
              ) : d.status === "dismissed" ? (
                <div className="text-zinc-400">{t("Dismissed.")}</div>
              ) : (
                // One button per action, in order: push, then the merge request (each runs on its own; what ran leaves the list).
                <div className="flex flex-wrap items-center gap-1.5">
                  {d.ops.map((o, i) => (
                    <button key={o.at} type="button" className={`btn btn-sm ${i === 0 ? "btn-primary" : ""}`} disabled={!!busy || (o.type === "git-push" && d.ops.slice(0, i).some((x) => x.type === "git-merge-main"))} aria-busy={!!busy || undefined} title={o.label} onClick={() => void deliver(o.at)}>
                      {o.type === "git-push" ? `⬆ ${t("Push")}` : o.type === "gitlab-open-mr" ? `⎇ ${t("Open MR")}` : o.type === "gitlab-merge" ? `⎇ ${t("Merge")}` : o.type === "git-merge-main" ? `⎇ ${t("Merge into main")}` : o.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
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
function TeamReports({ rowId, team, toReview, activity, waiting }: { rowId: number; team: NonNullable<JobPanelData["team"]>; toReview: boolean; /** What the checker at work does right now, and whether it only waits. */ activity?: JobPanelData["activity"]; waiting?: string }) {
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
              ) : null}
            </>,
            r.stale && r.text ? `> ⏳ ${t("Outdated: this is the report of the previous round.")}

${r.text}` : r.text,
            r.now ? "bg-indigo-50 ring-indigo-200 dark:bg-indigo-950/40 dark:ring-indigo-900" : r.stale ? "bg-zinc-50 opacity-60 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-800" : r.verdict === "changes" ? "bg-rose-50 ring-rose-200 dark:bg-rose-950/30 dark:ring-rose-900" : "bg-zinc-50 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-800",
            r.now ? activity : undefined,
          ),
        )}
        {team.howto && item("howto", <span>🧪 {t("How to test it yourself")}</span>, team.howto, toReview ? "bg-emerald-50 ring-emerald-200 dark:bg-emerald-950/30 dark:ring-emerald-900" : "bg-zinc-50 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-800")}
      </ul>
      {!!team.rounds && <div className="text-[11px] text-zinc-500">{t("{n} round(s) sent back", { n: team.rounds })}</div>}
    </div>
  );
}
