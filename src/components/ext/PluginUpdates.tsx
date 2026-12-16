"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "@/components/Toaster";
import { useT } from "@/components/I18nProvider";
import { pluginUpdatesAction, putOffUpdateAction, type InstallJobView, type UpdatesView } from "@/lib/ext/source-actions";
import { MergeResolver } from "./MergeResolver";
import { useInstallJobs } from "./use-install-jobs";

/**
 * The update notes, in the header's 🔔 with everything else that needs you (NotificationsMenu): a newer version of a plugin was published
 * in its repository (found by the half-hourly check, or when packages.json changed) — what it brings (the commits since your version),
 * Update on a click (merged with what you changed here), or Later (this version isn't offered again). An update waiting for its conflicts
 * says so and opens the merge. Asked every five minutes, when the tab comes back and on another page; a note goes as soon as its update is
 * made (several at once, each "Working …" on its own — in the background on the server, use-install-jobs.ts: the menu closed or another
 * page, it goes on and still shows).
 */
const EVERY = 5 * 60_000;

type Update = UpdatesView["updates"][number];

/** The plugin updates there are, and what can be done with them — for the 🔔's list. */
export function usePluginUpdates() {
  const router = useRouter();
  const pathname = usePathname();
  const [view, setView] = useState<UpdatesView | null>(null);
  const [merging, setMerging] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await pluginUpdatesAction(false).catch(() => null);
    if (r?.ok) setView({ updates: r.updates, packages: r.packages });
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void load(), 4000);
    const every = setInterval(() => document.visibilityState === "visible" && void load(), EVERY);
    const back = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", back);
    return () => {
      clearTimeout(first);
      clearInterval(every);
      document.removeEventListener("visibilitychange", back);
    };
  }, [load]);

  // (updated somewhere else — Browse, the Sources: its note is gone on the next page)
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) void load();
    moved.current = true;
  }, [pathname, load]);

  const ended = useCallback(
    (j: InstallJobView) => {
      if (!j.ok) toast(j.message, { tone: "error", ms: 12000 });
      else {
        toast(j.message, { tone: "ok", ms: 12000 });
        if (j.conflicts.length) setMerging(j.pluginId);
        // (made: its note goes now, not after the next look)
        else setView((v) => v && { ...v, updates: v.updates.filter((x) => x.id !== j.pluginId) });
      }
      void load();
      router.refresh();
    },
    [load, router],
  );
  const { start, runningIds: busy } = useInstallJobs(ended);
  const update = async (u: Update) => {
    if (u.conflicts.length || !u.sourceId) return setMerging(u.id);
    await start(u.sourceId, u.id);
  };
  const later = async (u: Update) => {
    await putOffUpdateAction(u.id, u.to);
    await load();
  };
  const closeMerge = () => {
    setMerging(null);
    void load();
  };
  return { updates: view?.updates ?? [], busy, update, later, merging, closeMerge };
}

/** The merge of an update that waits for its conflicts (opened from its entry), over the page. */
export function PluginMerge({ merging, onClose }: { merging: string | null; onClose: () => void }) {
  return merging ? <MergeResolver pluginId={merging} onClose={onClose} /> : null;
}

/** The plugin updates as entries of the 🔔's list: what is out, what it brings, Update / Later (or settle the conflicts). */
export function PluginUpdateItems({ updates, busy, update, later }: Pick<ReturnType<typeof usePluginUpdates>, "updates" | "busy" | "update" | "later">) {
  const t = useT();
  const [notes, setNotes] = useState<string | null>(null);
  return (
    <>
      {updates.map((u) => (
        <li key={`update:${u.id}`} className="space-y-1.5 px-3 py-2 text-sm">
          <div className="flex gap-2">
            <span aria-hidden>🧩</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{t("{name} {to} is out", { name: u.name, to: u.to })}</span>
                <span className="text-xs text-zinc-500 tabular-nums">
                  {u.from ?? "—"} → <b className="text-zinc-800 dark:text-zinc-100">{u.to}</b>
                </span>
              </div>
              <p className="truncate text-[11px] text-zinc-400" title={u.source}>
                {u.source}
              </p>
              {u.conflicts.length > 0 && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                  {u.conflicts.length === 1 ? t("Waits for you: a conflict with what you changed ({files})", { files: u.conflicts[0] }) : t("Waits for you: {n} conflicts with what you changed ({files})", { n: u.conflicts.length, files: u.conflicts.slice(0, 3).join(", ") })}
                </p>
              )}
              {u.notes.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                  {(notes === u.id ? u.notes : u.notes.slice(0, 3)).map((n) => (
                    <li key={n.sha} className="flex gap-1.5">
                      <span aria-hidden className="text-zinc-300">•</span>
                      <span className="min-w-0 flex-1">{n.subject}</span>
                    </li>
                  ))}
                  {u.notes.length > 3 && notes !== u.id && (
                    <li>
                      <button type="button" className="text-indigo-600 hover:underline dark:text-indigo-300" onClick={() => setNotes(u.id)}>
                        {t("{n} more changes", { n: u.notes.length - 3 })}
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 pl-6">
            <button type="button" className="btn btn-sm btn-primary" disabled={busy.has(u.id)} aria-busy={busy.has(u.id) || undefined} onClick={() => void update(u)} title={t("What you changed in a plugin is merged with the new version; where both changed the same lines, you decide.")}>
              {busy.has(u.id) ? t("Working …") : u.conflicts.length ? t("Settle the conflicts") : t("Update")}
            </button>
            {!u.conflicts.length && (
              <button type="button" className="btn btn-sm" onClick={() => void later(u)}>
                {t("Later")}
              </button>
            )}
          </div>
        </li>
      ))}
    </>
  );
}
