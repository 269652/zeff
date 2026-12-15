"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Overlay } from "@/components/Overlay";
import { useT } from "@/components/I18nProvider";
import { savePageAction } from "../actions/pages";
import { type DatabaseData } from "../actions/databases";
import { detailModules } from "../model";
import { CardKey, extrasOf } from "./card-extras";
import { DetailModules } from "./detail-modules";

/**
 * A row opened over its database (a card on the board, a note in the gallery) — the board stays
 * where it was, as Kanban's card panel did: its title, then the modules its database shows (its
 * properties, the briefing, the todos, … its page — see detail-modules); "Open as a page" for the full page.
 */
export function RowPeek({ data, rowId, onClose }: { data: DatabaseData; rowId: number; onClose: () => void }) {
  const t = useT();
  const row = data.rows.find((r) => r.id === rowId);
  const [title, setTitle] = useState(row?.title ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const x = extrasOf(data, rowId);
  const modules = detailModules(data.schema, data.extras?.source);
  // (the ticket workbench: two columns — the work on the left, the timeline on the right)
  const wide = modules.includes("workbench");

  const saveTitle = (v: string) => {
    setTitle(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void savePageAction(rowId, { title: v }), 500);
  };

  return (
    <Overlay open onClose={onClose} label={title || t("Untitled")} className={wide ? "max-w-6xl" : "max-w-2xl"}>
      <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-2 text-sm dark:border-zinc-800">
        <CardKey k={x.key} />
        <span className="flex-1" />
        {/* (not fetched ahead: that rendered the whole page on the server each time a card was opened — it loads when clicked) */}
        <Link href={`/workspace/${rowId}`} prefetch={false} className="text-zinc-500 hover:underline">
          {t("Open as a page")} ↗
        </Link>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        <input value={title} readOnly={data.locked} onChange={(e) => saveTitle(e.target.value)} placeholder={t("Untitled")} aria-label={t("Title")} className="w-full bg-transparent text-2xl font-bold outline-none" />
        {row && (<DetailModules modules={modules} data={data} rowId={rowId} />)}
      </div>
    </Overlay>
  );
}
