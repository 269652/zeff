"use client";

import { useState } from "react";
import { useT } from "@/components/I18nProvider";

/**
 * A view's <draft>: something to send that waits for your click — its text to read and change, the people it may ping as chips (picked:
 * @Name before the text), and the button that sends it (the view's action, done as any click's — the rights decide). Nothing goes by itself.
 */
export function DraftBox({ title, text, rows, people, label, confirm, channels = [], send }: { title?: string; text: string; rows: number; people: string[]; label: string; confirm?: string; /** The ways to send it (more than one: picked on the fly — Teams instead of Jira). */ channels?: string[]; send: (body: string, ping: string[], channel: number) => Promise<boolean | void> }) {
  const t = useT();
  const [body, setBody] = useState(text);
  const [ping, setPing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [channel, setChannel] = useState(0);
  const go = async () => {
    if (!body.trim()) return;
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    const ok = await send(body.trim(), ping, channel);
    setBusy(false);
    if (ok !== false) setSent(true);
  };
  return (
    <div className="space-y-1.5 rounded-md bg-white p-2 text-sm ring-1 ring-indigo-200 dark:bg-zinc-950 dark:ring-indigo-900" data-draft>
      <div className="flex items-center gap-2">
        {title && <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300">{title}</span>}
        {channels.length > 1 && (
          <span className="ml-auto inline-flex overflow-hidden rounded-md text-xs ring-1 ring-zinc-300 dark:ring-zinc-700" role="radiogroup" aria-label={t("Send via")} data-draft-channels>
            {channels.map((c, i) => (
              <button key={c} type="button" role="radio" aria-checked={i === channel} disabled={busy || sent} className={`px-2 py-0.5 ${i === channel ? "bg-indigo-600 text-white" : "hover:bg-zinc-50 dark:hover:bg-zinc-900"}`} onClick={() => setChannel(i)}>
                {c}
              </button>
            ))}
          </span>
        )}
      </div>
      <textarea className="input w-full font-mono text-xs" rows={rows} value={body} onChange={(e) => setBody(e.target.value)} disabled={busy || sent} aria-label={title || label} />
      {people.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-xs" data-draft-ping>
          <span className="text-zinc-500">{t("Ping:")}</span>
          {people.map((p) => {
            const on = ping.includes(p);
            return (
              <button key={p} type="button" aria-pressed={on} disabled={busy || sent} className={`rounded-full px-2 py-0.5 ring-1 ${on ? "bg-indigo-600 text-white ring-indigo-600" : "ring-zinc-300 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-900"}`} onClick={() => setPing(on ? ping.filter((x) => x !== p) : [...ping, p])}>
                @{p}
              </button>
            );
          })}
        </div>
      )}
      {sent ? (
        <div className="text-xs text-emerald-700 dark:text-emerald-300">✓ {t("Sent.")}</div>
      ) : (
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !body.trim()} aria-busy={busy || undefined} onClick={() => void go()}>
          {label}
        </button>
      )}
    </div>
  );
}
