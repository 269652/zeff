"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Overlay } from "@/components/Overlay";
import type { WorkLogLine } from "@/lib/work/shared";
import { acLogLine } from "../ac-checks";
import type { Workbench } from "../ticket-workbench";

/** The acceptance criteria as a checklist the checker ticks — not you: each verified one links to the log of the run that checked it. */
export function AcList({ criteria, checks }: { criteria: string[]; checks: Workbench["checks"] }) {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      {/* (checked again — on the test system, by QA: the ticks of before cleared, filled in as it verifies) */}
      {checks?.live && (
        <p className="mb-1.5 text-xs text-sky-700 dark:text-sky-300" data-ac-live>
          ⟳ {t("{name} checks them again — the ticks fill in as it verifies", { name: checks.by_name })}
        </p>
      )}
      <ol className="space-y-1.5 text-sm" data-ac-list>
        {criteria.map((c, i) => {
          const check = checks?.by[i] ?? null;
          return (
            <li key={i} className="flex gap-2">
              <span
                role="img"
                aria-label={!check ? t("not checked yet") : check.ok ? t("verified") : t("not met")}
                className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded border text-[11px] font-bold ${!check ? "border-zinc-300 dark:border-zinc-700" : check.ok ? "border-emerald-600 bg-emerald-600 text-white" : "border-rose-600 bg-rose-600 text-white"}`}
              >
                {check ? (check.ok ? "✓" : "✕") : ""}
              </span>
              <span className="mt-0.5 shrink-0 text-xs font-semibold text-zinc-400">AC{i + 1}</span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {c}
                {check && checks?.run && (
                  <>
                    {" "}
                    <button type="button" className="text-xs whitespace-nowrap text-indigo-600 hover:underline dark:text-indigo-400" title={check.note} onClick={() => setOpen(i)}>
                      {checks.by_name} · W-{checks.run} ↗
                    </button>
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {open !== null && checks?.run && <LogAt run={checks.run} n={open + 1} note={checks.by[open]?.note ?? ""} onClose={() => setOpen(null)} />}
    </>
  );
}

/** A run's log, at the line where it checked criterion `n` (marked); a run that didn't say it per criterion: its end. */
function LogAt({ run, n, note, onClose }: { run: number; n: number; note: string; onClose: () => void }) {
  const t = useT();
  const [lines, setLines] = useState<string[] | null>(null);
  const at = useRef<HTMLLIElement>(null);
  useEffect(() => {
    let gone = false;
    void fetch(`/api/work/${run}/log`, { cache: "no-store" })
      .then(async (r) => (r.ok ? ((await r.json()) as { lines: WorkLogLine[] }).lines : []))
      .catch(() => [] as WorkLogLine[])
      .then((l) => !gone && setLines(l.map((x) => [("tool" in x ? x.tool : ""), ("cmd" in x ? x.cmd : ""), ("text" in x ? x.text : "")].filter(Boolean).join(" "))));
    return () => {
      gone = true;
    };
  }, [run]);
  const found = lines ? acLogLine(lines, n) : -1;
  const mark = found >= 0 ? found : (lines?.length ?? 0) - 1;
  useEffect(() => {
    at.current?.scrollIntoView({ block: "center" });
  }, [lines]);
  return (
    <Overlay open onClose={onClose} label={`AC${n} · W-${run}`} className="max-w-4xl">
      <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-2 text-sm dark:border-zinc-800">
        <span className="font-semibold">AC{n} · W-{run}</span>
        <span className="flex-1" />
        <button type="button" className="btn btn-sm" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
      {note && <p className="border-b border-zinc-200 px-4 py-2 text-sm [overflow-wrap:anywhere] dark:border-zinc-800">{note}</p>}
      {lines && found < 0 && <p className="px-4 pt-2 text-xs text-amber-700 dark:text-amber-400">{t("This run's log has no line of its own for this criterion — here is its end.")}</p>}
      <ol className="min-h-0 flex-1 overflow-y-auto p-3 font-mono text-xs">
        {!lines && <li className="text-zinc-400">{t("Loading …")}</li>}
        {lines?.map((l, i) => (
          <li key={i} ref={i === mark ? at : undefined} className={`flex gap-2 rounded px-1 ${i === found ? "bg-amber-100 dark:bg-amber-950" : ""}`}>
            <span className="w-8 shrink-0 text-right text-zinc-400">{i + 1}</span>
            <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{l}</span>
          </li>
        ))}
      </ol>
    </Overlay>
  );
}
