"use client";

import { useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import type { JobPanel as JobPanelData } from "../../jobs";
import { PipelineProgress } from "../pipeline-progress";
import { DeliverySteps, Linked, WhereItStands } from "./delivery";
import { draftWaits, JiraShots } from "./jira";
import { Notice } from "./notice";
import { postJson } from "./post-json";
import { notifyChanged, type JobAct } from "./use-job-act";

/** A step as the server lists it again after its look (its place on the todo moves up once one before it is done: not by that). */
const stepKey = (o: { type: string; label: string }) => `${o.type}\u0000${o.label}`;
/** How long a step just done stays gone before the server's word counts again (its look at the branch and the remote takes a while). */
const OPTIMISTIC_MS = 60_000;

/** Whether the delivery shows at all: one to run, or one that still has its Jira report to give. (A merge request's review has its own box — ReviewBox.) */
export const deliveryShown = (panel: JobPanelData): boolean => !panel.review && !!panel.delivery && (panel.delivery.delivers || panel.delivery.ops.length > 0);

/**
 * The delivery Zeff proposes under a job in review: where the branch and the merge request stand, the steps as buttons (push, open the
 * merge request, merge, report to Jira), the pipeline live, the screenshots. Open while it waits for your check or has steps to run —
 * unless you folded it.
 */
export function DeliveryBox({ rowId, panel, job }: { rowId: number; panel: JobPanelData; job: JobAct }) {
  const t = useT();
  const d = panel.delivery;
  const [folded, setFolded] = useState<boolean | null>(null);
  const [running, setRunning] = useState<number | null>(null);
  const [delivered, setDelivered] = useState<string[]>([]);
  // (a step just done goes at once, and a push shows the branch pushed — the server's own look follows a while later)
  const [justDone, setJustDone] = useState<string[]>([]);
  useEffect(() => {
    if (!justDone.length) return;
    const back = setTimeout(() => setJustDone([]), OPTIMISTIC_MS);
    return () => clearTimeout(back);
  }, [justDone]);
  if (!d || !deliveryShown(panel)) return null;
  const steps = justDone.length ? { ...d, ops: d.ops.filter((o) => !justDone.includes(stepKey(o))) } : d;
  const pushedNow = justDone.some((k) => k.startsWith("git-push\u0000"));
  const standing = pushedNow && panel.git ? { ...panel, git: { ...panel.git, onRemote: true, ahead: 0 } } : panel;
  const open = folded ?? (panel.state === "Zur Prüfung" || !!panel.after || d.status === "open");
  // (sent back after its merge: what was delivered before — not an open delivery of this round — is stale)
  const stale = !!panel.stale && d.status !== "open";

  const deliver = async (ats: number[]) => {
    const at = ats[0];
    const clicked = d.ops.find((o) => o.at === at);
    setRunning(at);
    const r = await postJson<{ done: string[] }>("/api/workspace/job-deliver", { rowId, only: ats, ...(clicked ? { expect: { todoId: d.todoId, type: clicked.type } } : {}) });
    setRunning(null);
    if (!r.ok) {
      toast(r.error, { tone: "error" });
      return notifyChanged();
    }
    setDelivered((v) => [...v, ...r.done]);
    setJustDone((v) => [...v, ...d.ops.filter((o) => ats.includes(o.at)).map(stepKey)]);
    // (a push or a merge request just made: its pipeline is asked for at once, every few seconds, until it shows)
    if (clicked?.type === "git-push" || clicked?.type === "gitlab-open-mr") window.dispatchEvent(new Event("ws-pipeline-wait"));
    toast(r.done.join(" · ") || t("Done."), { tone: "ok" });
    notifyChanged();
  };

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setFolded(!open)}
        className={`inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-xs ${stale ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" : "bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"}`}
        title={d.text}
      >
        <span aria-hidden>{open ? "▾" : "▸"}</span>
        <span className="truncate">{stale ? `⚠ ${t("Stale — needs a follow-up merge request")}` : d.status === "done" ? `✓ ${t("Delivered")}` : `⚡ ${t("Delivery")}`}</span>
      </button>
      {open && (
        <div className="mt-1 space-y-1.5 rounded-md border border-indigo-200 p-2 text-xs dark:border-indigo-900">
          {stale && (
            <Notice tone="amber" size="sm" className="text-amber-900 dark:text-amber-200">
              {panel.stale?.oldMr
                ? t("This delivery ({mr}) is from before the rework — it is merged already. The new round needs a follow-up merge request: once it has committed, Zeff proposes it here.", { mr: panel.stale.oldMr })
                : t("This delivery is from before the rework. The new round needs a follow-up merge request: once it has committed, Zeff proposes it here.")}
            </Notice>
          )}
          <div className={stale ? "text-zinc-400 line-through" : "text-zinc-700 dark:text-zinc-200"}>{d.text}</div>
          <WhereItStands rowId={rowId} panel={standing} />
          {d.status === "done" ? (
            <div className="text-emerald-700 dark:text-emerald-400">{d.note || t("Done.")}</div>
          ) : d.status === "dismissed" ? (
            <div className="text-zinc-400">{t("Dismissed.")}</div>
          ) : (
            <DeliverySteps rowId={rowId} d={steps} jira={panel.jira} busy={job.busy || running !== null} running={running} held={!!panel.uncommitted?.length} onRun={(ats) => void deliver(ats)} />
          )}
          {panel.mrPipeline && <PipelineProgress host={panel.mrPipeline.host} project={panel.mrPipeline.project} iid={panel.mrPipeline.iid} merged={panel.mrPipeline.merged} head={panel.head?.sha} />}
          {panel.jira && d.status === "open" && !draftWaits(panel) && <JiraShots rowId={rowId} jira={panel.jira} />}
          {(delivered.length > 0 || panel.jira?.url) && (
            <div className="space-y-0.5 border-t border-indigo-100 pt-1.5 dark:border-indigo-900">
              {panel.jira?.url && (
                <a className="inline-flex max-w-full items-center gap-1 truncate rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700" href={panel.jira.url} target="_blank" rel="noreferrer">
                  🎫 {panel.jira.ticket} ↗
                </a>
              )}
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
  );
}
