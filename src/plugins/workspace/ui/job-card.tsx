"use client";

import { deployWait, waitLabel } from "../deploy-wait";
import { useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import type { JobPanel as JobPanelData } from "../jobs";
import { latestLine } from "../worker-activity";
import { postJson } from "./job/post-json";
import { notifyChanged } from "./job/use-job-act";
import { WorkerBadge } from "./job/worker";
import { jiraOfferLabel } from "./stage-steps";

/**
 * A job on its board's card: short — who works on it and what it does right now, then badges: what waits for you (a question, a
 * permission, a plan or a delivery to check) and where it stands (plan, todos, each checker's verdict, the round). The doing itself —
 * answering, approving, the reports, the test links, the delivery — is in the job's detail view (a click on the card).
 */
export function JobCard({ rowId, panel, todosShown = false }: { rowId?: number; panel: JobPanelData; /** The card has its own todos chip: not counted twice. */ todosShown?: boolean }) {
  const t = useT();
  const [jiraBusy, setJiraBusy] = useState(false);
  const [jiraDone, setJiraDone] = useState<string | null>(null);
  const offer = panel.jiraMove && jiraDone !== JSON.stringify(panel.jiraMove) ? panel.jiraMove : null;
  const [fbBusy, setFbBusy] = useState(false);
  const [fbDone, setFbDone] = useState<string | null>(null);
  const feedback = panel.mrFeedback && fbDone !== panel.mrFeedback.text ? panel.mrFeedback : null;
  // "Implement the feedback" (a click on it, not on the card): the merge request's open comments to the agent.
  const takeFeedback = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!rowId || !feedback) return;
    setFbBusy(true);
    const r = await postJson<{ said: string }>("/api/workspace/job-move", { rowId, what: "mr-feedback" }, t("That didn't reach Zeff — try again."));
    setFbBusy(false);
    if (!r.ok) return toast(r.error, { tone: "error" });
    setFbDone(feedback.text);
    toast(r.said, { tone: "ok" });
    notifyChanged();
  };
  // The offer on the card itself (a click on it, not on the card): Jira follows the board.
  const takeJira = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!rowId || !offer) return;
    setJiraBusy(true);
    // (gone at the click — back when Jira said no)
    setJiraDone(JSON.stringify(offer));
    const r = await postJson<{ done: string }>("/api/workspace/jira-move", { rowId }, t("That didn't reach Zeff — try again."));
    if (r.ok) toast(r.done, { tone: "ok" });
    else {
      setJiraDone(null);
      toast(r.error, { tone: "error" });
    }
    setJiraBusy(false);
    notifyChanged();
  };
  const working = panel.worker?.status === "running" || panel.worker?.status === "queued";
  const busy = working && panel.worker?.busy !== false;
  const delivery = !!panel.delivery?.delivers && panel.delivery.status === "open";

  // What waits for you — amber; a failure — red.
  const yours: { icon: string; label: string; title?: string; tone?: "red" }[] = [];
  if (panel.state === "Fehlgeschlagen") yours.push({ icon: "✖", label: t("Failed"), tone: "red" });
  if (panel.question) yours.push({ icon: "❓", label: t("Question"), title: panel.question });
  if (panel.requests?.length) yours.push({ icon: "📝", label: t("New requests"), title: panel.requests.map((r) => r.text).join("\n") });
  if (panel.permission) yours.push({ icon: "🔐", label: t("Permission"), title: panel.permission.title });
  else if (panel.waiting?.length) yours.push({ icon: "🔐", label: t("Waits for you"), title: panel.waiting.join("\n") });
  if (panel.said && !panel.question) yours.push({ icon: "💬", label: t("Reply"), title: panel.said.slice(0, 400) });
  if (panel.state === "Plan prüfen") yours.push({ icon: "📝", label: t("Check the plan") });
  if (panel.state === "Zur Prüfung") yours.push({ icon: "👀", label: t("To review"), title: panel.team?.note });
  if (delivery) yours.push({ icon: "⚡", label: t("Delivery ready"), title: panel.delivery?.text });
  // (a stage step waiting outside — the pipeline, the deploy to test: not yours, said apart; the merge it waits for is yours)
  const waitStep = panel.after?.steps.find((s) => deployWait(s));
  const waits = waitStep ? deployWait(waitStep) : null;
  if (waits === "merge") yours.push({ icon: "⎇", label: t("Waits for your merge"), title: waitStep?.note });

  // What it does right now: its last step while it works; else what it waits for.
  // (a stage's agent step at work — Content, the check on test: its newest step, named with the step)
  const stepAt = panel.after?.steps.find((s) => s.s === "running" && !!s.activity?.length);
  const doing = busy && panel.activity?.length ? latestLine(panel.activity) : stepAt?.activity ? `${stepAt.name}: ${latestLine(stepAt.activity)}` : working && panel.worker?.status === "queued" ? t("Waiting for a free worker") : null;

  const steps = panel.planSteps ?? [];
  const todos = panel.todos ?? [];
  const reports = panel.team?.reports ?? [];
  const chip = "inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-tight";
  const waitsOutside = !!waits && waits !== "merge";

  // Where it stands — one quiet line of text, no boxes: Jira's status, the plan, each checker's verdict (only its mark coloured), the rounds.
  const facts: { key: string; node: React.ReactNode; title?: string }[] = [];
  if (!offer && panel.jiraAt)
    facts.push({
      key: "jira",
      title: t("{ticket} in Jira: {status}", { ticket: panel.jiraAt.ticket, status: panel.jiraAt.status }),
      node: (
        <a href={panel.jiraAt.url ?? undefined} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="hover:text-sky-700 hover:underline dark:hover:text-sky-300">
          Jira: {panel.jiraAt.status}
        </a>
      ),
    });
  if (steps.length > 0) facts.push({ key: "plan", title: t("The plan's steps done"), node: <>📝 {steps.filter((s) => s.done).length}/{steps.length}</> });
  if (!todosShown && todos.length > 0) facts.push({ key: "todos", title: t("The ticket's todos done"), node: <>☑ {todos.filter((x) => x.status === "done").length}/{todos.length}</> });
  for (const r of reports) {
    // (no verdict that counts now: its last one — the work changed since — shown faded, with when it was given)
    const v = r.verdict ?? r.was?.verdict;
    const earlier = !r.verdict && !!r.was;
    const mark = r.now ? "⏳" : v === "pass" ? "✓" : v === "changes" ? "✗" : r.stale ? "…" : "·";
    const markTone = r.now || earlier || r.stale ? "" : v === "pass" ? "font-semibold text-emerald-600 dark:text-emerald-400" : v === "changes" ? "font-semibold text-rose-600 dark:text-rose-400" : "";
    const verdict = v === "pass" ? t("approved") : v === "changes" ? t("changes needed") : t("no verdict");
    const when = r.was?.at ? new Date(r.was.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : null;
    const said = r.now ? t("checking now") : earlier ? (when ? t("{verdict} on {when} — changed since, not checked again", { verdict, when }) : t("{verdict} earlier — changed since, not checked again", { verdict })) : r.stale ? t("to be checked again") : verdict;
    facts.push({
      key: `r:${r.name}`,
      title: `${r.name}: ${said}`,
      node: (
        <span className={earlier ? "opacity-60" : ""}>
          {r.name} <span className={markTone}>{mark}</span>
        </span>
      ),
    });
  }
  if (panel.team?.rounds) facts.push({ key: "rounds", title: t("Rounds sent back to the implementer"), node: <>↻ {panel.team.rounds}</> });

  return (
    <div className="mt-1.5 space-y-1.5">
      {(panel.worker || doing) && (
        <div className="flex min-w-0 items-center gap-1.5">
          {panel.worker && <WorkerBadge worker={panel.worker} />}
          {doing && (
            <span className="min-w-0 truncate text-[11px] text-zinc-500 dark:text-zinc-400" title={doing}>
              {doing}
            </span>
          )}
        </div>
      )}
      {/* What wants something: yours (amber, a failure red), the Jira move offered, what it waits for outside (sky, dashed) */}
      {(yours.length > 0 || waitsOutside || (!!offer && !!rowId) || (!!feedback && !!rowId)) && (
        <div className="flex flex-wrap items-center gap-1 pr-4">
          {yours.map((b) => (
            <span
              key={b.label}
              className={`${chip} ${b.tone === "red" ? "bg-red-50 text-red-800 ring-1 ring-red-200 dark:bg-red-950 dark:text-red-300 dark:ring-red-900" : "bg-amber-50 text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-900"}`}
              title={b.title}
            >
              <span aria-hidden>{b.icon}</span> {b.label}
            </span>
          ))}
          {waitsOutside && (
            <span className={`${chip} bg-sky-50 text-sky-800 ring-1 ring-sky-200 ring-dashed dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-800`} title={waitStep?.note}>
              <span aria-hidden>⏳</span> {waitLabel(waits!, t)}
            </span>
          )}
          {feedback && rowId && (
            <button
              type="button"
              disabled={fbBusy}
              aria-busy={fbBusy || undefined}
              onClick={(e) => void takeFeedback(e)}
              title={`${t("New comments on its merge request — the agent goes back to work with them")}\n\n${feedback.text}`}
              className={`${chip} cursor-pointer bg-violet-100 text-violet-900 ring-1 ring-violet-300 hover:bg-violet-200 disabled:cursor-wait disabled:opacity-60 dark:bg-violet-950 dark:text-violet-200 dark:ring-violet-800`}
              data-mr-feedback
            >
              {!fbBusy && <span aria-hidden>💬</span>} {t("Implement the feedback ({n})", { n: feedback.n })}
            </button>
          )}
          {offer && rowId && (
            <button
              type="button"
              disabled={jiraBusy}
              aria-busy={jiraBusy || undefined}
              onClick={(e) => void takeJira(e)}
              title={offer.create ? (offer.ticket ? t("Jira doesn't know {ticket} — the board says “{to}”.", { ticket: offer.ticket, to: offer.to ?? "" }) : t("This job has no Jira ticket yet — the board says “{to}”.", { to: offer.to ?? "" })) : offer.from ? t("In Jira now: {status}", { status: offer.from }) : undefined}
              className={`${chip} cursor-pointer bg-sky-100 text-sky-900 ring-1 ring-sky-300 hover:bg-sky-200 disabled:cursor-wait disabled:opacity-60 dark:bg-sky-950 dark:text-sky-200 dark:ring-sky-800`}
            >
              {/* (the ring while it works is the button's own — aria-busy, globals.css) */}
              {!jiraBusy && <span aria-hidden>{offer.create ? "＋" : "⇢"}</span>} {offer.ticket && !offer.create ? `${offer.ticket}: ` : ""}
              {jiraOfferLabel(offer, t)}
            </button>
          )}
        </div>
      )}
      {facts.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pr-4 text-[11px] leading-tight text-zinc-500 dark:text-zinc-400">
          {facts.map((f, i) => (
            <span key={f.key} className="inline-flex items-center gap-1.5" title={f.title}>
              {i > 0 && (
                <span aria-hidden className="text-zinc-300 dark:text-zinc-600">
                  ·
                </span>
              )}
              {f.node}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
