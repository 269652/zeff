"use client";

import { useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import type { JobPanel as JobPanelData } from "../../jobs";
import { latestLine } from "../../worker-activity";
import { ActivityList } from "../activity-list";
import { Notice, Fold, HEAD } from "./notice";
import type { JobAct } from "./use-job-act";
import { postJson, warmUp } from "./post-json";
import { toast } from "@/components/Toaster";
import { notifyChanged } from "./use-job-act";

type Steps = NonNullable<JobPanelData["planSteps"]>;

/** The plan's steps, ticked as the agent goes. `clamp`: how many lines of a step show; none: all of it. */
function PlanSteps({ steps, clamp, numbered }: { steps: Steps; clamp?: 1 | 2; numbered?: boolean }) {
  const t = useT();
  const reportedTitle = t("Reported done by the agent — not ticked off yet");
  const dismissedTitle = t("Dismissed — not done");
  return (
    <ol className="space-y-1">
      {steps.map((st, i) => (
        <li key={st.todoId ?? i} className="flex min-w-0 items-start gap-1.5 text-xs" title={st.reported ? `${st.text}\n\n${reportedTitle}` : st.dismissed ? `${st.text}\n\n${dismissedTitle}` : st.text}>
          {/* (reported done by the agent but not ticked off: a grey tick) */}
          <span aria-hidden className={`mt-px shrink-0 ${st.done ? "text-emerald-600 dark:text-emerald-400" : st.reported ? "text-amber-500" : "text-zinc-400"}`}>
            {st.dismissed ? "☒" : st.done || st.reported ? "☑" : "☐"}
          </span>
          <span className={`min-w-0 [overflow-wrap:anywhere] ${clamp === 1 ? "line-clamp-1" : clamp === 2 ? "line-clamp-2" : ""} ${st.done || st.dismissed ? "text-zinc-500 line-through" : ""}`}>
            {numbered && <span className="mr-1 font-medium text-zinc-500">{i + 1}.</span>}
            {st.text}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The approved plan while the agent works through it: its steps and how far it is. */
export function PlanProgress({ panel, rowId }: { panel: JobPanelData; rowId?: number }) {
  const t = useT();
  const [sending, setSending] = useState(false);
  if (panel.plan !== undefined || !panel.planSteps?.length) return null;
  const open = panel.planSteps.filter((x) => !x.done && !x.dismissed).length;
  const dismissed = panel.planSteps.filter((x) => x.dismissed).length;
  // (steps not ticked off and the agent not at it: back to work with them — its checkers then check what changed; none open, but
  // dismissed ones: taken up again, on your click)
  const canSend = !!rowId && (open > 0 || dismissed > 0) && !!panel.state && !["In Arbeit", "Planung", "Plan prüfen"].includes(panel.state);
  const send = async () => {
    setSending(true);
    const r = await postJson<{ steps: number }>(PLAN_ROUTE, { rowId, what: "open-steps", ...(open ? {} : { dismissed: true }) });
    setSending(false);
    if (!r.ok) return toast(r.error, { tone: "error" });
    toast(t("Back to work with the {n} open steps of the plan.", { n: r.steps }), { tone: "ok" });
    notifyChanged();
  };
  return (
    <Notice tone="sky" className="overflow-hidden">
      <div className={`font-medium ${HEAD.sky}`}>
        📝 {t("The plan")} · {panel.planSteps.filter((x) => x.done).length}/{panel.planSteps.length}
        {dismissed > 0 && <span className="ml-1.5 text-xs font-normal text-zinc-500">{t("{n} dismissed", { n: dismissed })}</span>}
        {panel.planSteps.some((x) => x.reported) && <span className="ml-1.5 text-xs font-normal text-amber-700 dark:text-amber-400">{t("{n} reported done, not ticked off", { n: panel.planSteps.filter((x) => x.reported).length })}</span>}
      </div>
      <div className="mt-1">
        <PlanSteps steps={panel.planSteps} clamp={1} />
      </div>
      {canSend && (
        <button type="button" className="btn btn-sm mt-1.5" disabled={sending} aria-busy={sending || undefined} title={t("The agent goes on in its session and finishes the steps not ticked off; the checkers then check what changed")} onClick={() => void send()} data-open-steps>
          {sending ? t("Sending back …") : open ? `↺ ${t("Back to work: finish the {n} open steps", { n: open })}` : `↺ ${t("Back to work: take up the {n} dismissed steps", { n: dismissed })}`}
        </button>
      )}
    </Notice>
  );
}

/** What an agent at work does right now — folded to its last line, open to all of its steps. */
export function WorkingBox({ panel, waitsFor, working }: { panel: JobPanelData; waitsFor: string; working: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // (a checker at work: what it does is in its own row below, not in a second box)
  if (panel.plan !== undefined || !working || !panel.activity || panel.team?.reports.some((r) => r.now)) return null;
  return (
    <Notice tone="indigo" className="overflow-hidden">
      <Fold open={open} onToggle={() => setOpen((v) => !v)} className={`w-full text-xs font-semibold ${HEAD.indigo}`}>
        <span className="shrink-0">{panel.worker?.busy === false ? `⏸ ${waitsFor}` : `⚙ ${panel.state && panel.state !== "In Arbeit" ? `${panel.state} …` : t("Working …")}`}</span>
        {panel.activity.length > 0 && <span className="ml-1 min-w-0 truncate font-normal text-indigo-700/80 dark:text-indigo-400/80">{latestLine(panel.activity)}</span>}
      </Fold>
      {open && (
        <div className="mt-1.5 rounded bg-white/70 p-1.5 dark:bg-zinc-900/60">
          <ActivityList steps={panel.activity} />
        </div>
      )}
    </Notice>
  );
}

/** Where the plan box's clicks go (a route: they don't wait behind the board's reading). */
const PLAN_ROUTE = "/api/workspace/job-plan";

const PLAN_HINTS = (t: (s: string) => string) => [t("First do what can be done now — put the open questions last"), t("Smaller steps — each one testable on its own"), t("Leave out what isn't asked for in the ticket")];

/** The plan, while it is made ("Planung") and while it waits for your check ("Plan prüfen"): read it, edit it, plan it again with a note, approve it. */
export function PlanBox({ rowId, panel, job }: { rowId: number; panel: JobPanelData; job: JobAct }) {
  const t = useT();
  const { busy, act } = job;
  const [plan, setPlan] = useState(panel.plan ?? "");
  const [editing, setEditing] = useState(false);
  const [full, setFull] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  // (approved at your click — the box says so and the card is in Ready at once; back as it was when Zeff says no. A new state of the job
  // is the board's: the click's own is dropped)
  const [approved, setApproved] = useState(false);
  const [seenState, setSeenState] = useState(panel.state);
  if (seenState !== panel.state) {
    setSeenState(panel.state);
    setApproved(false);
  }
  // (the route compiled while you read the plan — not at the click)
  useEffect(() => {
    if (panel.state === "Plan prüfen") warmUp(PLAN_ROUTE);
  }, [panel.state]);
  if (panel.plan === undefined) return null;
  const planning = panel.state === "Planung";
  const checking = panel.state === "Plan prüfen";
  const changed = plan !== (panel.plan ?? "");
  const hasSteps = !!panel.planSteps?.length;
  const unreached = t("That didn't reach Zeff — try again.");
  const toColumn = (name: string) => window.dispatchEvent(new CustomEvent("ws-preview-status", { detail: { rowId, propId: "job_status", name } }));
  const approve = () => {
    setApproved(true);
    toColumn("Ready");
    void act(async () => {
      const r = await postJson(PLAN_ROUTE, { rowId, what: "approve", ...(changed ? { plan } : {}) }, unreached);
      if (!r.ok) {
        setApproved(false);
        toColumn("Plan prüfen");
      }
      return r.ok ? { ok: true as const } : r;
    }, t("Approved — to Ready."));
  };
  return (
    <Notice tone="sky" className="overflow-hidden">
      {planning ? (
        <Fold open={activityOpen} onToggle={() => setActivityOpen((v) => !v)} className={`w-full text-xs font-semibold ${HEAD.sky}`}>
          {t("📝 Planning …")}
          {!!panel.activity?.length && <span className="ml-auto min-w-0 truncate font-normal text-sky-700/80 dark:text-sky-400/80">{latestLine(panel.activity)}</span>}
        </Fold>
      ) : (
        <div className={`text-xs font-semibold ${HEAD.sky}`}>{t("📝 Plan to check")}</div>
      )}
      {planning && activityOpen && (
        <div className="mt-1.5 rounded bg-white/70 p-1.5 dark:bg-zinc-900/60">
          <ActivityList steps={panel.activity ?? []} />
        </div>
      )}
      {hasSteps && !editing && (
        <div className="mt-1.5">
          <PlanSteps steps={panel.planSteps!} clamp={full ? undefined : 2} numbered />
          <button type="button" className="mt-1 text-xs text-sky-700 hover:underline dark:text-sky-400" onClick={() => setFull((v) => !v)}>
            {full ? t("Shorter") : t("Each step in full")}
          </button>
        </div>
      )}
      {/* (the agent is through with planning, but the board hasn't taken it in yet — its next turn: taken in at your click) */}
      {planning && panel.worker?.busy === false && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-sky-800 dark:text-sky-300">{t("The agent has finished planning.")}</span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() =>
              void act(async () => {
                const r = await postJson(PLAN_ROUTE, { rowId, what: "take" }, unreached);
                if (r.ok) toColumn("Plan prüfen");
                return r.ok ? { ok: true as const } : r;
              }, t("To the plan check."))
            }
          >
            {t("Check the plan")}
          </button>
        </div>
      )}
      {checking && approved ? (
        <div role="status" className="mt-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
          ✓ {t("Approved — to Ready.")}
        </div>
      ) : checking ? (
        <>
          {(editing || !hasSteps) && <textarea className="input mt-1.5 w-full font-mono text-xs" rows={Math.min(16, Math.max(4, plan.split("\n").length + 1))} value={plan} readOnly={busy} aria-label={t("The plan")} onChange={(e) => setPlan(e.target.value)} />}
          <div className="mt-1 flex flex-wrap gap-1.5">
            {hasSteps && (
              <button type="button" className="btn btn-sm" onClick={() => setEditing((v) => !v)}>
                {editing ? t("Show the steps") : t("Edit the plan")}
              </button>
            )}
            {changed && (
              <button type="button" className="btn btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void act(async () => { const r = await postJson(PLAN_ROUTE, { rowId, what: "save", plan }, unreached); return r.ok ? { ok: true as const } : r; }, t("Plan saved."))}>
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
              onClick={approve}
            >
              {t("Approve the plan")}
            </button>
          </div>
          {noteOpen && (
            <div className="mt-1.5 space-y-1.5 rounded-md bg-white/70 p-1.5 dark:bg-zinc-900/60">
              {PLAN_HINTS(t).map((q) => (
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
                    const r = await postJson(PLAN_ROUTE, { rowId, what: "again", note }, unreached);
                    if (r.ok) {
                      setNote("");
                      setNoteOpen(false);
                    }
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
        panel.plan && !hasSteps && <pre className="mt-1 max-h-48 overflow-auto font-mono text-xs whitespace-pre-wrap">{panel.plan}</pre>
      )}
    </Notice>
  );
}
