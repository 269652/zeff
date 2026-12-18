"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { fixAllProblemsAction, problemFixJobAction } from "@/app/problems/actions";

const ChangeCard = dynamic(() => import("@/plugins/workspace/ui/change-card").then((m) => m.ChangeCard), { ssr: false });

/** Fix all's state, shared by its button (in the Open heading) and its answer (under it). */
type Step = { tool: string; summary: string; ok: boolean };
type State = { busy: boolean; steps: number; n: number; list: Step[]; since: number; ended: number; reply?: string; undoId?: number | null; error?: string };
let state: State = { busy: false, steps: 0, n: 0, list: [], since: 0, ended: 0 };
const subs = new Set<() => void>();
const set = (s: Partial<State>) => {
  state = { ...state, ...s };
  for (const f of subs) f();
};
const useFixAll = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => state,
    () => state,
  );
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 🩹 Fix all — the open problems handed to the AI in one session (rsi/repair.ts startProblemsFix): it sees them side by side, repairs
 * a cause they share once, and says per problem what it did. What it changed is one undo entry (the change card under the heading).
 */
export function FixAllButton({ ids, onStarted, onDone }: { ids: number[]; onStarted?: () => void; onDone?: () => void }) {
  const t = useT();
  const s = useFixAll();
  const go = async () => {
    set({ busy: true, steps: 0, n: 0, list: [], since: Date.now(), ended: 0, reply: undefined, undoId: undefined, error: undefined });
    try {
      const started = await fixAllProblemsAction(ids);
      if (!started.ok) throw new Error(started.error);
      set({ n: started.ids.length || ids.length });
      onStarted?.();
      const first = started.ids[0] ?? ids[0];
      for (let missed = 0; missed < 60; ) {
        await wait(2500);
        const r = await problemFixJobAction(started.job, first).catch(() => null);
        if (!r?.ok) {
          missed++;
          continue;
        }
        missed = 0;
        set({ steps: r.steps.length, list: r.steps });
        if (!r.done) continue;
        if (r.error) throw new Error(r.error);
        set({ reply: r.reply ?? "", undoId: r.undoId });
        return;
      }
      throw new Error(t("The server doesn't answer."));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      set({ error: msg });
      toast(msg, { tone: "error", ms: 10000 });
    } finally {
      set({ busy: false, ended: Date.now() });
      onDone?.();
    }
  };
  return (
    <button type="button" className="btn btn-sm btn-primary" disabled={s.busy} aria-busy={s.busy || undefined} title={t("All open problems to the AI in one session — it looks at them together, repairs what they share once, and says for each what it did; you can take it back")} onClick={() => void go()}>
      {s.busy ? (s.steps ? t("The AI is at {n} problems … ({steps} steps)", { n: s.n || ids.length, steps: s.steps }) : t("The AI is at {n} problems …", { n: s.n || ids.length })) : `🩹 ${t("Fix all ({n})", { n: ids.length })}`}
    </button>
  );
}

const BEFORE = "zeff.check-before";
/** After: each problem's outcome its own kind of step (zeff.after-works, -fails, -developer, -proposed, -changed, -unchanged). */
const isAfter = (tool: string) => tool.startsWith("zeff.after-");
const GROUP = "zeff.group";

/** A tool's name in words: workspace_read_flow → read flow. */
const toolWords = (tool: string) => tool.replace(/^workspace_/, "").replace(/_/g, " ");

/**
 * Fix all's box: while it runs, where it is — each problem checked first, the AI at work, each checked again — with the time it has
 * taken and what it does, step by step (the newest at the bottom, it follows them); when it is done, its answer (a line per problem)
 * and everything it changed, to take back in one.
 */
export function FixAllResult() {
  const t = useT();
  const s = useFixAll();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!s.busy) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [s.busy]);
  // (it follows the steps: the newest in view)
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [s.list.length]);
  if (!s.busy && s.reply === undefined && !s.error) return null;
  const before = s.list.filter((x) => x.tool === BEFORE).length;
  const afters = s.list.filter((x) => isAfter(x.tool));
  const after = afters.length;
  const outcomes = (["works", "fails", "developer", "proposed", "changed", "unchanged"] as const).map((k) => [k, afters.filter((x) => x.tool === `zeff.after-${k}`).length] as const).filter(([, n]) => n > 0);
  const OUTCOME: Record<(typeof outcomes)[number][0], string> = { works: "{n} work now", fails: "{n} still fail", developer: "{n} with the developer", proposed: "{n} proposals wait for you", changed: "{n} changed, no check", unchanged: "{n} unchanged" };
  const work = s.list.filter((x) => x.tool !== BEFORE && !isAfter(x.tool) && x.tool !== GROUP).length;
  const groups = s.list.filter((x) => x.tool === GROUP);
  const group = groups.at(-1)?.summary.split(" · ")[0];
  const phase = after ? 3 : work || before >= s.n ? 2 : 1;
  const secs = Math.max(0, Math.round(((s.busy ? now : s.ended || now) - s.since) / 1000));
  const took = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const mark = (n: number) => (!s.busy || phase > n ? "✓" : phase === n ? "⏳" : "○");
  return (
    <div className="space-y-2 rounded-md border border-indigo-200 bg-indigo-50/40 p-2 text-sm dark:border-indigo-900 dark:bg-indigo-950/20" role="status" aria-live="polite">
      <div className="flex flex-wrap items-baseline gap-x-2 font-medium">
        <span>{s.busy ? t("The AI is repairing {n} problems", { n: s.n }) : s.error ? t("Fix all stopped") : t("Fix all is done")}</span>
        {s.since > 0 && <span className="text-xs font-normal text-zinc-500 tabular-nums">{took}</span>}
      </div>
      <ol className="space-y-0.5 text-xs">
        <li>
          {mark(1)} {t("Each problem checked first: does it still fail?")} <span className="text-zinc-500 tabular-nums">{before}/{s.n}</span>
        </li>
        <li>
          {mark(2)} {t("The AI looks into them together and repairs")}{" "}
          <span className="text-zinc-500 tabular-nums">
            {group ? `· ${t("group {at}", { at: group })} ` : ""}· {t("{n} steps", { n: work })}
          </span>
        </li>
        <li>
          {mark(3)} {t("Each problem checked again: does it work now?")} <span className="text-zinc-500 tabular-nums">{after}/{s.n}</span>
          {outcomes.length > 0 && <span className="ml-1 text-zinc-600 dark:text-zinc-400">— {outcomes.map(([k, n]) => t(OUTCOME[k], { n })).join(" · ")}</span>}
        </li>
      </ol>
      {s.list.length > 0 && (
        <ol ref={list} className="max-h-56 space-y-0.5 overflow-y-auto rounded bg-white/70 p-1.5 font-mono text-[11px] dark:bg-zinc-950/50">
          {s.list.map((x, i) => (
            x.tool === GROUP ? (
              <li key={i} className="pt-1 font-sans font-semibold text-indigo-800 dark:text-indigo-300">
                {t("Group")} {x.summary}
              </li>
            ) : (
              <li key={i} className={x.ok ? "text-zinc-700 dark:text-zinc-300" : "text-red-700 dark:text-red-400"}>
                <span className="text-zinc-400">{x.tool === BEFORE ? t("before") : isAfter(x.tool) ? t("after") : toolWords(x.tool)}</span> {x.ok ? "" : "✗ "}
                {x.summary}
              </li>
            )
          ))}
        </ol>
      )}
      {s.error ? <p className="text-xs text-red-600 dark:text-red-400">{s.error}</p> : null}
      {s.reply ? <p className="whitespace-pre-wrap">{s.reply}</p> : null}
      {!s.busy && s.reply !== undefined && (s.undoId ? <ChangeCard undoId={s.undoId} open={false} /> : <p className="text-xs text-zinc-500">{t("Nothing was changed.")}</p>)}
    </div>
  );
}
