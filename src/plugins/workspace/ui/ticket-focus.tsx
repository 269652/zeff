"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { bookTicketTimeAction, saveTicketFocusAction, ticketFocusAction } from "../actions";
import type { Workbench } from "../ticket-workbench";
import { WS_CHANGED } from "./ChatPanel";
import { NextStep, StageRail, Timeline, useWorkbench } from "./ticket-workbench";

/** A value kept on this device (a ticket's ticks, notes, running timer) — gone in a private window, the page works without it. */
function useKept<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(initial);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) setV(JSON.parse(raw) as T);
    } catch {
      /* (no storage: starts empty) */
    }
  }, [key]);
  const set = (x: T) => {
    setV(x);
    try {
      localStorage.setItem(key, JSON.stringify(x));
    } catch {
      /* (no storage: kept for this visit only) */
    }
  };
  return [v, set];
}

type Saved = "idle" | "saving" | "saved" | "error";

/**
 * The ticket's notes and ticks, kept with it in Zeff (ticket-focus.ts): read once when it opens (not again while you type),
 * ticks saved at once, notes a moment after you stop typing. (What an earlier version kept in this browser only goes in once.)
 */
function useTicketFocus(id: string | null) {
  const t = useT();
  const [ready, setReady] = useState(false);
  const [notes, setNotesState] = useState("");
  const [ticks, setTicksState] = useState<string[]>([]);
  const [saved, setSaved] = useState<Saved>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);

  const save = async (patch: { notes?: string; ticks?: string[] }) => {
    if (!id) return;
    setSaved("saving");
    const r = await saveTicketFocusAction(id, patch);
    setSaved(r.ok ? "saved" : "error");
    if (!r.ok) toast(r.error ?? t("That didn't work."), { tone: "error" });
  };
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (pending.current !== null) {
      const n = pending.current;
      pending.current = null;
      void save({ notes: n });
    }
  };

  useEffect(() => {
    let gone = false;
    setReady(false);
    if (!id) return;
    void (async () => {
      const r = await ticketFocusAction(id);
      if (gone) return;
      if (!r.ok) return toast(r.error, { tone: "error" });
      let { notes: n, ticks: k } = r.focus;
      // (from this browser, once: an earlier version kept them here)
      try {
        const ln = localStorage.getItem(`zeff.focus.notes.${id}`);
        const lk = localStorage.getItem(`zeff.focus.ac.${id}`);
        if ((ln || lk) && !n && !k.length) {
          n = ln ? (JSON.parse(ln) as string) : "";
          k = lk ? (JSON.parse(lk) as string[]) : [];
          if (n || k.length) await saveTicketFocusAction(id, { notes: n, ticks: k });
        }
        if (ln || lk) {
        }
        localStorage.removeItem(`zeff.focus.notes.${id}`);
        localStorage.removeItem(`zeff.focus.ac.${id}`);
      } catch {
        /* (no storage: nothing to bring over) */
      }
      if (gone) return;
      setNotesState(n);
      setTicksState(k);
      setReady(true);
    })();
    return () => {
      gone = true;
    };
  }, [id]);
  // (leaving the page while notes wait to be saved: saved now)
  useEffect(() => () => flush(), [id]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    ready,
    saved,
    notes,
    ticks,
    setNotes: (v: string) => {
      setNotesState(v);
      pending.current = v;
      setSaved("saving");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, 700);
    },
    flushNotes: flush,
    setTicks: (v: string[]) => {
      setTicksState(v);
      void save({ ticks: v });
    },
  };
}

/**
 * One ticket, the whole screen: what to do now and what it has to fulfil in the wide middle, everything that happened beside it —
 * with a focus timer whose minutes go onto the ticket when you stop, ticks for its acceptance criteria and your own notes.
 */
export function TicketFocus({ rowId, back }: { rowId: number; back: string }) {
  const t = useT();
  const router = useRouter();
  const { wb, panel, error } = useWorkbench(rowId);
  const focus = useTicketFocus(wb ? (wb.key ?? `row:${rowId}`) : null);

  // Nothing else around it: the Workspace sidebar goes (html[data-focus], globals.css). The head's script does this only on a
  // page load — opened by the Focus button it is done here. (A layout effect: after the page left has taken its own away.)
  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-focus", "");
    return () => document.documentElement.removeAttribute("data-focus");
  }, []);

  useEffect(() => {
    if (wb) document.title = `${wb.key ? `${wb.key} · ` : ""}${wb.title}`;
  }, [wb]);
  // Esc: back to where you came from (not while typing).
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "Escape" || el?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      router.push(back);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [router, back]);

  if (error) return <p className="p-6 text-sm text-red-600">{error}</p>;
  if (!wb)
    return (
      <div className="mx-auto max-w-7xl space-y-4 p-6">
        <div className="h-10 w-2/3 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />
        <div className="h-64 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-900" />
      </div>
    );
  return (
    <div className="mx-auto w-full max-w-7xl px-4 pb-16 sm:px-6" data-ticket-focus>
      <TopBar wb={wb} rowId={rowId} back={back} />
      {wb.stages.length > 0 && (
        <div className="mt-4">
          <StageRail stages={wb.stages} working={panel?.worker?.busy ?? false} />
        </div>
      )}
      <div className="mt-6 grid gap-6 lg:grid-cols-12">
        <main className="min-w-0 space-y-6 lg:col-span-8">
          <NextStep wb={wb} panel={panel} rowId={rowId} onChanged={() => window.dispatchEvent(new Event(WS_CHANGED))} />
          {wb.criteria.length > 0 && <Criteria focus={focus} criteria={wb.criteria} />}
          {wb.description && <Section title={`📄 ${t("Description")}`}>
            <div className="max-w-prose text-[15px] leading-relaxed whitespace-pre-wrap text-zinc-800 [overflow-wrap:anywhere] dark:text-zinc-200">{wb.description}</div>
          </Section>}
          <Notes focus={focus} />
        </main>
        <aside className="min-w-0 lg:col-span-4">
          <div className="lg:sticky lg:top-20">
            <Timeline items={wb.timeline} booked={wb.booked} bookings={wb.bookings} tall />
          </div>
        </aside>
      </div>
      {!wb.key && !wb.job && <p className="mt-4 text-xs text-zinc-500">{t("No ticket key — the timeline shows this row's own history only.")}</p>}
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl bg-white p-5 ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300">{title}</h2>
        <span className="flex-1" />
        {aside}
      </div>
      {children}
    </section>
  );
}

/** The bar on top, staying while you scroll: back, which ticket, where it stands in Jira, the focus timer. */
function TopBar({ wb, rowId, back }: { wb: Workbench; rowId: number; back: string }) {
  const t = useT();
  const j = wb.jira;
  const chip = "rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300";
  return (
    <header className="sticky top-0 z-20 -mx-4 border-b border-zinc-200 bg-white/90 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6 dark:border-zinc-800 dark:bg-zinc-950/90">
      <div className="flex flex-wrap items-start gap-3">
        <Link href={back} className="btn btn-sm mt-1 shrink-0" title={t("Back (Esc)")}>
          ← {t("Back")}
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {wb.key && <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-xs font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900">{wb.key}</span>}
            {j?.type && <span className={chip}>{j.type}</span>}
            {j?.status && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300">Jira: {j.status}</span>}
            {j?.priority && <span className={chip}>⚑ {j.priority}</span>}
            {j?.assignee && <span className={chip}>👤 {j.assignee}</span>}
            {j?.sprint && <span className={chip}>🏃 {j.sprint}</span>}
            {wb.booked > 0 && (
              <span className={chip} title={t("Time booked on it")}>
                ⏱ {Math.floor(wb.booked / 60)}:{String(wb.booked % 60).padStart(2, "0")} h
              </span>
            )}
            {wb.job && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800 dark:bg-violet-950 dark:text-violet-300">🤖 {wb.job.board}</span>}
          </div>
          <h1 className="mt-1 text-xl leading-snug font-bold [overflow-wrap:anywhere] sm:text-2xl">{wb.title}</h1>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {wb.key && <FocusTimer ticket={wb.key} />}
          {j?.url && (
            <a href={j.url} target="_blank" rel="noreferrer" className="btn btn-sm">
              {t("Open in Jira")} ↗
            </a>
          )}
          <Link href={`/workspace/${rowId}`} className="btn btn-sm" title={t("Open as a page")}>
            📄
          </Link>
        </div>
      </div>
    </header>
  );
}

const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** Working on it, timed: start, pause, carry on (it keeps running when you leave the page) — stop: the minutes go onto the ticket, with a line what you did. */
function FocusTimer({ ticket }: { ticket: string }) {
  const t = useT();
  // (time gathered before + since when it runs now; null: paused)
  const [clock, setClock] = useKept<{ spent: number; since: number | null }>(`zeff.focus.timer.${ticket}`, { spent: 0, since: null });
  const [now, setNow] = useState(() => Date.now());
  const [booking, setBooking] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (clock.since === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [clock.since]);
  const elapsed = clock.spent + (clock.since !== null ? now - clock.since : 0);
  const minutes = Math.round(elapsed / 60000);
  const running = clock.since !== null;
  const pause = () => setClock({ spent: elapsed, since: null });
  const reset = () => {
    setClock({ spent: 0, since: null });
    setBooking(false);
    setNote("");
  };
  const book = async () => {
    if (minutes < 1) return toast(t("Less than a minute — nothing to book."), { tone: "error" });
    setBusy(true);
    const r = await bookTicketTimeAction(ticket, minutes, note.trim());
    setBusy(false);
    if (!r.ok) return toast(r.error, { tone: "error" });
    toast(t("{minutes} min on {ticket} — in {suggestion} ({hours} h)", { minutes, ticket, suggestion: r.suggestion, hours: r.hours }));
    reset();
    window.dispatchEvent(new Event(WS_CHANGED));
  };

  if (booking)
    return (
      <form
        className="flex items-center gap-1.5 rounded-full bg-emerald-50 py-1 pr-1 pl-3 ring-1 ring-emerald-200 dark:bg-emerald-950/40 dark:ring-emerald-900"
        onSubmit={(e) => {
          e.preventDefault();
          void book();
        }}
      >
        <span className="text-xs font-semibold text-emerald-800 tabular-nums dark:text-emerald-300">{minutes} min</span>
        <input autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("What did you do? (one line)")} aria-label={t("What did you do? (one line)")} className="w-44 bg-transparent text-xs outline-none sm:w-56" />
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy} aria-busy={busy || undefined}>
          {t("Book")}
        </button>
        <button type="button" className="btn btn-sm" onClick={() => setBooking(false)} title={t("Back to the timer")}>
          ↩
        </button>
      </form>
    );
  return (
    <div className={`flex items-center gap-1 rounded-full py-1 pr-1 pl-3 ring-1 ${running ? "bg-violet-50 ring-violet-300 dark:bg-violet-950/40 dark:ring-violet-800" : "bg-zinc-50 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800"}`}>
      {running && <span aria-hidden className="size-2 animate-pulse rounded-full bg-violet-500" />}
      <span className="min-w-[3.5rem] text-sm font-semibold tabular-nums" aria-live="off">
        {fmt(elapsed)}
      </span>
      {running ? (
        <button type="button" className="btn btn-sm" onClick={pause}>
          ⏸ {t("Pause")}
        </button>
      ) : (
        <button type="button" className="btn btn-sm" onClick={() => setClock({ spent: clock.spent, since: Date.now() })}>
          ▶ {elapsed > 0 ? t("Carry on") : t("Focus")}
        </button>
      )}
      {elapsed >= 60000 && (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            pause();
            setBooking(true);
          }}
          title={t("Stop and book the time on {ticket}", { ticket })}
        >
          ⏹ {t("Book")}
        </button>
      )}
      {elapsed > 0 && !running && (
        <button type="button" className="btn btn-sm" onClick={reset} title={t("Discard the time")}>
          ✕
        </button>
      )}
    </div>
  );
}

type Focus = ReturnType<typeof useTicketFocus>;

/** What it has to fulfil, to tick off while you work (kept with the ticket). */
function Criteria({ focus, criteria }: { focus: Focus; criteria: string[] }) {
  const t = useT();
  const done = focus.ticks;
  const n = criteria.filter((c) => done.includes(c)).length;
  const pct = Math.round((n / criteria.length) * 100);
  return (
    <Section
      title={`✅ ${t("Acceptance criteria")}`}
      aside={
        <span className="flex items-center gap-2 text-xs text-zinc-500">
          <span className="h-1.5 w-24 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
            <span className="block h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
          </span>
          {n}/{criteria.length}
        </span>
      }
    >
      <ol className="space-y-1">
        {criteria.map((c, i) => {
          const on = done.includes(c);
          return (
            <li key={i}>
              <label className={`flex gap-3 rounded-lg px-2 py-1.5 hover:bg-zinc-50 dark:hover:bg-zinc-900 ${focus.ready ? "cursor-pointer" : "opacity-60"} ${on ? "text-zinc-400 line-through" : ""}`}>
                <input
                  type="checkbox"
                  className="mt-1 size-4 shrink-0 accent-emerald-600"
                  checked={on}
                  disabled={!focus.ready}
                  // (a tick of a criterion no longer there stays — the criterion may come back)
                  onChange={() => focus.setTicks(on ? done.filter((x) => x !== c) : [...done, c])}
                />
                <span className="mt-0.5 shrink-0 text-xs font-semibold text-zinc-400 no-underline">AC{i + 1}</span>
                <span className="text-[15px] leading-relaxed [overflow-wrap:anywhere]">{c}</span>
              </label>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

/** Your own notes on the ticket while you work on it — kept with the ticket in Zeff, nothing goes to Jira. */
function Notes({ focus }: { focus: Focus }) {
  const t = useT();
  const text = focus.notes;
  const state =
    focus.saved === "saving" ? t("saving …") : focus.saved === "saved" ? `✓ ${t("saved")}` : focus.saved === "error" ? `⚠ ${t("not saved")}` : t("kept with the ticket");
  return (
    <Section title={`📝 ${t("My notes")}`} aside={<span className={`text-[11px] ${focus.saved === "error" ? "text-red-600" : "text-zinc-400"}`} aria-live="polite">{state}</span>}>
      <textarea
        value={text}
        disabled={!focus.ready}
        onChange={(e) => focus.setNotes(e.target.value)}
        onBlur={focus.flushNotes}
        placeholder={focus.ready ? t("Thoughts, open questions, what to test …") : t("Loading …")}
        aria-label={t("My notes")}
        rows={Math.min(16, Math.max(4, text.split("\n").length + 1))}
        className="w-full resize-y rounded-lg bg-zinc-50 p-3 font-mono text-sm leading-relaxed outline-none focus:ring-2 focus:ring-violet-300 disabled:opacity-60 dark:bg-zinc-900 dark:focus:ring-violet-800"
      />
    </Section>
  );
}
