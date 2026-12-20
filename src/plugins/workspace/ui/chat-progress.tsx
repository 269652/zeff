"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Spinner } from "@/components/Spinner";
import { pollWhileVisible } from "@/lib/poll-visible";
import { stepWords } from "@/lib/work/step-words";

type Line = { k: string; tool?: string };

/**
 * A chat's agent at work, in one line (a plugin's chat app — <chat write=true>): how long, what it is doing right now in words, how many
 * steps so far. Its words to you come in the conversation as it says them; this says what happens in between. Reads the run's log from
 * where it was (only new lines), every few seconds while the tab is in view.
 */
export function ChatProgress({ runId, startedAt }: { runId: number; startedAt: string | null }) {
  const t = useT();
  const [step, setStep] = useState<string | null>(null);
  const [steps, setSteps] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const from = useRef(0);
  useEffect(() => {
    from.current = 0;
    const look = async () => {
      const r = await fetch(`/api/work/${runId}/log?from=${from.current}`, { cache: "no-store" }).then((x) => (x.ok ? (x.json() as Promise<{ lines: Line[]; next: number }>) : null)).catch(() => null);
      setNow(Date.now());
      if (!r) return;
      from.current = r.next;
      const tools = r.lines.filter((l) => l.k === "tool" && l.tool);
      if (tools.length) {
        setSteps((n) => n + tools.length);
        setStep(stepWords(tools[tools.length - 1].tool!));
      } else if (r.lines.some((l) => l.k === "say")) setStep(null);
    };
    void look();
    return pollWhileVisible(() => void look(), 2500);
  }, [runId]);
  const minutes = startedAt ? Math.max(0, Math.floor((now - Date.parse(startedAt)) / 60000)) : 0;
  return (
    <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300" role="status" aria-live="polite">
      <Spinner />
      <span className="font-medium">{t("Zeff is working")}</span>
      <span className="text-zinc-400">·</span>
      <span>{minutes < 1 ? t("just now") : t("{n} min", { n: minutes })}</span>
      {step && (
        <>
          <span className="text-zinc-400">·</span>
          <span className="truncate">{t(step)}</span>
        </>
      )}
      {steps > 0 && <span className="ml-auto shrink-0 text-xs text-zinc-400 tabular-nums">{t("{n} steps", { n: steps })}</span>}
    </div>
  );
}
