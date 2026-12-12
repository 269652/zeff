"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { chooseJiraBoardsAction, searchJiraBoardsAction } from "../setup-actions";
import type { BoardHit } from "../setup";

/**
 * The setup's "Jira boards" step: your team's boards found by name and ticked — Zeff follows them from then on (their tickets with each
 * Jira sync, each board a database in the Workspace, where a ticket is sent to the agents).
 */
export function SetupBoards({ followed, connected }: { followed: { id: number; name: string }[]; connected: boolean }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<BoardHit[] | null>(null);
  const [ticked, setTicked] = useState<Map<number, BoardHit>>(() => new Map(followed.map((b) => [b.id, { id: b.id, name: b.name, type: "", on: true }])));
  const search = (text: string) =>
    start(async () => {
      const r = await searchJiraBoardsAction(text);
      if (!r.ok) return void toast(r.error ?? t("Didn't work."), { tone: "error", ms: 9000 });
      setHits(r.boards ?? []);
    });
  // (the first boards at once — a big Jira has thousands: then the name narrows them)
  useEffect(() => {
    if (connected) search("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  const toggle = (b: BoardHit) =>
    setTicked((m) => {
      const n = new Map(m);
      if (n.has(b.id)) n.delete(b.id);
      else n.set(b.id, b);
      return n;
    });
  const changed = followed.some((b) => !ticked.has(b.id)) || [...ticked.keys()].some((id) => !followed.some((b) => b.id === id));

  if (!connected) return <p className="card p-4 text-sm text-zinc-600 dark:text-zinc-300">{t("Connect Jira first (the step before) — then your boards are listed here.")}</p>;
  return (
    <div className="space-y-4">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          search(q);
        }}
      >
        <input className="input min-w-0 flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Your team's board — a part of its name")} aria-label={t("Board name")} />
        <button type="submit" className="btn btn-sm" disabled={pending} aria-busy={pending || undefined}>
          {t("Search")}
        </button>
      </form>
      {hits && (
        <ul className="card max-h-[24rem] divide-y divide-zinc-100 overflow-y-auto dark:divide-zinc-800">
          {hits.length === 0 && <li className="px-4 py-3 text-sm text-zinc-500">{t("No board with that name.")}</li>}
          {hits.map((b) => (
            <li key={b.id}>
              <label className="flex cursor-pointer items-center gap-3 px-4 py-2 text-sm">
                <input type="checkbox" checked={ticked.has(b.id)} onChange={() => toggle(b)} />
                <span className="min-w-0 flex-1 truncate">{b.name}</span>
                <span className="text-xs text-zinc-400">
                  {b.type} · #{b.id}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={pending || !changed}
          aria-busy={pending || undefined}
          onClick={() =>
            start(async () => {
              const off = followed.filter((b) => !ticked.has(b.id)).map((b) => b.id);
              const r = await chooseJiraBoardsAction([...ticked.values()].map((b) => ({ id: b.id, name: b.name, type: b.type || undefined })), off);
              toast(r.ok ? (r.message ?? t("Done.")) : (r.error ?? t("Didn't work.")), { tone: r.ok ? "ok" : "error", ms: 9000 });
              if (r.ok) router.refresh();
            })
          }
        >
          {t("Follow the ticked boards")}
        </button>
        <span className="text-xs text-zinc-500">{ticked.size === 1 ? t("1 board ticked") : t("{n} boards ticked", { n: ticked.size })}</span>
      </div>
      {followed.length > 0 && (
        <p className="text-sm text-zinc-600 dark:text-zinc-300">
          {t("Followed now:")} {followed.map((b) => b.name).join(", ")}
        </p>
      )}
    </div>
  );
}
