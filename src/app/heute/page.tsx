import { SourceHealthLine } from "@/components/SourceHealthLine";
import { EmptyState } from "@/components/EmptyState";
import type { Metadata } from "next";
import { t } from "@/lib/i18n/server";
import Link from "next/link";
import { getPref } from "@/lib/prefs";
import { connection } from "next/server";
import { dueText } from "@/lib/todos/due-shared";
import { PluginNotInstalled } from "@/components/PluginNotInstalled";
import { formatHours, formatLongDay, roundQuarter } from "@/lib/format";
import { dayFrame, dayProgress, freeWindows, phaseOf, workSpan, type DayPhase } from "@/lib/heute-day";
import { DayTimeline } from "./DayTimeline";
import { DayPlan } from "./DayPlan";
import { TodayTodo } from "./TodayTodo";
import { dayOf } from "@/lib/calendar/ir-shared";
import type { TodayAppointment } from "@/lib/heute-today";
import { MeetingSoon } from "@/plugins/know/ui/MeetingSoon";
import type { TodoView } from "@/lib/todos/shared";
import { promiseKeptFormAction, remindedFormAction } from "@/plugins/people/server-actions";
import { LOOP_VIEWS, type LoopView } from "@/plugins/loops/shared";
import { LoopsList } from "@/plugins/loops/ui/LoopsList";
import { reviewItems } from "@/lib/review";
import { ReviewList } from "@/app/review/ReviewList";
import { TodayNoteLink } from "./TodayNoteLink";
import { TodayMetrics } from "./TodayMetrics";
import { TodayDayLists } from "./TodayDayLists";
import { peopleHome, personHref } from "@/plugins/workspace/people-database";
import { inDaysText, upcomingTitle } from "@/plugins/people/shared";
import { isInstalled } from "@/plugins/state";
import { hostCandidates, HOST_SLOTS } from "@/rsi/slots";
import { AdaptiveBox } from "@/plugins/workspace/ui/adaptive-box";
import { BlockSeedProvider } from "@/plugins/workspace/ui/block-seed";
import { PageBlock } from "@/plugins/workspace/ui/page-block";
import { RepairsOnTrial } from "@/components/problems/RepairsOnTrial";

export async function generateMetadata(): Promise<Metadata> {
  return { title: t("Today") };
}

const ago = (iso: string, now: number) => {
  const d = Math.floor((now - new Date(iso).getTime()) / 864e5);
  return d <= 0 ? t("today") : d === 1 ? t("since yesterday") : t("for {n} days", { n: d });
};

/** Everything the page shows, gathered (outside the render: the clock is read here). */
async function heuteData() {
  const now = Date.now();
  const { listTodos } = await import("@/lib/todos/store");
  const { latestRun } = await import("@/lib/runs/store");
  const run = latestRun();
  const open = listTodos({ status: "open" });
  const mine = open.filter((x) => x.owner === "me" && !x.byWorker);
  const asking = open.filter((x) => x.needsInput);
  // Workers and agents report these done: yours to look at and close.
  const reportedDone = open.filter((x) => x.workerDone && !x.needsInput);
  // Waiting on others for three days or more: time to ask again.
  const waiting = open.filter((x) => x.owner === "other" && now - new Date(x.createdAt).getTime() >= 3 * 864e5).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  // The parts below don't need each other: gathered at once (each fails or keeps going as it did one after the other).
  const [{ day, meetings, appointments }, unanswered, hours, problems, sourceIssues, reminders, loopNudges, weeks] = await Promise.all([
    // What matters today: appointments (with whom to prepare), what is due, promises, what is new (lib/heute-today.ts).
    (async () => {
      const { todayData } = await import("@/lib/heute-today");
      const day = await todayData(new Date(now));
      // Today's meetings for the timeline: the Calendar's (Outlook's synced into it), else Outlook's calendar inbox.
      let meetings: { subject: string; start: string; end: string; online: boolean }[] = [];
      if (isInstalled("calendar")) {
        meetings = day.appointments.filter((a) => !a.tomorrow && !a.allDay && !a.proposed).map((a) => ({ subject: a.title || t("(no title)"), start: a.start, end: a.end, online: a.online }));
      } else if (isInstalled("outlook-calendar")) {
        const { readInbox } = await import("@/lib/calendar/inbox");
        meetings = readInbox()
          .filter((e) => !e.isCancelled && !e.isAllDay && e.start.dateTime.slice(0, 10) === iso && e.showAs !== "free")
          .map((e) => ({ subject: e.subject ?? t("(no title)"), start: e.start.dateTime, end: e.end.dateTime, online: !!e.isOnlineMeeting }))
          .sort((a, b) => a.start.localeCompare(b.start));
      }
      const appointments: TodayAppointment[] = isInstalled("calendar")
        ? day.appointments
        : meetings.filter((m) => Date.parse(m.end) > now).map((m, i) => ({ id: -i - 1, title: m.subject, start: m.start.slice(0, 16), end: m.end.slice(0, 16), allDay: false, location: "", online: m.online, tomorrow: false, people: [], href: "/calendar" }));
      return { day, meetings, appointments };
    })(),

    // Messages waiting for your answer: a chat whose last message (this week) isn't yours.
    (async () => {
      const unanswered: { key: string; who: string; text: string; at: string; since: string; count: number; href: string; source: string }[] = [];
      if (isInstalled("whatsapp")) {
        // One line per chat, while the last word isn't yours; a group only when something in it is to you.
        const { whatsappChatsWaiting } = await import("@/lib/mail/store");
        for (const c of whatsappChatsWaiting(7, now))
          unanswered.push({ key: c.key, who: c.who, text: c.text, at: c.lastAt, since: c.since, count: c.count, href: `/mail?${new URLSearchParams({ channel: "whatsapp", open: c.convId })}`, source: "WhatsApp" });
      }
      if (isInstalled("signal")) {
        const { chatsWaiting } = await import("@/lib/mail/store");
        for (const c of chatsWaiting("Signal", 7, now))
          unanswered.push({ key: c.key, who: c.who, text: c.text, at: c.lastAt, since: c.since, count: c.count, href: `/mail?${new URLSearchParams({ channel: "signal", open: c.convId })}`, source: "Signal" });
      }
      if (isInstalled("teams")) {
        // One line per chat (not per message), and only while the last word isn't yours.
        const { teamsChatsWaiting } = await import("@/lib/teams/store");
        for (const c of teamsChatsWaiting(3, now)) unanswered.push({ key: c.key, who: c.who, text: c.text, at: c.lastAt, since: c.since, count: c.count, href: c.link || "/mail?channel=teams", source: "Teams" });
      }
      return unanswered.sort((a, b) => b.at.localeCompare(a.at));
    })(),

    // Today's hours against the target, and suggestions waiting.
    (async (): Promise<{ booked: number; target: number; suggestions: number } | null> => {
      if (!isInstalled("zeiterfassung")) return null;
      const [{ listEntries }, { getDayTargets }, { openSuggestionTotals }] = await Promise.all([import("@/lib/entries"), import("@/lib/schedule"), import("@/lib/work/suggestions")]);
      return {
        booked: listEntries({ from: iso, to: iso }).reduce((s, e) => s + e.hours, 0),
        target: getDayTargets([today])[0]?.target ?? 0,
        suggestions: openSuggestionTotals(iso, iso).count,
      };
    })(),

    // Syncs that keep failing — a driver whose page changed, a sign-in that ran out.
    (async () => {
      const [{ syncOverview }, { syncProblems }] = await Promise.all([import("@/lib/sync/registry"), import("@/lib/sync/health")]);
      return syncProblems(syncOverview().steps, now);
    })(),

    // Sources that aren't well though their runs may say ok — silent, not running, their app changed (the failing ones are above).
    (async (): Promise<import("@/components/SourceHealthLine").SourceIssue[]> => {
      try {
        const [{ sourceHealth }, { healthLabel, healthReason }] = await Promise.all([import("@/lib/sync/source-health"), import("@/lib/sync/source-health-shared")]);
        // (what was known last, at once — the page waits for no source's check: that reads every source's items)
        return (await sourceHealth({ stale: true })).flatMap((h) =>
          h.state === "stale" || h.state === "silent" || h.state === "drift" ? [{ key: h.key, label: h.label, href: h.href, state: h.state, word: healthLabel(t, h.state), reason: healthReason(t, h) }] : [],
        );
      } catch (e) {
        console.error("[heute] source health", e);
        return [];
      }
    })(),

    // Birthdays and other dates of your people, inside their reminder (Personen plugin).
    (async (): Promise<import("@/plugins/people/shared").Upcoming[]> => {
      if (!isInstalled("people")) return [];
      const { upcoming } = await import("@/plugins/people/store");
      return upcoming({ withinReminder: true });
    })(),

    // The open loops past their day (or open a week): a gentle nudge — at most a few, yours first, not those put off (Open loops plugin).
    (async (): Promise<{ loops: { ref: string; who: string; personId: number | null; text: string; due: string; at: string; mine: boolean }[]; total: number } | null> => {
      if (!isInstalled("loops")) return null;
      try {
        const [{ nudges }, { NUDGE_CAP }] = await Promise.all([import("@/plugins/loops/query"), import("@/plugins/loops/shared")]);
        const n = nudges(NUDGE_CAP, new Date(now));
        return { loops: n.loops.map((l) => ({ ref: l.ref, who: l.who, personId: l.personId, text: l.text, due: l.due, at: l.at, mine: l.direction === "mine" })), total: n.total };
      } catch (e) {
        console.error("[heute] open loops", e);
        return null;
      }
    })(),

    // Weeks to close: this one on its last working day, last week until Wednesday — while steps are left.
    (async () => {
      const weeks: { key: string; title: string; open: number; href: string }[] = [];
      if (!isInstalled("zeiterfassung")) return weeks;
      const [{ currentWeek, shiftWeek }, { weekClose }] = await Promise.all([import("@/lib/week"), import("@/lib/week-close")]);
      const thisWeek = currentWeek();
      const candidates = today.getDay() >= 1 && today.getDay() <= 3 ? [{ w: shiftWeek(thisWeek, -1), last: true }] : [];
      candidates.push({ w: thisWeek, last: false });
      // Both weeks at once, kept in their order.
      const closes = await Promise.all(candidates.map(({ w }) => weekClose(w, today)));
      candidates.forEach(({ w, last }, k) => {
        const c = closes[k];
        const title = last ? t("Close last week (W{n})", { n: w.week }) : t("Close the week (W{n})", { n: w.week });
        if (c.over && !c.done) weeks.push({ key: w.key, title, open: c.items.filter((i) => i.state !== "ok").length, href: `/?week=${w.key}` });
      });
      return weeks;
    })(),
  ]);

  // What's next, across all of it — ranked.
  const { nextUp } = await import("@/lib/heute-next");
  const { upcomingTitle } = await import("@/plugins/people/shared");
  const next = nextUp({
    now,
    asking,
    mine,
    meetings,
    unanswered,
    dates: reminders.map((r) => ({ key: `${r.date.id}:${r.on}`, title: upcomingTitle(r, t), inDays: r.inDays, href: personHref(r.person.id) })),
    hours,
    weeks,
    t,
  });

  return { run, asking, reportedDone, waiting, meetings, appointments, day, unanswered, hours, problems, sourceIssues, reminders, loopNudges, next, today, now };
}

const NEXT_TONE: Record<import("@/lib/heute-next").NextTone, string> = {
  red: "font-medium text-red-600 dark:text-red-400",
  amber: "text-amber-600 dark:text-amber-400",
  indigo: "text-indigo-600 dark:text-indigo-400",
  zinc: "text-zinc-500",
};

/** The colour rail of the focus ("Start here"). */
const NEXT_RAIL: Record<import("@/lib/heute-next").NextTone, string> = {
  red: "border-l-red-500",
  amber: "border-l-amber-400",
  indigo: "border-l-indigo-500",
  zinc: "border-l-zinc-300 dark:border-l-zinc-600",
};

const problemLabels = (): Record<"login" | "chrome" | "broken", string> => ({
  login: t("Sign-in needed"),
  chrome: t("automation Chrome isn't running"),
  broken: t("failing"),
});

const greeting = (p: DayPhase) => (p === "morning" ? t("Good morning") : p === "day" ? t("Good day") : p === "evening" ? t("Good evening") : t("Working late?"));

const hoursText = (ms: number) => `${formatHours(roundQuarter(ms / 3600e3))} h`;

/** A light box, as the workspace's widgets: a border, no shadow. */
const BOX = "rounded-xl border border-zinc-200 dark:border-zinc-800";

/** Two rings: the outer one is the working day passing, the inner one the hours booked against the target. */
function DayRing({ booked, target, progress, label }: { booked: number; target: number; progress: number; label: string }) {
  const ring = (r: number, frac: number, cls: string) => {
    const c = 2 * Math.PI * r;
    return <circle cx="60" cy="60" r={r} fill="none" strokeWidth="7" strokeLinecap="round" className={cls} strokeDasharray={`${c * Math.min(1, Math.max(0, frac))} ${c}`} transform="rotate(-90 60 60)" />;
  };
  const track = (r: number) => <circle cx="60" cy="60" r={r} fill="none" strokeWidth="7" className="stroke-black/10 dark:stroke-white/15" />;
  const done = target > 0 && booked >= target - 0.01;
  return (
    <div className="relative size-28 shrink-0" role="img" aria-label={label}>
      <svg viewBox="0 0 120 120" className="size-full">
        {track(54)}
        {ring(54, progress, "stroke-zinc-400 dark:stroke-zinc-500")}
        {track(41)}
        {ring(41, target ? booked / target : 0, done ? "stroke-emerald-500" : "stroke-indigo-500")}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-xl leading-none font-semibold tabular-nums">{formatHours(booked)}</span>
        <span className="mt-0.5 text-xs text-zinc-500 tabular-nums">{t("of {target} h", { target: formatHours(target) })}</span>
      </div>
    </div>
  );
}

/** One part of the day: a heading, its list — shown only when it has something (the caller decides). */
function Section({ id, title, count, href, children }: { id: string; title: string; count?: number; href?: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className={`${BOX} scroll-mt-4 p-4`}>
      <h2 id={`${id}-h`} className="mb-2 flex items-baseline justify-between gap-2 text-sm font-semibold text-zinc-500 uppercase">
        <span>
          {title}
          {count !== undefined && <span className="ml-1.5 rounded-full bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500 tabular-nums dark:bg-zinc-800">{count}</span>}
        </span>
        {href && (
          <Link href={href} className="text-xs font-normal tracking-normal text-indigo-600 normal-case hover:underline dark:text-indigo-400">
            {t("all →")}
          </Link>
        )}
      </h2>
      {children}
    </section>
  );
}

const SUB = "mt-3 mb-1 text-xs font-medium text-zinc-500 first:mt-0";
const LINK_BUTTON = "text-xs text-zinc-400 hover:text-zinc-700 hover:underline dark:hover:text-zinc-200";

/**
 * Heute: what matters today, on one page, in this order — each part only when it has something, each line done in place:
 * the appointments of today and tomorrow morning (whom to prepare for), the todos due and overdue (ticked or dismissed here),
 * the promises due, who waits on you and whom you wait on, what is new since yesterday, and "✨ Plan my day" (the AI's time
 * blocks for the todos around the appointments, applied as suggestions into the day's plan calendar). Above it the greeting with
 * the one thing to start with; below it what else asks for you (agents, workers, reminders), the review queue (#review) and the
 * open loops (#loops).
 */
export default async function HeutePage({ searchParams }: { searchParams: Promise<{ loops?: string }> }) {
  await connection();
  if (!isInstalled("todos")) return <PluginNotInstalled id="todos" />;
  const sp = await searchParams;
  // The review queue and the open loops are parts of Today (/review and /loops lead here).
  const [review, { run, asking, reportedDone, waiting, meetings, appointments, day, unanswered, hours, problems, sourceIssues, reminders, loopNudges, next, today, now }, cards] = await Promise.all([reviewItems(), heuteData(), hostCandidates(HOST_SLOTS.today)]);

  const problem = problemLabels();
  const phase = phaseOf(now);
  const work = workSpan(now);
  const windows = freeWindows(meetings, now, work);
  const [focus] = next;
  const todayIso = dayOf(new Date(now));
  const planAvailable = isInstalled("llm") && isInstalled("calendar") && day.due.length > 0;
  const nothing = !appointments.length && !day.due.length && !day.promises.length && !unanswered.length && !waiting.length && !day.learned.length && !day.news?.count;

  const todo = (td: TodoView, extra?: React.ReactNode) => (
    <li key={td.id} className="flex items-baseline gap-2 text-sm">
      <Link href={`/t/${td.id}`} className="font-mono text-xs text-zinc-400 hover:underline">
        {td.ref}
      </Link>
      <span className="min-w-0 flex-1">{td.text}</span>
      {extra}
    </li>
  );
  const when = (a: TodayAppointment) => (a.allDay ? t("all day") : `${a.start.slice(11, 16)}–${a.end.slice(11, 16)}`);
  const todayAppts = appointments.filter((a) => !a.tomorrow);
  const tomorrowAppts = appointments.filter((a) => a.tomorrow);
  const apptList = (list: TodayAppointment[]) => (
    <ul className="space-y-1.5">
      {list.map((a) => (
        <li key={`${a.id}:${a.start}`} className="text-sm">
          <div className="flex items-baseline gap-2">
            <span className="w-24 shrink-0 font-mono text-xs text-zinc-500 tabular-nums">{when(a)}</span>
            <Link href={a.href} className={`min-w-0 flex-1 hover:underline ${a.proposed ? "rounded border border-dashed border-zinc-400 px-1 text-zinc-600 dark:text-zinc-300" : ""}`}>
              {a.proposed ? t("Proposed: {title}", { title: a.title || t("(no title)") }) : a.title || t("(no title)")}
              {a.location && <span className="ml-1.5 text-xs text-zinc-500">· {a.location}</span>}
            </Link>
          </div>
          {a.people.length > 0 && (
            <p className="ml-26 text-xs text-indigo-700 dark:text-indigo-300">
              {t("Prepare:")}{" "}
              {a.people.map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ", "}
                  <Link href={personHref(p.id)} className="hover:underline">
                    {p.name}
                  </Link>
                </span>
              ))}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
  const promiseList = (list: typeof day.promises) => (
    <ul className="space-y-1.5">
      {list.map((c) => (
        <li key={c.id} className="flex items-baseline gap-2 text-sm">
          <Link href={personHref(c.personId)} className="min-w-0 flex-1 hover:underline">
            {c.personName}: {c.text}
          </Link>
          <span className={`shrink-0 text-xs ${c.overdue ? "text-red-600 dark:text-red-400" : "text-amber-700 dark:text-amber-400"}`}>{dueText(c.due, t)}</span>
          <form action={promiseKeptFormAction} className="shrink-0">
            <input type="hidden" name="claimId" value={c.id} />
            <button className={LINK_BUTTON} aria-label={t("Kept: {text}", { text: c.text })}>
              {t("Kept")}
            </button>
          </form>
        </li>
      ))}
    </ul>
  );
  const myPromises = day.promises.filter((c) => c.mine);
  const theirPromises = day.promises.filter((c) => !c.mine);

  return (
    <div className="page">
      <div className="page-aside">
        <h1 className="text-lg font-semibold">{t("Today")}</h1>
        <p className="text-sm text-zinc-500">{formatLongDay(today)}</p>
        {/* Until it was opened once: the first look — what Zeff found in the last 30 days (lib/first-look.ts). */}
        {!getPref<string | null>("firstLook.seenAt", null) && (
          <Link href="/first-look" className="block rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/40 dark:hover:bg-indigo-950">
            <span className="font-medium">✨ {t("Your first look")}</span>
            <span className="block text-zinc-600 dark:text-zinc-300">{t("What Zeff found in your last 30 days — forgotten promises, what falls due, unbooked time.")}</span>
          </Link>
        )}
        {/* What plugins put here for you — the adaptive slot today.cards (docs/adaptive-slots.md): a block of their package each (contributes.slotItems,
            todayCards as before), arranged by your pins, what you closed and what you use: the agents board and how a ticket gets there, for someone new. */}
        {cards.length > 0 && (
          <BlockSeedProvider blocks={(await import("@/plugins/workspace/block-store")).listBlocks()}>
            <AdaptiveBox
              name={HOST_SLOTS.today}
              layout="stack"
              max={cards.length}
              items={cards.map((c) => ({ id: c.id, weight: c.weight, why: c.why, from: c.plugin, body: <PageBlock block={c.block} params={{}} pageId={0} /> }))}
            />
          </BlockSeedProvider>
        )}
        {/* What Zeff repaired by itself, on trial (src/rsi/auto-fix.ts): Keep or Roll back. */}
        {isInstalled("workspace") && (
          <RepairsOnTrial items={(await import("@/rsi/auto-fix")).repairsOnTrial().map((p) => ({ id: p.id, title: p.title, at: p.fix?.at ?? p.lastAt, reply: (p.fix?.reply ?? "").slice(0, 300) }))} />
        )}
        {isInstalled("workspace") && <TodayNoteLink />}
        {hours && (
          <Link href="/feierabend" className="block text-xs text-indigo-600 hover:underline dark:text-indigo-400">
            {hours.suggestions
              ? hours.suggestions === 1
                ? t("1 suggestion from today — book the day →")
                : t("{n} suggestions from today — book the day →", { n: hours.suggestions })
              : t("Book the day (End of day) →")}
          </Link>
        )}
      </div>

      {problems.length > 0 && (
        <section className="rounded-xl border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/40">
          <h2 className="mb-1.5 text-xs font-semibold text-red-700 uppercase dark:text-red-300">
            {t("Syncs with problems")} <span className="tabular-nums">{problems.length}</span>
          </h2>
          <ul className="space-y-1">
            {problems.map((p) => (
              <li key={p.key} className="text-sm">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <Link href={p.kind === "login" ? "/settings/connections#sign-ins" : p.href} className="shrink-0 font-medium hover:underline">
                    {p.label}
                  </Link>
                  <span className="min-w-0 flex-1 text-red-700 dark:text-red-300">{problem[p.kind]}</span>
                  <span className="shrink-0 text-xs text-red-700 dark:text-red-300">
                    {p.failures}× · {ago(p.since, now)}
                  </span>
                </div>
                {p.message && (
                  <p className="truncate text-xs text-red-700 dark:text-red-300" title={p.message}>
                    {p.message}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <SourceHealthLine issues={sourceIssues} />

      {/* The greeting: the one thing to start with, the briefing's lede, the hours against the target and the working day passing. */}
      <section aria-label={greeting(phase)} className={`${BOX} flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between`}>
        <div className="min-w-0 space-y-2">
          <p className="text-2xl font-semibold tracking-tight">{greeting(phase)}</p>
          {focus ? (
            <a href={focus.href || undefined} {...(focus.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})} className={`group block max-w-xl border-l-4 pl-3 ${NEXT_RAIL[focus.tone]}`}>
              <span className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">{t("Start here")}</span>
              <span className="block font-medium group-hover:underline">{focus.title}</span>
              <span className={`text-xs ${NEXT_TONE[focus.tone]}`}>{focus.detail}</span>
            </a>
          ) : (
            <p className="max-w-xl text-zinc-500">{t("Nothing pressing. A clear day — use it.")}</p>
          )}
          {run?.result?.lede && (
            <p className="max-w-xl text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
              {run.result.lede}
              <Link href="/todos" className="ml-2 text-xs whitespace-nowrap text-indigo-600 hover:underline dark:text-indigo-400">
                {t("To the briefing →")}
              </Link>
            </p>
          )}
        </div>
        {hours && <DayRing booked={hours.booked} target={hours.target} progress={dayProgress(now, work)} label={t("Hours today")} />}
      </section>

      {/* The Kennzahlen you put on Today (Workspace → Metrics: "Show on Today"). */}
      <TodayMetrics />

      {/* The day lists (medicines, a routine): how far each is today, what is open ticked here. */}
      <TodayDayLists />

      {/* A meeting about to start: what you should know before it (the know plugin). */}
      <MeetingSoon now={now} />

      {nothing && <EmptyState faint>{t("Nothing due, promised or waiting today.")}</EmptyState>}

      {/* 1. Appointments today and tomorrow morning — with whom (prepare). */}
      {appointments.length > 0 && (
        <Section id="appointments" title={t("Appointments")} count={appointments.length} href={isInstalled("calendar") ? `/kalender?v=day&d=${todayIso}` : isInstalled("outlook-calendar") ? "/calendar" : undefined}>
          {todayAppts.length > 0 && apptList(todayAppts)}
          {tomorrowAppts.length > 0 && (
            <>
              <h3 className={SUB}>{t("Tomorrow morning")}</h3>
              {apptList(tomorrowAppts)}
            </>
          )}
          {meetings.length > 0 && (
            <div className="mt-3">
              <DayTimeline
                frame={dayFrame(now, meetings)}
                meetings={meetings.map((m) => ({ subject: m.subject, start: Date.parse(m.start), end: Date.parse(m.end), online: m.online }))}
                windows={windows.map((w) => ({ ...w, text: hoursText(w.to - w.from) }))}
                initialNow={now}
                labels={{ now: t("now"), online: t("online") }}
              />
            </div>
          )}
        </Section>
      )}

      {/* 2. Due and overdue: yours, ticked or dismissed here. */}
      {day.due.length > 0 && (
        <Section id="due" title={t("Due and overdue")} count={day.due.length} href="/todos">
          <ul className="space-y-1.5">
            {day.due.map((x) => (
              <TodayTodo key={x.id} id={x.id} todoRef={x.ref} text={x.text} when={dueText(x.due!, t)} overdue={x.due!.slice(0, 10) < todayIso} />
            ))}
          </ul>
        </Section>
      )}

      {/* 3. Promises: what you promised (due), what was promised to you (overdue). */}
      {day.promises.length > 0 && (
        <Section id="promises" title={t("Promises")} count={day.promises.length} href={peopleHome()}>
          {myPromises.length > 0 && (
            <>
              <h3 className={SUB}>{t("You promised")}</h3>
              {promiseList(myPromises)}
            </>
          )}
          {theirPromises.length > 0 && (
            <>
              <h3 className={SUB}>{t("Promised to you, overdue")}</h3>
              {promiseList(theirPromises)}
            </>
          )}
        </Section>
      )}

      {/* 4. Who waits on you (chats whose last word isn't yours), and whom you wait on (todos with someone else's move). */}
      {(unanswered.length > 0 || waiting.length > 0) && (
        <Section id="waiting" title={t("Waiting")} count={unanswered.length + waiting.length}>
          {unanswered.length > 0 && (
            <>
              <h3 className={SUB}>{t("Waiting for your answer")}</h3>
              <ul className="space-y-1.5">
                {unanswered.slice(0, 12).map((u) => (
                  <li key={u.key} className="text-sm">
                    <a href={u.href} className="flex items-baseline gap-2 hover:underline" {...(u.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>
                      <span className="shrink-0 font-medium">{u.who}</span>
                      <span className="min-w-0 flex-1 truncate text-zinc-500">{u.text}</span>
                      <span className="shrink-0 text-xs text-zinc-400">
                        {u.count > 1 ? `${t("{n} messages", { n: u.count })} · ` : ""}
                        {u.source} · {ago(u.since, now)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
          {waiting.length > 0 && (
            <>
              <h3 className={SUB}>{t("Waiting on others")}</h3>
              <ul className="space-y-1.5">{waiting.slice(0, 10).map((x) => todo(x, <span className="shrink-0 text-xs text-zinc-400">⏳ {ago(x.createdAt, now)}</span>))}</ul>
            </>
          )}
        </Section>
      )}

      {/* 5. New since yesterday: what was learned about people (to confirm), the news the AI picked. */}
      {(day.learned.length > 0 || !!day.news?.count) && (
        <Section id="new" title={t("New since yesterday")}>
          <ul className="space-y-1.5 text-sm">
            {day.learned.length > 0 && (
              <li>
                <Link href="#review" className="hover:underline">
                  {day.learned.length === 1 ? t("1 thing learned about people — confirm it") : t("{n} things learned about people — confirm them", { n: day.learned.length })}
                </Link>
                <span className="block truncate text-xs text-zinc-500">
                  {day.learned
                    .slice(0, 3)
                    .map((c) => `${c.personName}: ${c.text}`)
                    .join(" · ")}
                </span>
              </li>
            )}
            {day.news && day.news.count > 0 && (
              <li>
                <Link href="/news" className="hover:underline">
                  {day.news.count === 1 ? t("1 new news item") : t("{n} new news items", { n: day.news.count })}
                </Link>
                {day.news.top.map((n) => (
                  <a key={n.id} href={n.url} target="_blank" rel="noreferrer" className="block truncate text-xs text-zinc-500 hover:underline">
                    {n.title} <span className="text-zinc-400">· {n.source}</span>
                  </a>
                ))}
              </li>
            )}
          </ul>
        </Section>
      )}

      {/* 6. Plan my day: the AI's time blocks for today's todos around the appointments — a proposal, applied as suggestions. */}
      {planAvailable && (
        <Section id="plan" title={t("Plan")}>
          <DayPlan />
        </Section>
      )}

      {/* What else asks for you. */}
      {(reportedDone.length > 0 || asking.length > 0 || reminders.length > 0) && (
        <div className="grid gap-4 xl:grid-cols-2">
          {asking.length > 0 && (
            <Section id="asking" title={t("Agents ask you")} count={asking.length}>
              <ul className="space-y-1.5">{asking.map((x) => todo(x, <span className="shrink-0 text-xs text-amber-600 dark:text-amber-400">❗</span>))}</ul>
            </Section>
          )}
          {reportedDone.length > 0 && (
            <Section id="done" title={t("Reported done by workers")} count={reportedDone.length} href="/todos">
              <ul className="space-y-1.5">{reportedDone.map((x) => todo(x, <span className="shrink-0 text-xs text-emerald-600 dark:text-emerald-400">✓</span>))}</ul>
            </Section>
          )}
          {reminders.length > 0 && (
            <Section id="reminders" title={t("Reminders")} count={reminders.length} href={peopleHome()}>
              <ul className="space-y-1.5">
                {reminders.map((r) => (
                  <li key={`${r.date.id}:${r.on}`} className="flex items-baseline gap-2 text-sm">
                    <span className="shrink-0">{r.date.kind === "birthday" ? "🎂" : "📅"}</span>
                    <Link href={personHref(r.person.id)} className="min-w-0 flex-1 hover:underline">
                      {upcomingTitle(r, t)}
                    </Link>
                    <span className={`shrink-0 text-xs ${r.inDays === 0 ? "font-medium text-amber-700 dark:text-amber-400" : "text-zinc-500"}`}>{inDaysText(r.inDays, r.on, t)}</span>
                    <form action={remindedFormAction} className="shrink-0">
                      <input type="hidden" name="dateId" value={r.date.id} />
                      <input type="hidden" name="on" value={r.on} />
                      <button className={LINK_BUTTON} title={t("Done — don't show again until next time")}>
                        {t("done")}
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}

      {/* The review queue: everything waiting for your yes or no, from all plugins (was /review). */}
      <section id="review" aria-labelledby="review-h" className="scroll-mt-4 space-y-2">
        <h2 id="review-h" className="text-sm font-semibold text-zinc-500 uppercase">
          {t("Review")}
        </h2>
        <p className="text-xs text-zinc-500">{t("Everything waiting for your yes or no, from all plugins. Keys (in the list): j/k or ↓/↑ to move, y yes, n no, e or Enter opens it.")}</p>
        <ReviewList items={review.items} links={review.links} errors={review.errors} scoped />
      </section>

      {/* The open loops: what you owe, what you are owed, overdue first when there are (was /loops). */}
      {isInstalled("loops") && (
        <Section id="loops" title={t("Open loops")}>
          <LoopsList initialView={(LOOP_VIEWS as readonly string[]).includes(sp.loops ?? "") ? (sp.loops as LoopView) : loopNudges?.total ? "overdue" : "all"} />
        </Section>
      )}
    </div>
  );
}
