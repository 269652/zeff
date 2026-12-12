"use client";

import { useState } from "react";
import Link from "next/link";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { problemsAction, setProblemStatusAction } from "@/app/problems/actions";
import type { Problem } from "@/lib/problems";
import { DeveloperNote, FixButton } from "./FixButton";

const ICON: Record<Problem["kind"], string> = { flow: "⚡", lambda: "ƒ", view: "▦", widget: "▣", sync: "🔄", page: "📄", action: "⚙", job: "🤖", other: "•" };

/** The problems by what needs to happen: being repaired and open first, then those for the developer, then what is over. */
export function ProblemsView({ initial }: { initial: Problem[] }) {
  const t = useT();
  const [list, setList] = useState(initial);
  const reload = async () => {
    const r = await problemsAction(true);
    if (r.ok) setList(r.problems);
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
  if (!list.length) return <p className="text-sm text-zinc-500">{t("No problems — everything that ran went well.")}</p>;
  return (
    <div className="space-y-6">
      {groups
        .filter((g) => g.items.length)
        .map((g) => (
          <section key={g.title} className="space-y-2">
            <h2 className="text-sm font-semibold">
              {g.title} <span className="font-normal text-zinc-500">· {g.items.length}</span>
            </h2>
            <p className="text-xs text-zinc-500">{g.hint}</p>
            <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-900 dark:border-zinc-800">
              {g.items.map((p) => (
                <li key={p.id} className="space-y-1 p-3 text-sm">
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
                    </span>
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap break-words font-mono text-xs text-zinc-600 dark:text-zinc-400">{p.error}</p>
                  {p.fix?.reply && (p.status === "fixed" || p.status === "developer") && <p className="text-xs text-zinc-600 dark:text-zinc-400">🩹 {p.fix.reply}</p>}
                  {p.fix?.developer && <p className="whitespace-pre-wrap text-xs">{p.fix.developer.analysis}</p>}
                  <div className="flex flex-wrap items-start gap-2 pt-1">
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
