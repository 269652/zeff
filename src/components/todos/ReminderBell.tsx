"use client";

import { useState, useTransition } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { setTodoReminderAction } from "@/plugins/todos/server-actions";

/** "2026-11-26T14:30" → "26.11. 14:30". */
const short = (at: string) => `${at.slice(8, 10)}.${at.slice(5, 7)}. ${at.slice(11, 16)}`;

/** A local "YYYY-MM-DDTHH:MM" for now plus `min` minutes, rounded to 5. */
function inMinutes(min: number): string {
  const d = new Date(Date.now() + min * 60000);
  d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * A todo's bell: filled when a reminder is set (its time beside it), a click opens a small form — a date and a time,
 * quick choices — to set, change or remove it. At that time Zeff sends a browser notification (and puts it in the calendar "Reminders").
 */
export function ReminderBell({ todoId, at, onChanged, className = "" }: { todoId: number; at: string | null; onChanged?: () => void; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(at ?? inMinutes(60));
  const [current, setCurrent] = useState<string | null>(at);
  const [from, setFrom] = useState(at);
  const [pending, start] = useTransition();
  if (from !== at) {
    setFrom(at);
    setCurrent(at);
    if (at) setValue(at);
  }
  const save = (v: string | null) =>
    start(async () => {
      const r = await setTodoReminderAction(todoId, v);
      if (!r.ok) return void toast(r.error ?? t("Failed."), { tone: "error" });
      setCurrent(v);
      setOpen(false);
      onChanged?.();
      if (v && typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
    });
  return (
    <span className={`relative shrink-0 ${className}`}>
      <button
        type="button"
        className={`text-[11px] ${current ? "text-amber-600 dark:text-amber-400" : "invisible text-zinc-400 group-hover/todo:visible hover:text-zinc-700"}`}
        title={current ? t("Reminder {when} — click to change", { when: short(current) }) : t("Remind me")}
        aria-label={t("Reminder")}
        onClick={() => setOpen((o) => !o)}
      >
        {current ? `🔔 ${short(current)}` : "🔔"}
      </button>
      {open && (
        <span className="absolute right-0 z-20 mt-1 flex w-56 flex-col gap-2 rounded-lg border border-zinc-200 bg-white p-2 text-xs shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
          <input type="datetime-local" className="input py-1 text-xs" value={value} onChange={(e) => setValue(e.target.value)} aria-label={t("Reminder time")} />
          <span className="flex flex-wrap gap-1">
            {[
              [t("in 30 min"), 30],
              [t("in 1 h"), 60],
              [t("in 3 h"), 180],
            ].map(([label, min]) => (
              <button key={String(min)} type="button" className="btn btn-sm" onClick={() => setValue(inMinutes(Number(min)))}>
                {label}
              </button>
            ))}
          </span>
          <span className="flex gap-1">
            <button type="button" className="btn btn-sm btn-primary" disabled={pending || !value} aria-busy={!!pending || undefined} onClick={() => save(value)}>
              {t("Set")}
            </button>
            {current && (
              <button type="button" className="btn btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={() => save(null)}>
                {t("Remove")}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>
              {t("Close")}
            </button>
          </span>
        </span>
      )}
    </span>
  );
}
