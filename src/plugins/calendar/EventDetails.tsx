"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { useT } from "@/components/I18nProvider";
import { useOverlayFocus } from "@/components/Overlay";
import { useGrant } from "@/components/PluginFlags";
import { SOURCE_LABELS, type SeriesScope } from "@/lib/calendar/ir-shared";
import { describeRecurrence } from "@/lib/calendar/recurrence";
import type { T } from "@/lib/i18n/shared";
import { ScopeChoice } from "./EventEditor";
import { doneBrowserOpAction, removeTodoOpAction } from "@/plugins/todos/server-actions";
import { acceptProposalAction, acceptProposedEventAction, deleteEventAction, dismissProposalAction, respondEventAction, saveEventAction } from "./server-actions";
import { isProposal, shownTitle, whenText, type Item } from "./view-shared";
import { KnowPanel } from "@/plugins/know/ui/KnowPanel";
import { useDismiss } from "@/components/useDismiss";

type Result = { ok: boolean; message?: string; error?: string } | null;

/** Your answer to an invitation, in the language of `t`. */
const responses = (t: T): Record<string, string> => ({
  accepted: t("Accepted"),
  declined: t("Declined"),
  tentativelyAccepted: t("Tentative"),
  notResponded: t("Not responded"),
  organizer: t("Organizer"),
});
/** How an appointment shows your time (other than busy), in the language of `t` — unknown ones as they come. */
const showAsText = (t: T, v: string): string =>
  ({ free: t("free"), tentative: t("tentative"), oof: t("away"), workingElsewhere: t("working elsewhere") })[v] ?? v;

/**
 * An appointment opened (a click): beside it, what it is — when, how it repeats, its calendar,
 * place, notes, who's invited — and what to do: edit or delete (Zeff's own), open it in Google or
 * Outlook, go to the todo it's for.
 */
export function EventDetails({ item, anchor, onClose, onEdit, onDone }: { item: Item; anchor: DOMRect | null; onClose: () => void; onEdit: () => void; onDone: (r: Result, undo?: () => unknown) => void }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  // Opened by a click on its event: the focus goes in (Tab stays in it) and back to the event when it closes.
  useOverlayFocus(box, true);
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const e = item.event;
  const series = !!(e && e.occurrence);
  // Google's: changed through its API (a calendar you may write to) — answered when it's an invitation; never deleted from here.
  const google = item.calendar?.source === "google";
  const gcalWrite = useGrant("gcal-write");
  const invitation = google && !!item.calendar?.writable && !!e?.response && e.response !== "organizer";

  // Beside the appointment where there's room (right, else left), inside the window — a phone: at the bottom.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (!anchor || vw < 640) {
      Object.assign(el.style, { left: "", top: "", right: "", bottom: "" });
      return;
    }
    let left = anchor.right + 8;
    if (left + w > vw - 8) left = anchor.left - w - 8;
    if (left < 8) left = Math.min(Math.max(8, anchor.left), vw - w - 8);
    const top = Math.min(Math.max(8, anchor.top), vh - h - 8);
    Object.assign(el.style, { left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
  }, [anchor, item, asking]);

  useDismiss(box, true, onClose, { event: "pointerdown", defer: true });

  // A todo's proposed appointment: accepted (entered in Zeff's calendar — or Google's / Outlook's form
  // opened, filled in, and noted on the todo) or dismissed; only that action of the todo.
  const p = item.proposed;
  // Google Calendar's, with its write access: entered there through the API on this click (no form to open).
  const viaApi = !!p && p.type === "gcal-event" && gcalWrite;
  const accept = () => {
    if (!p) return;
    if (p.href && !viaApi) window.open(p.href, "_blank", "noopener,noreferrer");
    start(async () => onDone(p.href && !viaApi ? await doneBrowserOpAction(p.todoId, p.index) : await acceptProposedEventAction(p.todoId, p.index, p.title)));
  };
  const respond = (answer: "accepted" | "tentative" | "declined") => e && start(async () => onDone(await respondEventAction(e.id, answer)));
  const dismiss = () => p && start(async () => onDone(await removeTodoOpAction(p.todoId, p.index)));
  // A calendar's proposed appointment (the day plan's block, an assistant's plan): kept in its calendar, or away.
  const proposal = !!e?.proposed;
  const keep = () => e && start(async () => onDone(await acceptProposalAction(e.id)));
  const drop = () => e && start(async () => onDone(await dismissProposalAction(e.id)));

  const remove = (scope?: SeriesScope) =>
    start(async () =>
      onDone(
        await deleteEventAction(e!.id, series && scope ? { occurrence: e!.occurrence!, scope } : undefined),
        // Undo of a single event: entered again (a series is not).
        series ? undefined : () => saveEventAction({ calendarId: e!.calendarId, title: e!.title, start: item.start, end: item.end, allDay: e!.allDay, location: e!.location, description: e!.description, recurrence: e!.recurrence }),
      ),
    );

  return (
    <div
      ref={box}
      role="dialog"
      aria-label={item.title}
      className="card fixed right-2 bottom-2 left-2 z-40 w-auto space-y-2 p-4 text-sm shadow-xl sm:left-auto sm:w-[22rem]"
    >
      <span role="status" className="sr-only">
        {pending ? t("Saving…") : ""}
      </span>
      {asking ? (
        <ScopeChoice title={t("Delete recurring event")} pending={pending} onCancel={() => setAsking(false)} onPick={remove} />
      ) : (
        <>
          <div className="flex items-start gap-2">
            <span className={`mt-1.5 size-3 shrink-0 rounded ${isProposal(item) ? "border-2 border-dashed" : ""}`} style={isProposal(item) ? { borderColor: item.color } : { background: item.color }} />
            <div className="min-w-0 flex-1">
              <p className="text-base leading-snug font-semibold break-words">{shownTitle(item, t)}</p>
              <p className="text-zinc-600 dark:text-zinc-300">{whenText(item, t)}</p>
              {e?.recurrence && <p className="text-xs text-zinc-500">↻ {describeRecurrence(e.recurrence, e.start, t)}</p>}
            </div>
            <div className="flex shrink-0 gap-0.5">
              {item.editable && !item.proposed && (
                <button type="button" className="icon-btn" onClick={onEdit} aria-label={t("Edit")} title={t("Edit (E)")}>
                  ✎
                </button>
              )}
              {item.editable && !item.proposed && (!google || proposal) && (
                <button type="button" className="icon-btn" disabled={pending} aria-busy={!!pending || undefined} onClick={() => (series ? setAsking(true) : remove())} aria-label={t("Delete")} title={t("Delete")}>
                  🗑
                </button>
              )}
              <button type="button" className="icon-btn" onClick={onClose} aria-label={t("Close")}>
                ×
              </button>
            </div>
          </div>
          {item.calendar && (
            <p className="flex items-center gap-2 text-xs text-zinc-500">
              <span className="size-2 rounded-full" style={{ background: item.calendar.color }} />
              {item.calendar.name} · {SOURCE_LABELS[item.calendar.source]}
              {e?.showAs && e.showAs !== "busy" ? ` · ${showAsText(t, e.showAs)}` : ""}
              {e?.response && responses(t)[e.response] ? ` · ${responses(t)[e.response]}` : ""}
            </p>
          )}
          {e?.location && <p>📍 {e.location}</p>}
          {e?.online && <p className="text-xs text-zinc-500">{t("Online meeting")}</p>}
          {e?.organizer && <p className="text-xs text-zinc-500">{t("Organiser: {name}", { name: e.organizer })}</p>}
          {e && e.attendees.length > 0 && <p className="text-xs text-zinc-500">{t("Guests: {names}", { names: `${e.attendees.slice(0, 8).join(", ")}${e.attendees.length > 8 ? ` +${e.attendees.length - 8}` : ""}` })}</p>}
          {e?.description && <p className="max-h-40 overflow-y-auto whitespace-pre-line text-zinc-600 dark:text-zinc-300">{e.description}</p>}
          {/* What you should know before it (the know plugin): the people in it, what is open with them — nothing while off or empty. */}
          {e && !item.proposed && (e.attendees.length > 0 || e.organizer) && (
            <div className="max-h-72 overflow-y-auto">
              <KnowPanel key={`${e.id}:${e.occurrence ?? ""}`} event={e.id} occurrence={e.occurrence ?? undefined} title={t("Before the meeting")} compact />
            </div>
          )}
          {item.proposed && (
            <p className="text-xs text-zinc-500">
              {t("Proposed for")}{" "}
              <Link href={`/t/${item.proposed.todoId}`} className="text-indigo-600 hover:underline dark:text-indigo-400">
                {item.proposed.todoRef}
              </Link>{" "}
              {t("“{text}” — in {target}.", { text: item.proposed.todoText, target: item.proposed.target })}
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {proposal && (
              <>
                <button type="button" className="btn btn-primary btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={keep} title={t("Keeps it in {calendar} as an appointment", { calendar: item.calendar?.name ?? "" })}>
                  {pending ? "…" : t("Accept")}
                </button>
                <button type="button" className="btn btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={drop} title={t("Takes the proposal out of the calendar")}>
                  {t("Dismiss")}
                </button>
              </>
            )}
            {p && (
              <>
                <button type="button" className="btn btn-primary btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={accept} title={p.href && !viaApi ? t("Opens {target}'s form, filled in — save it there; it's noted on {ref}", { target: p.target, ref: p.todoRef }) : t("Enters it in {target} now", { target: p.target })}>
                  {pending ? "…" : p.href && !viaApi ? t("Accept — open in {target} ↗", { target: p.target }) : t("Accept")}
                </button>
                <button type="button" className="btn btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={dismiss} title={t("Takes the proposal off {ref}", { ref: p.todoRef })}>
                  {t("Dismiss")}
                </button>
              </>
            )}
            {e?.todoId && (
              <Link href={`/t/${e.todoId}`} className="btn btn-sm">
                {t("Open todo")}
              </Link>
            )}
            {e?.url && (
              <a href={e.url} target="_blank" rel="noreferrer" className="btn btn-sm">
                {item.calendar ? t("Open in {source} ↗", { source: SOURCE_LABELS[item.calendar.source] }) : t("Open in source ↗")}
              </a>
            )}
            {invitation && (
              <span className="flex flex-wrap gap-1.5" role="group" aria-label={t("Your answer")}>
                {(
                  [
                    ["accepted", t("Accept"), "accepted"],
                    ["tentative", t("Maybe"), "tentativelyAccepted"],
                    ["declined", t("Decline"), "declined"],
                  ] as const
                ).map(([answer, label, shown]) => (
                  <button key={answer} type="button" className={`btn btn-sm ${e?.response === shown ? "btn-primary" : ""}`} aria-pressed={e?.response === shown} disabled={pending} aria-busy={!!pending || undefined} onClick={() => respond(answer)} title={t("Answers the invitation in Google Calendar — the organiser is told")}>
                    {label}
                  </button>
                ))}
              </span>
            )}
            {!item.editable && !item.proposed && !invitation && item.calendar && <p className="text-xs text-zinc-600 dark:text-zinc-400">{t("Read-only here — change it in {source}.", { source: SOURCE_LABELS[item.calendar.source] })}</p>}
            {item.editable && google && !item.proposed && !proposal && <p className="text-xs text-zinc-500">{t("Zeff never deletes Google events — delete it in Google Calendar.")}</p>}
          </div>
        </>
      )}
    </div>
  );
}
