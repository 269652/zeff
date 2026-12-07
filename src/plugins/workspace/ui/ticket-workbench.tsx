"use client";

import { waitLabel } from "../deploy-wait";
import { AcList } from "./ac-list";
import { JobChat } from "./job-chat-box";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fullScreen } from "@/lib/full-screen";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { jobToolsAction, moveJobAction, recheckCommentsAction, sendRowAction, setCommentDoneAction, ticketWorkbenchAction } from "../actions";
import { FixIt } from "./fix-it";
import { Markdown } from "@/components/Markdown";
import type { JobPanel as JobPanelData } from "../jobs";
import type { TimelineItem, TimelineKind, Workbench } from "../ticket-workbench";
import { WS_CHANGED } from "./ChatPanel";
import { JobPanel } from "./job-panel";
import { StageSteps } from "./stage-steps";
import { AgentDocs, RepoBriefing, RepoEnvironments, TicketStyle } from "./repo-environments";
import { useLiveJobs } from "./live-jobs";

/**
 * A ticket's workbench (ticket-workbench.ts): the way from Ready to done as one line of stages, the one thing to do next (its job's panel —
 * approve, answer, check again, deliver — or "hand it to the agents"), what it has to fulfil, and the timeline of everything that happened to it.
 */
/** A ticket's workbench and its job's panel, read again whenever the Workspace changes (one read at a time). */
export function useWorkbench(rowId: number) {
  const [wb, setWb] = useState<Workbench | null>(null);
  const [panel, setPanel] = useState<JobPanelData | null>(null);
  const [error, setError] = useState("");
  const loading = useRef(false);
  const again = useRef(false);
  const load = useCallback(async () => {
    // (one read at a time — asked again meanwhile: one more after it)
    if (loading.current) return void (again.current = true);
    loading.current = true;
    try {
      const r = await ticketWorkbenchAction(rowId);
      if (r.ok) {
        setWb(r.wb);
        setPanel(r.panel);
        setError("");
      } else setError(r.error);
    } finally {
      loading.current = false;
      if (again.current) {
        again.current = false;
        void load();
      }
    }
  }, [rowId]);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(WS_CHANGED, on);
    return () => window.removeEventListener(WS_CHANGED, on);
  }, [load]);
  useLiveJobs(load);
  return { wb, panel, error };
}

export function TicketWorkbench({ rowId }: { rowId: number }) {
  const t = useT();
  const { wb, panel, error } = useWorkbench(rowId);
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!wb) return <div className="h-40 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-900" />;
  return (
    <section className="space-y-4" data-workbench>
      <Header wb={wb} rowId={rowId} />
      {wb.job && <ToolLights rowId={wb.job.rowId} />}
      {wb.groups.length > 0 && <StageRail groups={wb.groups} working={panel?.worker?.busy ?? false} />}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="min-w-0 space-y-4 lg:col-span-8">
          <NextStep wb={wb} panel={panel} rowId={rowId} onChanged={() => window.dispatchEvent(new Event(WS_CHANGED))} />
          {wb.job && <JobChat rowId={wb.job.rowId} />}
          {wb.criteria.length > 0 && (
            <Box title={`✅ ${t("Acceptance criteria")}`} count={wb.criteria.length}>
              <AcList criteria={wb.criteria} checks={wb.checks} />
            </Box>
          )}
          {wb.description && <Description text={wb.description} />}
          {wb.repo && (
            <Box title={`🌐 ${t("Environments of {project}", { project: wb.repo.name })}`} open={false}>
              <RepoEnvironments repoId={wb.repo.id} />
            </Box>
          )}
          {wb.repo && (
            <Box title={`🧭 ${t("Briefing of {project}", { project: wb.repo.name })}`} open={false}>
              <RepoBriefing repoId={wb.repo.id} />
            </Box>
          )}
          {wb.repo && (
            <Box title={`🎫 ${t("How new tickets of {project} are written", { project: wb.repo.name })}`} open={false}>
              <TicketStyle repoId={wb.repo.id} />
            </Box>
          )}
          {wb.repo && (
            <Box title={`🤖 ${t("Skills and instructions for agents in {project}", { project: wb.repo.name })}`} open={false}>
              <AgentDocs repoId={wb.repo.id} />
            </Box>
          )}
        </div>
        {/* (as in the focus view: the narrower column beside the work, staying while you scroll) */}
        <div className="min-w-0 lg:col-span-4">
          <div className="lg:sticky lg:top-2">
            <Timeline items={wb.timeline} booked={wb.booked} bookings={wb.bookings} tall />
          </div>
        </div>
      </div>
      {/* (a row without a ticket key: only its own history) */}
      {!wb.key && !wb.job && <p className="text-xs text-zinc-500">{t("No ticket key — the timeline shows this row's own history only.")}</p>}
    </section>
  );
}

export function Box({ title, count, children, tone = "plain", open: initial = true }: { title: string; count?: number; children: React.ReactNode; tone?: "plain" | "accent"; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className={`rounded-xl p-3 ring-1 ${tone === "accent" ? "bg-violet-50/60 ring-violet-200 dark:bg-violet-950/20 dark:ring-violet-900" : "bg-white ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800"}`}>
      <button type="button" className="flex w-full items-center gap-1.5 text-left text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
        {title}
        {count !== undefined && <span className="font-normal text-zinc-400">{count}</span>}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

/** The focus view of a row (app/workspace/[id]/focus): full screen, back to the page it was opened from. */
export function focusHref(rowId: number): string {
  const from = typeof window !== "undefined" ? window.location.pathname + window.location.search : "";
  return fullScreen(`/workspace/${rowId}/focus${from ? `?from=${encodeURIComponent(from)}` : ""}`);
}

export function Header({ wb, rowId }: { wb: Workbench; rowId: number }) {
  const t = useT();
  const j = wb.jira;
  const chip = "rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {wb.key && <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-xs font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900">{wb.key}</span>}
      {j?.type && <span className={chip}>{j.type}</span>}
      {j?.status && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300">Jira: {j.status}</span>}
      {j?.priority && <span className={chip}>⚑ {j.priority}</span>}
      {j?.assignee && <span className={chip}>👤 {j.assignee}</span>}
      {j?.sprint && <span className={chip}>🏃 {j.sprint}</span>}
      {wb.booked > 0 && <span className={chip}>⏱ {Math.floor(wb.booked / 60)}:{String(wb.booked % 60).padStart(2, "0")} h</span>}
      {wb.job && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800 dark:bg-violet-950 dark:text-violet-300">🤖 {wb.job.board}</span>}
      <span className="flex-1" />
      {j?.url && (
        <a href={j.url} target="_blank" rel="noreferrer" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
          {t("Open in Jira")} ↗
        </a>
      )}
      <Link href={focusHref(rowId)} className="btn btn-primary btn-sm" title={t("Work on this ticket full screen, with nothing else around it")}>
        ⤢ {t("Focus")}
      </Link>
    </div>
  );
}

/**
 * Its way as stages, each with its own steps: Umsetzung (Planung … Zur Prüfung), Testing, Abnahme …, Fertig. A stage done is one green badge,
 * the one it is in shows its steps below it, the ones to come their names — each with the Jira column it belongs to.
 */
export function StageRail({ groups, working }: { groups: Workbench["groups"]; working: boolean }) {
  const t = useT();
  const now = groups.find((g) => g.state === "now");
  return (
    <div className="space-y-1">
      <Rail stages={groups.map((g) => (g.state === "now" && !g.waits ? { ...g, waits: g.steps.find((s) => s.state === "now")?.waits } : g))} working={working && now?.name === "Umsetzung"} big />
      {now && now.steps.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg bg-violet-50/60 px-2 py-1 ring-1 ring-violet-200 dark:bg-violet-950/20 dark:ring-violet-900">
          <span className="shrink-0 text-[11px] font-semibold tracking-wide text-violet-700 uppercase dark:text-violet-300">{now.name}</span>
          <Rail stages={now.steps} working={working} />
        </div>
      )}
    </div>
  );
}

/** One line of stages or steps: done, now (working, asking, waiting outside), next. */
function Rail({ stages, working, big = false }: { stages: Workbench["stages"]; working: boolean; big?: boolean }) {
  const t = useT();
  return (
    <ol className={`flex items-center gap-0 overflow-x-auto ${big ? "" : "text-[11px]"}`} aria-label={t("Stages")}>
      {stages.map((s, i) => (
        <li key={s.name} className="flex shrink-0 items-center">
          {i > 0 && <span aria-hidden className={`h-0.5 w-4 sm:w-6 ${s.state === "next" ? "bg-zinc-200 dark:bg-zinc-800" : "bg-emerald-400 dark:bg-emerald-600"}`} />}
          <span
            aria-current={s.state === "now" ? "step" : undefined}
            className={`flex items-center gap-1 rounded-full whitespace-nowrap ring-1 ${big ? "px-3 py-1 text-sm font-semibold" : "px-2 py-0.5 text-[11px] font-medium"} ${
              s.state === "now"
                ? s.asking || s.waits === "merge"
                  ? "bg-amber-100 text-amber-900 ring-amber-400 dark:bg-amber-950 dark:text-amber-200"
                  : s.waits
                    ? "bg-sky-50 text-sky-800 ring-sky-300 ring-dashed dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-800"
                    : "bg-violet-600 text-white ring-violet-600"
                : s.state === "done"
                  ? "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900"
                  : "bg-white text-zinc-500 ring-zinc-200 dark:bg-zinc-950 dark:text-zinc-500 dark:ring-zinc-800"
            }`}
          >
            {s.state === "done" && <span aria-hidden>✓</span>}
            {s.state === "now" && s.waits && (
              <span aria-hidden title={waitLabel(s.waits, t)}>
                {s.waits === "merge" ? "⎇" : "⏳"}
              </span>
            )}
            {s.state === "now" && working && !s.asking && !s.waits && <span className="zeff-spinner zeff-spinner-sweep inline-block size-2.5 rounded-full border-2 border-current border-t-transparent" aria-hidden />}
            {s.state === "now" && s.asking && <span aria-hidden>❓</span>}
            {s.name}
            {s.verdict === "changes" && s.state !== "now" && <span className="text-rose-600" title={t("changes needed")}>✗</span>}
            {/* (its Jira column inside the badge — no line of its own under it) */}
            {s.jira && (
              <span
                className={`ml-0.5 max-w-28 truncate rounded-full px-1.5 text-[10px] leading-4 font-medium ${
                  s.state === "now" && !s.asking && !s.waits ? "bg-white/20 text-white" : s.jiraHere ? "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" : "bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
                }`}
                title={s.jiraHere ? t("Jira is here: {status}", { status: s.jira }) : t("Jira column: {status}", { status: s.jira })}
              >
                Jira · {s.jira}
              </span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The one thing to do now: not with the agents yet — hand it to them; with them — its job's panel (what it waits for from you), and the step to done. */
export function NextStep({ wb, panel, rowId, onChanged }: { wb: Workbench; panel: JobPanelData | null; rowId: number; onChanged: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [board, setBoard] = useState<number | null>(wb.boards[0]?.id ?? null);
  // The button pressed: it says what it does while it does it, and what it did until the view has caught up.
  const [doing, setDoing] = useState<{ key: string; done: boolean } | null>(null);
  const state = wb.job?.state;
  const [shownState, setShownState] = useState(state);
  if (shownState !== state) {
    setShownState(state);
    setDoing(null);
  }
  const go = async (fn: () => Promise<{ ok: boolean; error?: string }>, ok: string, key = "") => {
    setBusy(true);
    setDoing({ key, done: false });
    let r: { ok: boolean; error?: string };
    try {
      r = await fn();
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    setBusy(false);
    if (!r.ok) {
      setDoing(null);
      return toast(r.error ?? t("That didn't work."), { tone: "error" });
    }
    setDoing({ key, done: true });
    toast(ok, { tone: "ok" });
    onChanged();
  };
  const spin = <span className="zeff-spinner zeff-spinner-sweep inline-block size-3 rounded-full border-2 border-current border-t-transparent" aria-hidden />;
  const headline = !wb.job
    ? t("Not with the agents yet")
    : state === "Eingang" || state === "Offen"
      ? t("Waiting in the inbox")
      : state === "Ready"
        ? t("Ready — the agents take it next")
        : state === "Planung"
          ? t("The agent is planning")
          : state === "Plan prüfen"
            ? t("Check the plan")
            : state === "Rückfrage"
              ? t("An agent asks you something")
              : state === "Zur Prüfung"
                ? t("Your review: test it, deliver it")
                : state === "Fertig"
                  ? t("Done")
                  : state && wb.job?.after.includes(state)
                    ? t("{stage}: its steps", { stage: state })
                  : state === "Fehlgeschlagen"
                    ? t("It failed — see why, then try again")
                    : t("{stage}: at work", { stage: state ?? "" });
  return (
    <Box title={`➜ ${t("Next step")}`} tone="accent">
      <div className="space-y-2">
        <div className="text-sm font-semibold">{headline}</div>
        {!wb.job &&
          (wb.boards.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {wb.boards.length > 1 && (
                <select className="input text-sm" value={board ?? ""} onChange={(e) => setBoard(Number(e.target.value))} aria-label={t("Agent board")}>
                  {wb.boards.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
                </select>
              )}
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || !board} aria-busy={busy || undefined} onClick={() => void go(() => sendRowAction(rowId, board!), t("Sent to the agents."))}>
                🤖 {t("Send to the agents")}
              </button>
            </div>
          ) : (
            <p className="text-xs text-zinc-500">{t("There is no agent board yet.")}</p>
          ))}
        {wb.job && (state === "Eingang" || state === "Offen" || state === "Fehlgeschlagen") && (
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void go(() => moveJobAction(wb.job!.rowId, "Ready"), t("Ready — the agents take it."))}>
              ▶ {state === "Fehlgeschlagen" ? t("Try again") : t("Hand it to the agents")}
            </button>
            {wb.stages.some((s) => s.name === "Planung") && state !== "Fehlgeschlagen" && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void go(() => moveJobAction(wb.job!.rowId, "Planung"), t("The agent plans first."))}>
                📝 {t("Plan it first")}
              </button>
            )}
          </div>
        )}
        {wb.job && panel && (panel.after ? (
          <>
            {/* (a stage after review: its own steps first — the implementation's work folded away below) */}
            <StageSteps rowId={wb.job.rowId} after={panel.after} jiraMove={panel.jiraMove} />
            {/* (open while a Jira draft waits for you: its post button is in the delivery box) */}
            <Box key={panel.after.steps.some((s) => s.kind === "jira-draft" && s.s === "waiting") ? "draft" : "folded"} title={panel.after.steps.some((s) => s.kind === "jira-draft" && s.s === "waiting") ? t("Implementation · the Jira draft waits for you") : t("Implementation")} open={panel.after.steps.some((s) => s.kind === "jira-draft" && s.s === "waiting")}>
              <JobPanel rowId={wb.job.rowId} panel={panel} todosShown noStage />
            </Box>
          </>
        ) : (
          <JobPanel rowId={wb.job.rowId} panel={panel} todosShown />
        ))}
        {wb.job && (state === "Zur Prüfung" || (!!state && wb.job.after.includes(state))) && (
          <div className="flex flex-wrap gap-1.5 border-t border-violet-200 pt-2 dark:border-violet-900">
            {/* (a board with stages after review: on into the next one by hand — Zeff takes it there itself once merged / every step done) */}
            {(() => {
              const at = state === "Zur Prüfung" ? -1 : wb.job!.after.indexOf(state!);
              const next = wb.job!.after[at + 1];
              return next ? (
                <button type="button" className="btn btn-primary btn-sm" disabled={busy || !!doing?.done} aria-busy={doing?.key === "next" || undefined} title={state === "Zur Prüfung" ? t("Zeff moves it there by itself once its merge request is merged") : t("Zeff moves it there by itself once every step is done")} onClick={() => void go(() => moveJobAction(wb.job!.rowId, next), t("On to {stage}.", { stage: next }), "next")}>
                  {doing?.key === "next" ? (doing.done ? <>→ {t("{stage} — updating …", { stage: next })}</> : <>{spin} {t("Moving on …")}</>) : <>→ {next}</>}
                </button>
              ) : null;
            })()}
            <button type="button" className={`btn btn-sm ${wb.job.after.length && state === "Zur Prüfung" ? "" : "btn-primary"}`} disabled={busy || !!doing?.done} aria-busy={doing?.key === "done" || undefined} onClick={() => void go(() => moveJobAction(wb.job!.rowId, "Fertig"), t("Done."), "done")}>
              {doing?.key === "done" ? (doing.done ? <>✓ {t("Done — updating …")}</> : <>{spin} {t("Marking as done …")}</>) : <>✓ {t("Mark as done")}</>}
            </button>
            <button type="button" className="btn btn-sm" disabled={busy || !!doing?.done} aria-busy={doing?.key === "again" || undefined} onClick={() => void go(() => moveJobAction(wb.job!.rowId, "Ready"), t("Back to the agents."), "again")}>
              {doing?.key === "again" ? (doing.done ? <>↺ {t("Back to the agents — updating …")}</> : <>{spin} {t("Handing it back …")}</>) : <>↺ {t("Another round")}</>}
            </button>
          </div>
        )}
      </div>
    </Box>
  );
}

export function Description({ text }: { text: string }) {
  const t = useT();
  const [all, setAll] = useState(false);
  return (
    <Box title={`📄 ${t("Description")}`} open={false}>
      <div className={`text-sm whitespace-pre-wrap text-zinc-700 [overflow-wrap:anywhere] dark:text-zinc-300 ${all ? "" : "line-clamp-[12]"}`}>{text}</div>
      {text.split("\n").length > 12 && (
        <button type="button" className="mt-1 text-xs text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setAll((v) => !v)}>
          {all ? t("Shorter") : t("All of it")}
        </button>
      )}
    </Box>
  );
}

const KIND: Record<TimelineKind, { icon: string; dot: string }> = {
  comment: { icon: "💬", dot: "bg-sky-500" },
  status: { icon: "🔀", dot: "bg-indigo-500" },
  scope: { icon: "📐", dot: "bg-amber-500" },
  agent: { icon: "🤖", dot: "bg-violet-500" },
  review: { icon: "🔍", dot: "bg-pink-500" },
  code: { icon: "⌨️", dot: "bg-emerald-500" },
  mr: { icon: "🔀", dot: "bg-orange-500" },
  todo: { icon: "☑", dot: "bg-zinc-400" },
  time: { icon: "⏱", dot: "bg-zinc-400" },
  field: { icon: "✎", dot: "bg-zinc-400" },
};

/** Everything that happened to it, newest first, by day — filtered by what you want to see. */
export function Timeline({ items, booked, bookings, tall = false }: { items: TimelineItem[]; booked: number; bookings: number; tall?: boolean }) {
  const t = useT();
  const FILTERS: { id: string; label: string; kinds: TimelineKind[] }[] = useMemo(
    () => [
      { id: "all", label: t("All"), kinds: [] },
      { id: "talk", label: `💬 ${t("Comments")}`, kinds: ["comment"] },
      { id: "scope", label: `📐 ${t("Status & scope")}`, kinds: ["status", "scope", "field"] },
      { id: "agents", label: `🤖 ${t("Agents")}`, kinds: ["agent"] },
      { id: "review", label: `🔍 ${t("Reviews")}`, kinds: ["review"] },
      { id: "code", label: `⌨️ ${t("Code")}`, kinds: ["code", "mr"] },
      { id: "work", label: `☑ ${t("Todos & time")}`, kinds: ["todo", "time"] },
    ],
    [t],
  );
  const [filter, setFilter] = useState("all");
  const f = FILTERS.find((x) => x.id === filter)!;
  const shown = f.kinds.length ? items.filter((x) => f.kinds.includes(x.kind)) : items;
  const days = new Map<string, TimelineItem[]>();
  for (const x of shown) {
    const d = new Date(x.at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: new Date(x.at).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
    days.set(d, [...(days.get(d) ?? []), x]);
  }
  return (
    <div className="min-w-0 rounded-xl bg-white p-3 ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300">🕘 {t("Timeline")}</span>
        <span className="text-xs text-zinc-400">{shown.length}</span>
        <span className="flex-1" />
        {(() => {
          const ticket = items.find((x) => x.comment)?.comment?.ticket;
          return ticket ? <RecheckComments ticket={ticket} open={items.filter((x) => x.comment && !x.comment.resolved).length} /> : null;
        })()}
      </div>
      <div className="mb-3 flex flex-wrap gap-1" role="group" aria-label={t("Show")}>
        {FILTERS.map((x) => {
          const n = x.kinds.length ? items.filter((i) => x.kinds.includes(i.kind)).length : items.length;
          if (x.id !== "all" && !n) return null;
          return (
            <button
              key={x.id}
              type="button"
              aria-pressed={filter === x.id}
              onClick={() => setFilter(x.id)}
              className={`rounded-full border px-2 py-0.5 text-xs ${filter === x.id ? "border-violet-400 bg-violet-50 text-violet-800 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-300" : "border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
            >
              {x.label} <span className="text-zinc-400">{n}</span>
            </button>
          );
        })}
      </div>
      {/* (the bookings' total, above the list: it stays while the entries scroll) */}
      {bookings > 0 && (
        <div className="mb-2 flex items-center gap-2 rounded-lg bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-600 shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800">
          <span aria-hidden>⏱</span>
          <span className="font-semibold tabular-nums">
            {Math.floor(booked / 60)}:{String(booked % 60).padStart(2, "0")} h
          </span>
          <span className="text-zinc-400">{t("booked")}</span>
          <span className="flex-1" />
          <span className="tabular-nums">{t("{n} entries", { n: bookings })}</span>
        </div>
      )}
      {!shown.length ? (
        <p className="text-sm text-zinc-400">{t("Nothing yet.")}</p>
      ) : (
        <div className={`${tall ? "max-h-[calc(100vh-13rem)]" : "max-h-[70vh]"} space-y-4 overflow-y-auto pr-1`}>
          {[...days.entries()].map(([day, list]) => (
            <div key={day}>
              <div className="sticky top-0 z-10 mb-1.5 bg-white/90 py-0.5 text-[11px] font-semibold tracking-wide text-zinc-500 uppercase backdrop-blur dark:bg-zinc-950/90">{day}</div>
              <ol className="relative space-y-2.5 border-l border-zinc-200 pl-4 dark:border-zinc-800">
                {list.map((x) => (
                  <Item key={x.id} x={x} />
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The preconditions of the job's work as a traffic light: each tool its worker needs (Figma …, by the project or the ticket's links) and
 * Zeff's Jira connection — green ready, yellow not checked yet, red in the way. Something red: "Fix" has a code session get it running.
 */
function ToolLights({ rowId }: { rowId: number }) {
  const t = useT();
  const [tools, setTools] = useState<{ provider: string; lights: { name: string; light: "green" | "yellow" | "red"; note: string }[] } | null>(null);
  const [checking, setChecking] = useState(false);
  const load = useCallback(async (check = false) => {
    if (check) setChecking(true);
    const r = await jobToolsAction(rowId, check);
    if (check) setChecking(false);
    if (r.ok) setTools(r.tools);
    else if (check) toast(r.error ?? t("That didn't work."), { tone: "error" });
  }, [rowId, t]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the lights are read when the ticket opens (a CLI each: not with the page)
    void load();
  }, [load]);
  if (!tools?.lights.length) return null;
  const DOT = { green: "bg-emerald-500", yellow: "bg-amber-400", red: "bg-red-500" };
  const worst = tools.lights.some((l) => l.light === "red") ? "red" : tools.lights.some((l) => l.light === "yellow") ? "yellow" : "green";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-white px-3 py-1.5 text-xs ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800">
      <span className="flex items-center gap-1.5 font-semibold text-zinc-600 dark:text-zinc-300">
        <span className={`size-2.5 rounded-full ${DOT[worst]}`} aria-hidden />
        {worst === "green" ? t("Tools ready") : worst === "yellow" ? t("Tools: not all checked") : t("Tools not ready")}
      </span>
      {tools.lights.map((l) => (
        <span key={l.name} className="flex items-center gap-1 text-zinc-600 dark:text-zinc-400" title={l.note}>
          <span className={`size-2 rounded-full ${DOT[l.light]}`} aria-hidden />
          {l.name}
          {l.light !== "green" && <span className="text-zinc-400">— {l.note}</span>}
        </span>
      ))}
      <span className="ml-auto flex items-center gap-1.5">
        <button
          type="button"
          disabled={checking}
          onClick={() => void load(true)}
          title={t("Connects to each tool now and shows how it stands")}
          className="cursor-pointer rounded-full border border-zinc-200 px-2 py-0.5 text-zinc-600 hover:bg-zinc-100 disabled:cursor-wait disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
        >
          {checking ? `… ${t("checking")}` : `↻ ${t("Check again")}`}
        </button>
        {worst !== "green" && <FixIt rowId={rowId} kind="tools" onCheck={() => void load(true)} />}
      </span>
    </div>
  );
}

/**
 * "Check the comments": the ticket's open comments read by the AI now — one that asks the agent job for changes is offered on the job
 * (back into implementation with them; the ticket back into progress). Says what came of it.
 */
function RecheckComments({ ticket, open }: { ticket: string; open: number }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    toast(t("Reading the comments on {ticket} …", { ticket }));
    const r = await recheckCommentsAction(ticket);
    setBusy(false);
    if (!r.ok) return toast(r.error ?? t("That didn't work."), { tone: "error" });
    const v = r as unknown as { jobs: number; read: number; offers: number; open: number };
    toast(
      !v.jobs
        ? t("No agent job on {ticket} — nothing to send back.", { ticket })
        : v.offers
          ? t("{n} new request(s) for the agent — on the job: “Back into implementation with these”.", { n: v.offers })
          : v.read
            ? t("{n} comment(s) read — none asks for changes.", { n: v.read })
            : t("No comments from others since the job started."),
    );
    window.dispatchEvent(new Event(WS_CHANGED));
  };
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void go()}
      title={t("The AI reads the open comments again: do they ask the agent for changes? Then it offers to send the job back into implementation.")}
      className="rounded-full border border-zinc-200 px-2 py-0.5 text-xs text-zinc-600 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
    >
      {busy ? `… ${t("checking")}` : `🔎 ${t("Check comments")}${open ? ` (${open})` : ""}`}
    </button>
  );
}

/** A comment's mark: open (someone still waits for it) or done — a click switches it. */
function CommentDone({ c }: { c: NonNullable<TimelineItem["comment"]> }) {
  const t = useT();
  const [done, setDone] = useState(c.resolved);
  const [busy, setBusy] = useState(false);
  // At once: switched — back if the server says no.
  const flip = async () => {
    const to = !done;
    setDone(to);
    setBusy(true);
    const r = await setCommentDoneAction(c.id, c.ticket, to);
    setBusy(false);
    if (!r.ok) {
      setDone(!to);
      toast(r.error ?? t("That didn't work."), { tone: "error" });
    }
  };
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void flip()}
      className={`cursor-pointer rounded px-1 font-medium disabled:cursor-wait ${done ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300"}`}
      title={done ? t("Marked done — click: open again") : t("Open: someone still waits for it — click when it is done")}
    >
      {done ? `✓ ${t("done")}` : `● ${t("open")}`}
    </button>
  );
}

function Item({ x }: { x: TimelineItem }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const k = KIND[x.kind];
  const long = (x.body?.length ?? 0) > 220 || (x.body?.split("\n").length ?? 0) > 3;
  // A time booking is a side note: one small grey line (there are many of a minute each).
  if (x.kind === "time")
    return (
      <li className="relative -my-1 min-w-0" data-booking>
        <span aria-hidden className="absolute top-1.5 -left-[19px] size-1.5 rounded-full bg-zinc-300 dark:bg-zinc-700" />
        <div className="truncate text-[11px] text-zinc-400" title={[x.title, x.by].filter(Boolean).join(" · ")}>
          {new Date(x.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} · ⏱ {x.title.replace(" gebucht", "")}
        </div>
      </li>
    );
  return (
    <li className="relative min-w-0">
      <span aria-hidden className={`absolute top-1.5 -left-[21px] size-2.5 rounded-full ring-2 ring-white dark:ring-zinc-950 ${k.dot}`} />
      <div className="flex min-w-0 items-baseline gap-1.5 text-sm">
        <span aria-hidden className="shrink-0">{k.icon}</span>
        <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{x.title}</span>
        {x.verdict && (
          <span className={`shrink-0 rounded px-1 text-[11px] font-semibold ${x.verdict === "pass" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"}`}>
            {x.verdict === "pass" ? `✓ ${t("approved")}` : `✗ ${t("changes")}`}
          </span>
        )}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-zinc-500">
        <span>{new Date(x.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
        {x.by && <span>{x.by}</span>}
        {x.url && (
          <a href={x.url} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline dark:text-indigo-400">
            {t("open")} ↗
          </a>
        )}
        {x.comment && <CommentDone c={x.comment} />}
      </div>
      {x.body && (
        <div
          className={`mt-1 rounded-md bg-zinc-50 px-2 py-1.5 text-xs ${x.markdown ? "" : "whitespace-pre-wrap"} text-zinc-700 [overflow-wrap:anywhere] dark:bg-zinc-900 dark:text-zinc-300 ${long ? "cursor-pointer" : ""} ${open ? "" : "line-clamp-3"}`}
          onClick={() => long && setOpen((v) => !v)}
          title={long ? (open ? t("Shorter") : t("All of it")) : undefined}
        >
          {x.markdown ? <Markdown text={x.body} className="!text-xs !leading-snug" /> : x.body}
        </div>
      )}
      {x.files && x.files.length > 0 && (
        <ul className="mt-1 space-y-0.5 rounded-md bg-zinc-50 px-2 py-1.5 font-mono text-[11px] dark:bg-zinc-900">
          {(open ? x.files : x.files.slice(0, 6)).map((f) => (
            <li key={f.path} className="flex min-w-0 gap-2">
              <span className="min-w-0 flex-1 truncate" title={f.path}>
                {f.path}
              </span>
              <span className="shrink-0">
                <span className="text-zinc-500">{f.delta.replace(/[+-]+$/, "")}</span>
                <span className="text-emerald-600 dark:text-emerald-400">{/\++/.exec(f.delta)?.[0].slice(0, 12)}</span>
                <span className="text-rose-600 dark:text-rose-400">{/-+/.exec(f.delta)?.[0].slice(0, 12)}</span>
              </span>
            </li>
          ))}
          {!open && x.files.length > 6 && (
            <li>
              <button type="button" className="text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setOpen(true)}>
                {t("{n} more files", { n: x.files.length - 6 })}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
