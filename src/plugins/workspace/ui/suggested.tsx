"use client";

import { useState } from "react";
import { confirmAction } from "@/components/confirm";
import { toast } from "@/components/Toaster";
import { useT } from "@/components/I18nProvider";
import { dismissRowSuggestionAction, rowActionAction } from "../actions/rows";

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

/** Drafts that open for you (Outlook, Gmail, the calendar): a button — nothing is sent by Zeff. */
const OPENS = new Set(["mail-compose", "gmail-compose", "calendar-event"]);
/** A message Zeff sends itself (Teams, WhatsApp, Signal …): shown as its draft, to read and change, sent by a click. */
const isMessage = (op: Record<string, unknown>) => typeof op.body === "string" && !OPENS.has(String(op.type));

/**
 * A row's suggested actions (the pipeline's "suggest actions" step, a merge request's Teams note): a message is its draft — read it, change
 * it, Send (or ✕ throw it away); a draft of a mail opens for you; something done in Zeff asks once. One done goes. Nothing kept: nothing shown.
 */
export function SuggestedActions({ rowId, value, onDone }: { rowId: number; value: unknown; onDone?: () => void }) {
  const t = useT();
  // (the ones done or thrown away here: gone at once — the row lost them too, its next load shows it)
  const [used, setUsed] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const all = parse(value);
  const shown = all ? all.ops.map((op, i) => ({ op, key: JSON.stringify(op), title: all.titles[i] ?? String(op.type) })).filter((x) => !used.includes(x.key)) : [];
  if (!all || !shown.length) return null;
  const gone = (key: string) => {
    setUsed((u) => [...u, key]);
    onDone?.();
  };
  const run = async (op: Record<string, unknown>, key: string, title: string) => {
    const message = isMessage(op);
    const body = message ? (edits[key] ?? String(op.body)).trim() : "";
    if (message && !body) return;
    if (!message && !OPENS.has(String(op.type)) && !confirmAction(`${title}\n\n${typeof op.body === "string" ? op.body : ""}`.trim())) return;
    setBusy(key);
    const r = await rowActionAction(rowId, message ? { ...op, body } : op, undefined, op);
    setBusy(null);
    if (!r.ok) return void toast(r.error, { tone: "error" });
    if (r.href) return void window.open(r.href, "_blank");
    toast(message ? t("Sent.") : (r.what ?? t("Done.")), { tone: "ok" });
    gone(key);
  };
  const dismiss = async (op: Record<string, unknown>, key: string) => {
    setBusy(key);
    const r = await dismissRowSuggestionAction(rowId, op);
    setBusy(null);
    if (!r.ok) return void toast(r.error, { tone: "error" });
    toast(t("Draft thrown away."), { tone: "ok" });
    gone(key);
  };
  const messages = shown.filter((x) => isMessage(x.op));
  const others = shown.filter((x) => !isMessage(x.op));
  return (
    <div className="space-y-1.5 rounded-lg border border-indigo-100 bg-indigo-50/50 p-2 text-sm dark:border-indigo-900 dark:bg-indigo-950/20" data-suggested>
      <p className="text-xs text-zinc-500">
        ⚡ {t("Suggested")}
        {all.why ? ` — ${all.why}` : ""}
      </p>
      {messages.map(({ op, key, title }) => (
        <div key={key} data-suggested-draft>
          <div className="flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-300">
            <span className="truncate font-medium">💬 {title}</span>
            <button type="button" className="icon-btn ml-auto !size-5" disabled={!!busy} title={t("Throw this draft away")} aria-label={t("Throw this draft away")} onClick={() => void dismiss(op, key)}>
              ✕
            </button>
          </div>
          <textarea className="input mt-0.5 w-full text-sm" rows={3} value={edits[key] ?? String(op.body)} readOnly={busy === key} aria-label={title} onChange={(e) => setEdits({ ...edits, [key]: e.target.value })} />
          <button type="button" className="btn btn-primary btn-sm mt-1" disabled={!!busy || !(edits[key] ?? String(op.body)).trim()} aria-busy={busy === key || undefined} onClick={() => void run(op, key, title)}>
            {busy === key ? "…" : t("Send")}
          </button>
        </div>
      ))}
      {others.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {others.map(({ op, key, title }) => (
            <button key={key} type="button" className="btn btn-sm" disabled={!!busy} title={typeof op.body === "string" ? op.body : undefined} onClick={() => void run(op, key, title)}>
              {title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
