"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { Attention } from "@/lib/attention";
import { grantAllAskedAction } from "@/os/actions";
import { dismissOfferAction, keepRepairAction, rollBackRepairAction, takeOfferAction } from "@/rsi/actions";
import { answerReminderAction } from "@/plugins/todos/server-actions";
import { useDismiss } from "@/components/useDismiss";
import { PluginMerge, PluginUpdateItems, usePluginUpdates } from "./ext/PluginUpdates";
import { toast } from "./Toaster";
import { useT } from "./I18nProvider";

/**
 * The header's 🔔: everything that needs you in one list — sign-ins, questions, reminders, sources that aren't well (lib/attention), and
 * what the OS adds (src/os/notifications.ts): flows waiting for permissions (all granted with one button, after you saw what they ask),
 * problems that need someone, repairs on trial (kept or rolled back here), the plugins' offers (taken or put away here) — and the plugin
 * updates that are out (Update / Later, here).
 * The number on the bell counts them.
 */

const ICON: Record<Attention["kind"], string> = { login: "🔑", question: "❗", source: "📡", reminder: "🔔", permissions: "🔐", problem: "🩹", trial: "🧪", offer: "💡" };

function BellIcon() {
  return (
    <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 8.5a5 5 0 0 1 10 0v3l1.5 2.5h-13L5 11.5z" />
      <path d="M8.5 16.5a1.6 1.6 0 0 0 3 0" />
    </svg>
  );
}

type Result = { ok: boolean; error?: string; message?: string } | null | undefined;

export function NotificationsMenu({ items }: { items: Attention[] }) {
  const t = useT();
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState("");
  const plugins = usePluginUpdates();
  // (the merge of an update opens over the page: the menu stays open behind it, not closed by a click in it)
  useDismiss(root, open && !plugins.merging, () => setOpen(false));
  const count = items.reduce((n, a) => n + (a.kind === "problem" ? 1 : a.kind === "permissions" ? (a.flows?.length ?? 1) : 1), 0) + plugins.updates.length;

  const act = (id: string, fn: () => Promise<Result>) => {
    setBusy(id);
    start(async () => {
      const r: Result = await fn().catch(() => ({ ok: false, error: t("Didn't work.") }));
      if (r && !r.ok) toast(r.error ?? t("Didn't work."), { tone: "error" });
      else if (r?.message) toast(r.message);
      router.refresh();
    });
  };

  const grantAll = (a: Attention) => {
    const flows = a.flows ?? [];
    const list = flows.map((f) => `• ${f.title}: ${f.asks.join("; ")}`).join("\n");
    if (!window.confirm(`${t("Grant every flow what it asks for?")}\n\n${list}\n\n${t("Each gets only what it asked for. Undo in the history takes it back.")}`)) return;
    act(a.key, () => grantAllAskedAction(flows.map((f) => f.pageId)));
  };

  const label = (id: string, text: string) => (pending && busy === id ? `${text} …` : text);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        className="relative inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm font-medium text-zinc-600 transition hover:bg-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 dark:text-zinc-300 dark:hover:bg-zinc-800"
        aria-expanded={open}
        aria-controls="notifications-menu"
        aria-label={count ? t("Notifications: {n}", { n: count }) : t("Notifications")}
        title={t("What needs you: sign-ins, questions, flows waiting for permissions, problems, repairs on trial, plugin updates")}
        onClick={() => setOpen((o) => !o)}
      >
        <BellIcon />
        {count > 0 && <span className="absolute top-0.5 right-0 min-w-4 rounded-full bg-rose-500 px-1 text-center text-[10px] leading-4 font-semibold text-white">{count > 99 ? "99+" : count}</span>}
      </button>
      {open && (
        <div id="notifications-menu" role="dialog" aria-label={t("Notifications")} className="absolute right-0 z-50 mt-2 flex max-h-[calc(100dvh-5rem)] w-[26rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
          <div className="border-b border-zinc-200 px-3 py-2 text-sm font-semibold dark:border-zinc-800">{t("Notifications")}</div>
          <ul className="min-h-0 flex-1 divide-y divide-zinc-100 overflow-y-auto dark:divide-zinc-900">
            {!items.length && !plugins.updates.length && <li className="px-3 py-4 text-sm text-zinc-500">{t("Nothing needs you right now.")}</li>}
            {items.map((a) => (
              <li key={a.key} className="space-y-1.5 px-3 py-2 text-sm">
                <div className="flex gap-2">
                  <span aria-hidden>{a.offer?.icon ?? ICON[a.kind]}</span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{a.title}</div>
                    {a.kind !== "permissions" && a.body && <div className="line-clamp-3 text-xs text-zinc-600 dark:text-zinc-400">{a.body}</div>}
                    {a.kind === "permissions" && (
                      <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto text-xs text-zinc-600 dark:text-zinc-400">
                        {(a.flows ?? []).map((f) => (
                          <li key={f.pageId}>
                            <Link href={`/studio?flow=${f.pageId}`} className="text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setOpen(false)}>
                              {f.title}
                            </Link>
                            : {f.asks.join("; ")}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 pl-6">
                  {a.kind === "permissions" && (
                    <button type="button" className="btn btn-sm btn-primary" disabled={pending} aria-busy={(pending && busy === a.key) || undefined} onClick={() => grantAll(a)} title={t("Each flow gets exactly what it asked for — nothing more; one Undo takes it back")}>
                      {label(a.key, (a.flows?.length ?? 0) > 1 ? t("Grant all {n}", { n: a.flows!.length }) : t("Grant"))}
                    </button>
                  )}
                  {a.kind === "trial" && a.problemId != null && (
                    <>
                      <button type="button" className="btn btn-sm btn-primary" disabled={pending} onClick={() => act(`keep:${a.key}`, () => keepRepairAction(a.problemId!))} title={t("It works: keep the change now (else it is kept after a quiet week)")}>
                        {label(`keep:${a.key}`, t("Keep it"))}
                      </button>
                      <button type="button" className="btn btn-sm" disabled={pending} onClick={() => act(`back:${a.key}`, () => rollBackRepairAction(a.problemId!))} title={t("Take the change back — the problem waits for you")}>
                        {label(`back:${a.key}`, t("Roll back"))}
                      </button>
                    </>
                  )}
                  {a.kind === "offer" && a.offer && (
                    <>
                      <button type="button" className="btn btn-sm btn-primary" disabled={pending} aria-busy={(pending && busy === `take:${a.key}`) || undefined} onClick={() => act(`take:${a.key}`, () => takeOfferAction(a.key))}>
                        {label(`take:${a.key}`, a.offer.label)}
                      </button>
                      <button type="button" className="btn btn-sm" disabled={pending} onClick={() => act(`away:${a.key}`, () => dismissOfferAction(a.key))} title={t("It stays away — you can still do it where it is set up")}>
                        {label(`away:${a.key}`, t("Not now"))}
                      </button>
                    </>
                  )}
                  {a.kind === "reminder" && a.reminderId != null && (
                    <button type="button" className="btn btn-sm" disabled={pending} onClick={() => act(`done:${a.key}`, () => answerReminderAction(a.reminderId!, null).then((r) => (r?.ok ? { ok: true, message: t("Done.") } : r)))}>
                      {label(`done:${a.key}`, t("Done"))}
                    </button>
                  )}
                  {a.href && (
                    <Link
                      href={a.href}
                      className="btn btn-sm"
                      onClick={() => {
                        setOpen(false);
                        // (the page you are on already — Problems, its View: read anew, so what is new on it shows)
                        if (a.href!.split(/[?#]/)[0] === location.pathname) router.refresh();
                      }}
                    >
                      {a.kind === "permissions" ? t("Look at them") : t("View")}
                    </Link>
                  )}
                </div>
              </li>
            ))}
            <PluginUpdateItems updates={plugins.updates} busy={plugins.busy} update={plugins.update} later={plugins.later} />
          </ul>
        </div>
      )}
      <PluginMerge merging={plugins.merging} onClose={plugins.closeMerge} />
    </div>
  );
}
