"use client";

import { useState } from "react";
import { useT } from "@/components/I18nProvider";
import { TodoBlock } from "@/components/todos/TodoBlock";
import { proposeJobDeliveryAction, restartStageAction } from "../actions";
import type { JobPanel as JobPanelData } from "../jobs";
import { FixIt } from "./fix-it";
import { StageSteps } from "./stage-steps";
import { NewRequests, PermissionBox, QuestionBox, SaidBox, WaitingLink } from "./job/agent-asks";
import { DeliveryBox, deliveryShown } from "./job/delivery-box";
import { Uncommitted, WhereItStands } from "./job/delivery";
import { JiraDraft, JiraReport } from "./job/jira";
import { PlanBox, PlanProgress, WorkingBox } from "./job/plan";
import { ReplyDrafts } from "./job/reply-drafts";
import { ReviewBox } from "./job/review";
import { TeamReports } from "./job/team";
import { notifyChanged, useJobAct } from "./job/use-job-act";
import { useWaitsFor, WorkerBar } from "./job/worker";
import { useWorkingPulse } from "./job/use-working-pulse";

export { WorkerBadge } from "./job/worker";
export { JiraDraft, draftWaits } from "./job/jira";

/** Swallows clicks and keys: a card is draggable and opens on a click — what is inside it is not. */
const stop = { onClick: (e: React.MouseEvent) => e.stopPropagation(), onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation() };

/** The ticket's todos as one chip that unfolds them (the agent writes and ticks them, you add more). */
function TodosChip({ panel }: { panel: JobPanelData }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const todos = panel.todos ?? [];
  const done = todos.filter((x) => x.status === "done").length;
  if (!panel.ticket) return null;
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200" title={t("The todos on {ticket} — the agent writes and ticks them, you add more", { ticket: panel.ticket })}>
        <span aria-hidden>{open ? "▾" : "▸"}</span> {todos.length ? `☑ ${done}/${todos.length}` : t("+ Todo")}
      </button>
      {open && (
        <div className="mt-1.5">
          <TodoBlock k={panel.ticket} todos={todos} onChanged={notifyChanged} compact />
        </div>
      )}
    </div>
  );
}

/**
 * What a job's card shows beneath its cells, top to bottom: the stage's steps, what the agent asks of you (a request, a question, its words,
 * a permission, drafted replies), who works on it and what it does, the plan, the checkers' reports, where the branch and the merge request
 * stand, and — in review — the delivery Zeff proposes (push, merge request, report to Jira).
 * `todosShown`: the card has its own todos chip (it has a ticket key) — this panel doesn't show them twice.
 * `noStage`: the stage's steps are shown elsewhere (the workbench, above it).
 */
export function JobPanel({ rowId, panel, todosShown = false, noStage = false }: { rowId: number; panel: JobPanelData; todosShown?: boolean; noStage?: boolean }) {
  const t = useT();
  const job = useJobAct();
  const waitsFor = useWaitsFor(panel);
  // (while its agent works — plans or implements — the board reads itself again every few seconds: its progress, its questions, its next column)
  const working = panel.worker?.status === "running" || panel.worker?.status === "queued";
  useWorkingPulse(working);
  // (a merge request's review has nothing to deliver: its comment is its result)
  const proposable = !panel.review && (panel.state === "Zur Prüfung" || panel.state === "Fertig") && !(panel.delivery?.delivers && panel.delivery.status === "open");

  return (
    <div className="mt-1.5 space-y-1.5" {...stop}>
      {!noStage && (panel.after || panel.jiraMove) && <StageSteps rowId={rowId} after={panel.after} jiraMove={panel.jiraMove} draft={<JiraDraft rowId={rowId} panel={panel} />} />}

      {panel.review && <ReviewBox rowId={rowId} panel={panel} />}
      {!!panel.requests?.length && <NewRequests rs={panel.requests} />}
      <QuestionBox rowId={rowId} panel={panel} job={job} />
      {panel.worker && <WorkerBar rowId={rowId} worker={panel.worker} job={job} />}
      <PlanProgress panel={panel} rowId={rowId} />
      <WorkingBox panel={panel} waitsFor={waitsFor} working={working} />
      <PermissionBox rowId={rowId} panel={panel} job={job} />
      <ReplyDrafts rowId={rowId} drafts={panel.replyDrafts} busy={job.busy} act={job.act} />
      <SaidBox rowId={rowId} panel={panel} job={job} />
      <WaitingLink panel={panel} />
      <PlanBox rowId={rowId} panel={panel} job={job} />

      {panel.state === "Fehlgeschlagen" && <FixIt rowId={rowId} kind="job-failed" />}
      {panel.team && <TeamReports rowId={rowId} team={panel.team} activity={working ? panel.activity : undefined} waiting={panel.worker?.busy === false ? waitsFor : undefined} />}
      {panel.recheck && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="btn btn-sm"
            disabled={job.busy}
            aria-busy={job.busy || undefined}
            title={t("Stops the check if it is still running and starts it again — e.g. once the VPN or the build environment is up")}
            onClick={() => void job.act(async () => { const r = await restartStageAction(rowId); return r.ok ? { ok: true as const } : r; }, t("{name} checks again.", { name: panel.recheck! }))}
          >
            ↻ {t("Check again")} · {panel.recheck}
          </button>
        </div>
      )}

      {!deliveryShown(panel) && <WhereItStands rowId={rowId} panel={panel} />}
      {!todosShown && <TodosChip panel={panel} />}
      {proposable && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="btn btn-sm" disabled={job.busy} aria-busy={job.busy || undefined} onClick={() => void job.act(() => proposeJobDeliveryAction(rowId), t("Delivery proposed."))} title={t("Look at the worker's branch and propose push and merge request")}>
            ⚡ {t("Propose delivery")}
          </button>
        </div>
      )}
      {!!panel.uncommitted?.length && <Uncommitted rowId={rowId} files={panel.uncommitted} />}
      <DeliveryBox rowId={rowId} panel={panel} job={job} />
      {panel.jira && <JiraReport jira={panel.jira} head={panel.head} />}
    </div>
  );
}
