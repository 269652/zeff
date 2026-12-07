"use client";

import { useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { moveJiraAsBoardAction, stageStepAction } from "../actions";
import type { JobPanel as JobPanelData } from "../jobs";
import { WS_CHANGED } from "./ChatPanel";

/** The offer's button: take the ticket over, move it, or both. */
export function jiraOfferLabel(m: NonNullable<JobPanelData["jiraMove"]>, t: (s: string, v?: Record<string, string | number>) => string): string {
  if (m.assign && m.to) return t("Assign to me and move to “{to}”", { to: m.to });
  if (m.assign) return t("Assign to me in Jira");
  return t("Move in Jira to “{to}”", { to: m.to ?? "" });
}

/**
 * A job in a stage after review (after-stages.ts): its steps in order — done, at work, waiting for you, failed — each with what it found and
 * what you can do (tick it off, start it anew, skip it). And the offer to move the Jira ticket where the board says it belongs now.
 */
export function StageSteps({ rowId, after, jiraMove }: { rowId: number; after?: JobPanelData["after"]; jiraMove?: JobPanelData["jiraMove"] }) {
  const t = useT();
  // (your click shows at once — the board catches up after)
  const [mine, setMine] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const shown = JSON.stringify(after?.steps.map((s) => [s.key, s.s]));
  useEffect(() => setMine({}), [shown]);
  useEffect(() => setMoved(false), [jiraMove?.to, jiraMove?.from]);
  const working = after?.steps.some((s) => s.s === "running" || s.s === "waiting");
  // (while a step works or waits for its check, the card reads itself again now and then)
  useEffect(() => {
    if (!working) return;
    const id = setInterval(() => document.visibilityState === "visible" && window.dispatchEvent(new Event(WS_CHANGED)), 8000);
    return () => clearInterval(id);
  }, [working]);
  const step = async (key: string, what: "tick" | "untick" | "retry" | "skip", optimistic: string) => {
    setBusy(`${key}:${what}`);
    setMine((m) => ({ ...m, [key]: optimistic }));
    try {
      const r = await stageStepAction(rowId, key, what);
      if (!r.ok) {
        setMine((m) => ({ ...m, [key]: "" }));
        toast(r.error, { tone: "error" });
      }
    } catch (e) {
      setMine((m) => ({ ...m, [key]: "" }));
      toast(e instanceof Error ? e.message : t("That didn't reach Zeff — try again."), { tone: "error" });
    } finally {
      setBusy(null);
      window.dispatchEvent(new Event(WS_CHANGED));
    }
  };
  const moveJira = async () => {
    setBusy("jira");
    setMoved(true);
    try {
      const r = await moveJiraAsBoardAction(rowId);
      if (!r.ok) {
        setMoved(false);
        toast(r.error, { tone: "error" });
      } else toast(r.done, { tone: "ok" });
    } finally {
      setBusy(null);
      window.dispatchEvent(new Event(WS_CHANGED));
    }
  };
  const icon = (s: string) => (s === "done" ? "✓" : s === "skipped" ? "⤼" : s === "failed" ? "✗" : s === "running" ? null : s === "waiting" ? "⏳" : "○");
  const tone = (s: string) =>
    s === "done" ? "text-emerald-700 dark:text-emerald-400" : s === "failed" ? "text-rose-700 dark:text-rose-400" : s === "skipped" ? "text-zinc-400 line-through" : s === "running" || s === "waiting" ? "text-violet-700 dark:text-violet-300" : "text-zinc-700 dark:text-zinc-300";
  const kindLabel = (k: string) => (k === "reachable" ? t("check") : k === "agent" ? t("agent") : k === "jira-draft" ? t("Jira draft") : t("by you"));
  return (
    <div className="space-y-1.5">
      {jiraMove && !moved && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-sky-50 p-2 text-sm ring-1 ring-sky-200 dark:bg-sky-950/30 dark:ring-sky-900">
          <span className="flex-1">
            {jiraMove.to
              ? jiraMove.from
                ? t("Jira still says “{from}” — the board says “{to}” now.", { from: jiraMove.from, to: jiraMove.to })
                : t("The board says “{to}” in Jira now.", { to: jiraMove.to })
              : t("{ticket} isn't yours in Jira yet.", { ticket: jiraMove.ticket })}
          </span>
          <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === "jira" || undefined} onClick={() => void moveJira()}>
            ⇢ {jiraOfferLabel(jiraMove, t)}
          </button>
        </div>
      )}
      {after && (
        <div className="rounded-md bg-white p-2 ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800">
          <div className="mb-1 flex items-baseline gap-2 text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300">
            {after.stage}
            <span className="font-normal tracking-normal text-zinc-400 normal-case">{t("then: {next}", { next: after.next })}</span>
          </div>
          <ol className="space-y-1">
            {after.steps.map((s) => {
              const state = mine[s.key] || s.s;
              const ic = icon(state);
              return (
                <li key={s.key} className="zeff-chat-in flex flex-wrap items-start gap-x-2 gap-y-0.5 text-sm">
                  <span className={`w-4 shrink-0 text-center ${tone(state)}`} aria-hidden>
                    {ic ?? <span className="zeff-spinner zeff-spinner-sweep inline-block size-3 rounded-full border-2 border-current border-t-transparent" />}
                  </span>
                  <span className={`min-w-0 flex-1 ${tone(state)}`}>
                    {s.kind === "manual" ? (
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input type="checkbox" className="size-3.5 accent-emerald-600" checked={state === "done"} disabled={!!busy} onChange={(e) => void step(s.key, e.target.checked ? "tick" : "untick", e.target.checked ? "done" : "open")} />
                        {s.name}
                      </label>
                    ) : (
                      s.name
                    )}
                    <span className="ml-1.5 text-xs text-zinc-400">{kindLabel(s.kind)}</span>
                    {s.note && <span className="block text-xs [overflow-wrap:anywhere] text-zinc-500">{s.note}</span>}
                  </span>
                  {s.kind !== "manual" && (state === "failed" || state === "waiting" || state === "running" || state === "skipped") && (
                    <span className="flex shrink-0 gap-1">
                      {(state === "failed" || state === "skipped" || (state === "waiting" && s.kind === "reachable")) && (
                        <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === `${s.key}:retry` || undefined} onClick={() => void step(s.key, "retry", "running")}>
                          ↻ {s.kind === "reachable" ? t("Check now") : t("Again")}
                        </button>
                      )}
                      {state !== "skipped" && (
                        <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === `${s.key}:skip` || undefined} onClick={() => void step(s.key, "skip", "skipped")} title={t("Count this step as done without it")}>
                          {t("Skip")}
                        </button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}
