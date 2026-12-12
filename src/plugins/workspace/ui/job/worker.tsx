"use client";

import { useT } from "@/components/I18nProvider";
import { setJobAutoAction, setJobModelAction } from "../../actions";
import type { JobPanel as JobPanelData } from "../../jobs";
import { notifyChanged, type JobAct } from "./use-job-act";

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

/** What a worker that isn't at work waits for, said where it says that it waits. */
export function useWaitsFor(panel: JobPanelData): string {
  const t = useT();
  if (panel.permission) return t("Waiting for your permission: {what}", { what: panel.permission.title.slice(0, 80) });
  if (panel.replyDrafts) return t("Waiting for you to send its replies");
  if (panel.question) return t("Waiting for your answer to its question");
  if (panel.waiting?.length) return t("Waiting for you: {what}", { what: panel.waiting[0].slice(0, 80) });
  if (panel.said) return t("Waiting for your reply");
  if (panel.worker?.status === "queued") return t("Waiting for a free worker");
  return t("Turn finished — Zeff takes the next step by itself");
}

/** One line: the agent, its mode (Copilot only), its model — both switchable while it works. */
export function WorkerBar({ rowId, worker, job }: { rowId: number; worker: NonNullable<JobPanelData["worker"]>; job: JobAct }) {
  const t = useT();
  const { busy, act } = job;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <WorkerBadge worker={worker} />
      {worker.models && (
        <>
          {worker.provider === "copilot" && (
            <select
              className="input w-auto min-w-0 flex-1 py-0.5 text-xs"
              value={worker.auto ? "auto" : "ask"}
              disabled={busy}
              aria-label={t("The agent's mode")}
              title={t("Whether this job's workers ask before they act: the one at work is switched at once, every later one starts that way")}
              onChange={(e) => {
                const auto = e.target.value === "auto";
                void act(
                  async () => {
                    const r = await setJobAutoAction(rowId, worker.run, auto);
                    if (r.ok) setTimeout(notifyChanged, 1500);
                    return r;
                  },
                  (r) => (r.now ? t("Mode switched.") : t("Saved — the next worker of this job starts that way.")),
                );
              }}
            >
              <option value="auto">{t("Auto")}</option>
              <option value="ask">{t("Asks first")}</option>
            </select>
          )}
          <select
            className="input w-auto min-w-0 flex-1 py-0.5 text-xs"
            value={worker.chosen ?? ""}
            disabled={busy}
            aria-label={t("The agent's model")}
            title={t("The model of this job's workers: the one at work is switched for its next step, every later one starts with it")}
            onChange={(e) => {
              const model = e.target.value;
              void act(
                async () => {
                  const r = await setJobModelAction(rowId, worker.run, model);
                  if (r.ok) setTimeout(notifyChanged, 500);
                  return r;
                },
                (r) => (r.now ? t("Model switched — for this worker's next step and all later ones.") : t("Model saved — the next worker of this job starts with it.")),
              );
            }}
          >
            <option value="">{t("Model: default")}</option>
            {worker.models.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}
