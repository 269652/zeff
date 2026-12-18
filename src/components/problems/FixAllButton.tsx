"use client";

import { useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { fixAllProblemsAction, problemFixJobAction } from "@/app/problems/actions";

const ChangeCard = dynamic(() => import("@/plugins/workspace/ui/change-card").then((m) => m.ChangeCard), { ssr: false });

/** Fix all's state, shared by its button (in the Open heading) and its answer (under it). */
type State = { busy: boolean; steps: number; n: number; reply?: string; undoId?: number | null; error?: string };
let state: State = { busy: false, steps: 0, n: 0 };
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
    set({ busy: true, steps: 0, n: 0, reply: undefined, undoId: undefined, error: undefined });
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
        set({ steps: r.steps.length });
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
      set({ busy: false });
      onDone?.();
    }
  };
  return (
    <button type="button" className="btn btn-sm btn-primary" disabled={s.busy} aria-busy={s.busy || undefined} title={t("All open problems to the AI in one session — it looks at them together, repairs what they share once, and says for each what it did; you can take it back")} onClick={() => void go()}>
      {s.busy ? (s.steps ? t("The AI is at {n} problems … ({steps} steps)", { n: s.n || ids.length, steps: s.steps }) : t("The AI is at {n} problems …", { n: s.n || ids.length })) : `🩹 ${t("Fix all ({n})", { n: ids.length })}`}
    </button>
  );
}

/** What Fix all came to: the AI's answer (a line per problem) and everything it changed, to take back in one. */
export function FixAllResult() {
  const t = useT();
  const s = useFixAll();
  if (s.busy || (s.reply === undefined && !s.error)) return null;
  return (
    <div className="space-y-2 rounded-md border border-zinc-200 p-2 text-sm dark:border-zinc-800">
      {s.error ? <p className="text-xs text-red-600 dark:text-red-400">{s.error}</p> : null}
      {s.reply ? <p className="whitespace-pre-wrap">{s.reply}</p> : null}
      {s.reply !== undefined && (s.undoId ? <ChangeCard undoId={s.undoId} open={false} /> : <p className="text-xs text-zinc-500">{t("Nothing was changed.")}</p>)}
    </div>
  );
}
