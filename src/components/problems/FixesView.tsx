"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { patchesAction, removePatchAction, setPatchOnAction } from "@/rsi/actions";
import type { Patch } from "@/rsi/patches";

const ChangeCard = dynamic(() => import("@/plugins/workspace/ui/change-card").then((m) => m.ChangeCard), { ssr: false });

const STATE: Record<Patch["state"], { label: string; tone: string }> = {
  on: { label: "on", tone: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
  trial: { label: "on, on trial", tone: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
  off: { label: "off", tone: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300" },
  elsewhere: { label: "taken back in the history", tone: "bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400" },
};
const ORIGIN: Record<Patch["origin"], string> = { fix: "🩹 Fix with AI", "fix-all": "🩹 Fix all", auto: "Zeff by itself" };

/**
 * The fixes kept as patches (src/rsi/patches.ts): each with the problems it repairs, its plugin, how it came, whether it is on — switched
 * off and on, removed; what it changed behind "What changed" (the change card, without its own Undo: the switch is here).
 */
export function FixesView({ initial }: { initial: Patch[] }) {
  const t = useT();
  const [list, setList] = useState(initial);
  const [was, setWas] = useState(initial);
  if (was !== initial) {
    setWas(initial);
    setList(initial);
  }
  const [busy, setBusy] = useState<number | null>(null);
  const [, start] = useTransition();
  const reload = async () => {
    const r = await patchesAction();
    if (r.ok) setList(r.patches);
  };
  const act = (id: number, fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) => {
    setBusy(id);
    start(async () => {
      const r = await fn().catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
      if (!r.ok) toast(r.error ?? t("Didn't work."), { tone: "error", ms: 10000 });
      else if (r.message) toast(r.message, { tone: "ok" });
      await reload();
      setBusy(null);
    });
  };
  if (!list.length) return <p className="text-sm text-zinc-500">{t("No fixes yet — a repair that changes something shows up here.")}</p>;
  return (
    <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-900 dark:border-zinc-800">
      {list.map((p) => {
        const s = STATE[p.state];
        const on = p.state === "on" || p.state === "trial";
        return (
          <li key={p.id} id={`fix-${p.id}`} className="scroll-mt-20 space-y-1.5 p-3 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="font-medium">{p.title}</span>
              <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${s.tone}`}>{t(s.label)}</span>
              <span className="text-xs text-zinc-500">
                {t(ORIGIN[p.origin])} · {new Date(p.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                {p.plugin ? ` · ${t("plugin {id}", { id: p.plugin })}` : ""}
              </span>
            </div>
            <div className="flex flex-wrap gap-x-2 text-xs text-zinc-500">
              {t("Repairs")}
              {p.problems.map((id) => (
                <Link key={id} href={`/problems#problem-${id}`} className="text-indigo-600 hover:underline dark:text-indigo-400">
                  #{id}
                </Link>
              ))}
            </div>
            {p.reply && <p className="line-clamp-3 text-xs whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">{p.reply}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {p.state !== "elsewhere" && (
                <button type="button" className={`btn btn-sm ${on ? "" : "btn-primary"}`} disabled={busy !== null} aria-busy={busy === p.id || undefined} onClick={() => act(p.id, () => setPatchOnAction(p.id, !on))} title={on ? t("What it changed is taken back — switch it on again any time") : t("What it changed comes back")}>
                  {on ? t("Switch off") : t("Switch on")}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy !== null}
                onClick={() => {
                  if (!window.confirm(on ? t("Remove this fix? What it changed is taken back, and it can't be switched on again.") : t("Remove this fix? It can't be switched on again."))) return;
                  act(p.id, () => removePatchAction(p.id));
                }}
              >
                {t("Remove")}
              </button>
            </div>
            {on && <ChangeCard undoId={p.undo} open={false} viewOnly />}
          </li>
        );
      })}
    </ul>
  );
}
