"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { problemsAction, setProblemStatusAction } from "@/app/problems/actions";
import { keepRepairAction, rollBackRepairAction, setAutoFixAction } from "@/rsi/actions";
import type { Problem } from "@/lib/problems";
import { DeveloperNote, FixButton } from "./FixButton";
import { FixAllButton, FixAllResult } from "./FixAllButton";

const ICON: Record<Problem["kind"], string> = { flow: "⚡", lambda: "ƒ", view: "▦", widget: "▣", sync: "🔄", page: "📄", action: "⚙", job: "🤖", task: "⏱", probe: "🔎", drift: "〰", tool: "🔧", other: "•" };

/** A repair on trial (src/rsi/auto-fix.ts): neither kept nor rolled back yet. */
const onTrial = (p: Problem) => !!p.fix?.trial && !p.fix.kept && !p.fix.rolledBack && !!p.fix.undo;

/** The problems by what needs to happen: being repaired and open first, then those for the developer, then what is over. */
export function ProblemsView({ initial, autoFix: autoFixInitial = true }: { initial: Problem[]; /** Zeff repairs by itself, on trial (src/rsi/auto-fix.ts). */ autoFix?: boolean }) {
  const t = useT();
  const [list, setList] = useState(initial);
  // (the page read anew — the 🔔's View clicked while on it, a refresh: its list taken, not the one it first came with)
  const [was, setWas] = useState(initial);
  if (was !== initial) {
    setWas(initial);
    setList(initial);
  }
  const [autoFix, setAutoFix] = useState(autoFixInitial);
  // The problem a link points at (#problem-12 — the 🔔's View): brought into view, once it is in the list — also when the link is
  // followed while on this page (only the address's # changes then).
  useEffect(() => {
    const go = () => document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView({ block: "start", behavior: "smooth" });
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [list]);
  const [pending, start] = useTransition();
  const reload = async () => {
    const r = await problemsAction(true);
    if (r.ok) setList(r.problems);
  };
  const said = (fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) toast(r.error ?? t("Didn't work."), { tone: "error" });
      else if (r.message) toast(r.message);
      await reload();
    });
  const switchAutoFix = () => {
    const on = !autoFix;
    setAutoFix(on);
    said(() => setAutoFixAction(on));
  };
  const setStatus = async (id: number, status: "open" | "dismissed") => {
    const r = await setProblemStatusAction(id, status);
    if (!r.ok) return toast(r.error, { tone: "error" });
    await reload();
  };
  const groups: { title: string; hint: string; items: Problem[] }[] = [
    { title: t("Open"), hint: t("Waiting for someone — 🩹 hands one to the AI."), items: list.filter((p) => p.status === "open" || p.status === "fixing") },
    { title: t("For the developer"), hint: t("Only a change to Zeff's own code repairs these: copy the report for whoever develops Zeff (or a coding agent in its repository)."), items: list.filter((p) => p.status === "developer") },
    { title: t("Repaired"), hint: t("The AI changed something — if the problem comes back, it is open again."), items: list.filter((p) => p.status === "fixed") },
    { title: t("Over"), hint: t("Went well since, or dismissed. Kept for 30 days."), items: list.filter((p) => p.status === "gone" || p.status === "dismissed") },
  ];
  const autoSwitch = (
    <label className="flex items-start gap-2 text-sm" title={t("A part built in Zeff that broke (a flow, a function, a view, a probe of a plugin) is handed to the assistant by itself — a few a day. What it changes is on trial: kept after a quiet week, rolled back if the problem comes back. Zeff's own code is never changed.")}>
      <input type="checkbox" className="mt-0.5" checked={autoFix} disabled={pending} onChange={switchAutoFix} />
      <span>
        {t("Zeff repairs what it can by itself, on trial")}
        <span className="block text-xs text-zinc-500">{t("Kept after a quiet week, rolled back if it fails again — Keep or Roll back any time.")}</span>
      </span>
    </label>
  );
  if (!list.length)
    return (
      <div className="space-y-4">
        {autoSwitch}
        <p className="text-sm text-zinc-500">{t("No problems — everything that ran went well.")}</p>
      </div>
    );
  return (
    <div className="space-y-6">
      {autoSwitch}
      {groups
        .filter((g) => g.items.length)
        .map((g) => (
          <section key={g.title} className="space-y-2">
            <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <span>
                {g.title} <span className="font-normal text-zinc-500">· {g.items.length}</span>
              </span>
              {g.title === t("Open") && g.items.filter((p) => p.status === "open").length > 1 && (
                <FixAllButton ids={g.items.filter((p) => p.status === "open").map((p) => p.id)} onStarted={() => void reload()} onDone={() => void reload()} />
              )}
            </h2>
            <p className="text-xs text-zinc-500">{g.hint}</p>
            {g.title === t("Open") && <FixAllResult />}
            <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-900 dark:border-zinc-800">
              {g.items.map((p) => (
                <li key={p.id} id={`problem-${p.id}`} className="scroll-mt-20 space-y-1 p-3 text-sm">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span aria-hidden>{ICON[p.kind]}</span>
                    {p.href ? (
                      <Link href={p.href} className="font-medium hover:underline">
                        {p.title}
                      </Link>
                    ) : (
                      <span className="font-medium">{p.title}</span>
                    )}
                    <span className="text-xs text-zinc-500">
                      {t("{n}× · last {when}", { n: p.count, when: p.lastAt.slice(0, 16).replace("T", " ") })}
                      {p.returned ? ` · ${t("came back after a repair")}` : ""}
                      {p.owner ? ` · ${[p.owner.layer, p.owner.plugin, p.owner.part].filter(Boolean).join(" · ")}` : ""}
                    </span>
                  </div>
                  {onTrial(p) && (
                    <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
                      🧪 {p.fix?.auto ? t("Zeff repaired this by itself — on trial since {when}.", { when: (p.fix?.at ?? "").slice(0, 16).replace("T", " ") }) : t("Repaired on trial since {when}.", { when: (p.fix?.at ?? "").slice(0, 16).replace("T", " ") })}
                    </p>
                  )}
                  {p.fix?.autoFailed && !onTrial(p) && p.status === "open" && <p className="text-xs text-zinc-500">{t("Zeff's own repair didn't hold — it waits for you now.")}{p.fix.error ? ` (${p.fix.error})` : ""}</p>}
                  <p className="line-clamp-3 whitespace-pre-wrap break-words font-mono text-xs text-zinc-600 dark:text-zinc-400">{p.error}</p>
                  {p.fix?.reply && (p.status === "fixed" || p.status === "developer" || (p.status === "open" && p.fix.auto)) && <p className="text-xs text-zinc-600 dark:text-zinc-400">🩹 {p.fix.reply}</p>}
                  {p.detail.sample && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-zinc-500">{t("What came (sample, redacted)")}</summary>
                      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-50 p-2 font-mono dark:bg-zinc-900">{p.detail.sample}</pre>
                    </details>
                  )}
                  {p.fix?.developer && <p className="whitespace-pre-wrap text-xs">{p.fix.developer.analysis}</p>}
                  <div className="flex flex-wrap items-start gap-2 pt-1">
                    {onTrial(p) && (
                      <>
                        <button type="button" className="btn btn-sm btn-primary" disabled={pending} onClick={() => said(() => keepRepairAction(p.id))} title={t("It works: keep the change now (else it is kept after a quiet week)")}>
                          {t("Keep it")}
                        </button>
                        <button type="button" className="btn btn-sm" disabled={pending} onClick={() => said(() => rollBackRepairAction(p.id))} title={t("Take the change back — the problem waits for you")}>
                          {t("Roll back")}
                        </button>
                      </>
                    )}
                    {(p.status === "open" || p.status === "fixing" || p.status === "fixed") && <FixButton problem={p.id} label={p.status === "fixed" ? t("Fix again") : undefined} onDone={() => void reload()} />}
                    {p.status === "developer" && <DeveloperNote id={p.id} />}
                    {(p.status === "open" || p.status === "developer") && (
                      <button type="button" className="btn btn-sm" onClick={() => void setStatus(p.id, "dismissed")}>
                        {t("Dismiss")}
                      </button>
                    )}
                    {(p.status === "dismissed" || p.status === "developer") && (
                      <button type="button" className="btn btn-sm" onClick={() => void setStatus(p.id, "open")}>
                        {t("Open again")}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
}
