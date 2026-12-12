"use client";

import { useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import dynamic from "next/dynamic";
import { developerReportAction, fixProblemAction, problemFixJobAction, reportProblemAction } from "@/app/problems/actions";
import type { Problem, ProblemDetail, ProblemKind } from "@/lib/problems";

// (loaded once a repair is done: the button sits on the error page of every route, which stays light)
const ChangeCard = dynamic(() => import("@/plugins/workspace/ui/change-card").then((m) => m.ChangeCard), { ssr: false });

/** A problem the browser saw and reports when the button is pressed (a view's template, a widget, a page that failed). */
export type ProblemReport = { kind: ProblemKind; ref?: string; title: string; href?: string; error: string; detail?: ProblemDetail };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 🩹 Fix with AI — the one button for any problem in Zeff (lib/problems/fix.ts): the Workspace assistant gets the part that failed, its
 * error, stack and log, repairs the smallest thing in what was built in Zeff, and says what it did. Under its answer the change card:
 * everything it changed, line by line, and one button that takes it back. When only Zeff's own code can repair it, it says so and the
 * problem waits for the developer (with a report to copy). Give `problem` (its number) or `report` (what the browser saw).
 */
export function FixButton({ problem, report, label, className, onDone }: { problem?: number; report?: ProblemReport; label?: string; className?: string; onDone?: (p: Problem | null) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState(0);
  const [out, setOut] = useState<{ reply: string; undoId: number | null; problem: Problem | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    setOut(null);
    setSteps(0);
    try {
      let id = problem ?? null;
      if (id === null && report) {
        const r = await reportProblemAction(report);
        if (!r.ok) throw new Error(r.error);
        id = r.id;
      }
      if (id === null) throw new Error(t("Nothing to repair."));
      const started = await fixProblemAction(id);
      if (!started.ok) throw new Error(started.error);
      for (let missed = 0; missed < 40; ) {
        await wait(2000);
        const r = await problemFixJobAction(started.job, id).catch(() => null);
        if (!r?.ok) {
          missed++;
          continue;
        }
        missed = 0;
        setSteps(r.steps.length);
        if (!r.done) continue;
        if (r.error) throw new Error(r.error);
        setOut({ reply: r.reply ?? "", undoId: r.undoId, problem: r.problem });
        onDone?.(r.problem);
        return;
      }
      throw new Error(t("The server doesn't answer."));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      toast(msg, { tone: "error", ms: 10000 });
    } finally {
      setBusy(false);
    }
  };

  const forDeveloper = out?.problem?.status === "developer";
  return (
    <div className="space-y-2">
      <button type="button" className={className ?? "btn btn-sm"} disabled={busy} aria-busy={busy || undefined} title={t("The AI looks for what is wrong, repairs it in what was built in Zeff and tells you what it did — you can take it back")} onClick={start}>
        {busy ? (steps ? t("The AI is on it … ({n} steps)", { n: steps }) : t("The AI is on it …")) : `🩹 ${label ?? t("Fix with AI")}`}
      </button>
      {error && !busy && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      {out && (
        <div className="space-y-2 rounded-md border border-zinc-200 p-2 text-sm dark:border-zinc-800">
          {out.reply && <p className="whitespace-pre-wrap">{out.reply}</p>}
          {forDeveloper && <DeveloperNote id={out.problem!.id} />}
          {out.undoId ? <ChangeCard undoId={out.undoId} open={false} /> : !forDeveloper && <p className="text-xs text-zinc-500">{t("Nothing was changed.")}</p>}
        </div>
      )}
    </div>
  );
}

/** Only Zeff's own code can repair it: said, with the report to copy for the developer (or a coding agent in Zeff's repository). */
export function DeveloperNote({ id }: { id: number }) {
  const t = useT();
  return (
    <p className="text-xs text-amber-700 dark:text-amber-400">
      {t("Only a change to Zeff's own code repairs this — it waits for the developer on the Problems page.")}{" "}
      <button
        type="button"
        className="underline"
        onClick={async () => {
          const r = await developerReportAction(id);
          if (!r.ok) return toast(r.error, { tone: "error" });
          await navigator.clipboard.writeText(r.text).catch(() => undefined);
          toast(t("The report is copied."), { tone: "ok" });
        }}
      >
        {t("Copy the report")}
      </button>
    </p>
  );
}
