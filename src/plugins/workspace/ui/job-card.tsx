"use client";

import { useT } from "@/components/I18nProvider";
import type { JobPanel as JobPanelData } from "../jobs";
import { latestLine } from "../worker-activity";
import { WorkerBadge } from "./job-panel";

/**
 * A job on its board's card: short — who works on it and what it does right now, then badges: what waits for you (a question, a
 * permission, a plan or a delivery to check) and where it stands (plan, todos, each checker's verdict, the round). The doing itself —
 * answering, approving, the reports, the test links, the delivery — is in the job's detail view (a click on the card).
 */
export function JobCard({ panel, todosShown = false }: { panel: JobPanelData; /** The card has its own todos chip: not counted twice. */ todosShown?: boolean }) {
  const t = useT();
  const working = panel.worker?.status === "running" || panel.worker?.status === "queued";
  const busy = working && panel.worker?.busy !== false;
  const delivery = !!panel.delivery?.delivers && panel.delivery.status === "open";

  // What waits for you — amber; a failure — red.
  const yours: { icon: string; label: string; title?: string; tone?: "red" }[] = [];
  if (panel.state === "Fehlgeschlagen") yours.push({ icon: "✖", label: t("Failed"), tone: "red" });
  if (panel.question) yours.push({ icon: "❓", label: t("Question"), title: panel.question });
  if (panel.requests?.length) yours.push({ icon: "📝", label: t("New requests"), title: panel.requests.map((r) => r.text).join(String.fromCharCode(10)) });
  if (panel.permission) yours.push({ icon: "🔐", label: t("Permission"), title: panel.permission.title });
  else if (panel.waiting?.length) yours.push({ icon: "🔐", label: t("Waits for you"), title: panel.waiting.join("\n") });
  if (panel.said && !panel.question) yours.push({ icon: "💬", label: t("Reply"), title: panel.said.slice(0, 400) });
  if (panel.state === "Plan prüfen") yours.push({ icon: "📝", label: t("Check the plan") });
  if (panel.state === "Zur Prüfung") yours.push({ icon: "👀", label: t("To review"), title: panel.team?.note });
  if (delivery) yours.push({ icon: "⚡", label: t("Delivery ready"), title: panel.delivery?.text });

  // What it does right now: its last step while it works; else what it waits for.
  const doing = busy && panel.activity?.length ? latestLine(panel.activity) : working && panel.worker?.status === "queued" ? t("Waiting for a free worker") : null;

  const steps = panel.planSteps ?? [];
  const todos = panel.todos ?? [];
  const reports = panel.team?.reports ?? [];
  const chip = "inline-flex max-w-full items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] leading-tight";
  const quiet = `${chip} bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300`;

  return (
    <div className="mt-1.5 space-y-1">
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
      {(yours.length > 0 || steps.length > 0 || (!todosShown && todos.length > 0) || reports.length > 0 || !!panel.team?.rounds) && (
        <div className="flex flex-wrap items-center gap-1">
          {yours.map((b) => (
            <span
              key={b.label}
              className={`${chip} font-medium ${b.tone === "red" ? "bg-red-100 text-red-800 ring-1 ring-red-300 dark:bg-red-950 dark:text-red-300 dark:ring-red-800" : "bg-amber-100 text-amber-900 ring-1 ring-amber-300 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-800"}`}
              title={b.title}
            >
              <span aria-hidden>{b.icon}</span> {b.label}
            </span>
          ))}
          {steps.length > 0 && (
            <span className={quiet} title={t("The plan's steps done")}>
              📝 {steps.filter((s) => s.done).length}/{steps.length}
            </span>
          )}
          {!todosShown && todos.length > 0 && (
            <span className={quiet} title={t("The ticket's todos done")}>
              ☑ {todos.filter((x) => x.status === "done").length}/{todos.length}
            </span>
          )}
          {reports.map((r) => {
            const mark = r.now ? "⏳" : r.stale ? "…" : r.verdict === "pass" ? "✓" : r.verdict === "changes" ? "✗" : "·";
            const tone = r.now || r.stale ? quiet : r.verdict === "pass" ? `${chip} bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300` : r.verdict === "changes" ? `${chip} bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300` : quiet;
            const said = r.now ? t("checking now") : r.stale ? t("to be checked again") : r.verdict === "pass" ? t("approved") : r.verdict === "changes" ? t("changes needed") : t("no verdict");
            return (
              <span key={r.name} className={tone} title={`${r.name}: ${said}`}>
                {r.name} {mark}
              </span>
            );
          })}
          {!!panel.team?.rounds && (
            <span className={quiet} title={t("Rounds sent back to the implementer")}>
              ↻ {panel.team.rounds}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
