"use client";

import { useState } from "react";
import { confirmAction } from "@/components/confirm";
import { toast } from "@/components/Toaster";
import { useT } from "@/components/I18nProvider";
import { rowActionAction } from "../actions";

type Kept = { ops: Record<string, unknown>[]; titles: string[]; why?: string };

const parse = (v: unknown): Kept | null => {
  if (typeof v !== "string" || !v) return null;
  try {
    const o = JSON.parse(v) as Kept;
    return Array.isArray(o.ops) && o.ops.length ? o : null;
  } catch {
    return null;
  }
};

/**
 * A row's suggested actions (the pipeline's "suggest actions" step): each a button — a draft opens for you (Outlook,
 * Gmail), a message is sent after you've read it, something is done in Zeff. One done goes (a draft that only opened stays). Nothing kept:
 * nothing shown.
 */
export function SuggestedActions({ rowId, value, onDone }: { rowId: number; value: unknown; onDone?: () => void }) {
  const t = useT();
  // (the ones done here: gone at once — the row lost them too, its next load shows it)
  const [used, setUsed] = useState<string[]>([]);
  const all = parse(value);
  const shown = all ? all.ops.map((op, i) => ({ op, title: all.titles[i] ?? String(op.type) })).filter((x) => !used.includes(JSON.stringify(x.op))) : [];
  if (!all || !shown.length) return null;
  const kept = all;
  const run = async (op: Record<string, unknown>, title: string) => {
    const body = typeof op.body === "string" ? op.body : "";
    const draft = op.type === "mail-compose" || op.type === "gmail-compose" || op.type === "calendar-event";
    if (!draft && !confirmAction(`${title}\n\n${body}`.trim())) return;
    const r = await rowActionAction(rowId, op);
    if (!r.ok) return void toast(r.error, { tone: "error" });
    if (r.href) window.open(r.href, "_blank");
    else {
      setUsed((u) => [...u, JSON.stringify(op)]);
      toast(r.what ?? t("Done."), { tone: "ok" });
    }
    onDone?.();
  };
  return (
    <div className="space-y-1 rounded-lg border border-indigo-100 bg-indigo-50/50 p-2 text-sm dark:border-indigo-900 dark:bg-indigo-950/20" data-suggested>
      <p className="text-xs text-zinc-500">
        ⚡ {t("Suggested")}
        {kept.why ? ` — ${kept.why}` : ""}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {shown.map(({ op, title }) => (
          <button key={JSON.stringify(op)} type="button" className="btn btn-sm" title={typeof op.body === "string" ? op.body : undefined} onClick={() => void run(op, title)}>
            {title}
          </button>
        ))}
      </div>
    </div>
  );
}
