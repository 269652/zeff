"use client";

import { waitLabel } from "../deploy-wait";
import { AcList } from "./ac-list";
import { JobChat } from "./job-chat-box";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fullScreen } from "@/lib/full-screen";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { recheckCommentsAction, setCommentDoneAction } from "../actions/ai";
import { fixJobToolAction } from "../actions/pages";
import { FixIt } from "./fix-it";
import { Markdown } from "@/components/Markdown";
import type { JobPanel as JobPanelData } from "../jobs";
import type { TimelineItem, TimelineKind, Workbench } from "../ticket-workbench";
import { WS_CHANGED } from "./ChatPanel";
import { JiraDraft, JobPanel } from "./job-panel";
import { postJson } from "./job/post-json";
import { notifyChanged } from "./job/use-job-act";
import { StageSteps } from "./stage-steps";
import { AgentDocs, RepoBriefing, RepoEnvironments, TicketStyle } from "./repo-environments";
import { useLiveJobs } from "./live-jobs";
import { TicketTodos } from "./ticket-todos";
import { PageBlock } from "./page-block";
import { AdaptiveBox } from "./adaptive-box";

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
  const took = useRef(0);
  const failed = useRef(0);
  const load = useCallback(async () => {
    // (one read at a time — asked again meanwhile: one more after it, at least twice as long after as the read took)
    if (loading.current) return void (again.current = true);
    loading.current = true;
    const started = performance.now();
    try {
      // (no answer — a page instead of one — is an error like any other)
      const r = await postJson<{ wb: Workbench; panel: JobPanelData | null }>("/api/workspace/read", { what: "workbench", rowId }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
      if (r.ok) {
        setWb(r.wb);
        setPanel(r.panel);
        setError("");
        failed.current = 0;
      } else {
        // (what it showed stays — useWorkbench's users show the error only with nothing to show; tried again, less often each time)
        setError(r.error);
        failed.current++;
        again.current = true;
      }
    } finally {
      took.current = performance.now() - started;
      loading.current = false;
      if (again.current) {
        again.current = false;
        setTimeout(() => void load(), Math.max(failed.current ? Math.min(60_000, 2000 * 2 ** (failed.current - 1)) : 1000, 2 * took.current));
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

// A ticket's next step: through a route, not a server action — the panel reads its parts through the page's one line of server actions, and
// the click waited behind them. A move shows on the board at once (its card goes to the column), before Zeff has answered.
const JOB_MOVE = "/api/workspace/job-move";
const toColumn = (rowId: number, name: string) => window.dispatchEvent(new CustomEvent("ws-preview-status", { detail: { rowId, propId: "job_status", name } }));
/** (`from`: where it was — the card goes back there when the move didn't work) */
const moveJob = async (rowId: number, column: string, from?: string) => {
  toColumn(rowId, column);
  const r = await postJson(JOB_MOVE, { rowId, what: "move", column });
  if (!r.ok && from) toColumn(rowId, from);
  return r;
};
const sendRow = (rowId: number, to: number) => postJson(JOB_MOVE, { rowId, what: "send", to });

export function TicketWorkbench({ rowId }: { rowId: number }) {
  const t = useT();
  const { wb, panel, error } = useWorkbench(rowId);
  if (error && !wb) return <p className="text-sm text-red-600">{error}</p>;
  if (!wb) return <div className="h-40 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-900" />;
  return (
    <section className="space-y-4" data-workbench>
      {error && <StaleNote error={error} />}
      <Header wb={wb} rowId={rowId} />
      {wb.job && <ToolLights rowId={wb.job.rowId} />}
      {wb.groups.length > 0 && <StageRail groups={wb.groups} working={panel?.worker?.busy ?? false} />}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="min-w-0 space-y-4 lg:col-span-8">
          <NextStep wb={wb} panel={panel} rowId={rowId} onChanged={notifyChanged} />
          {/* (the chat right under the steps it steers — not below the ticket's panels, far down the page) */}
          {wb.job && <JobChat rowId={wb.job.rowId} />}
          <TicketPanels wb={wb} rowId={rowId} />
          {/* (your todos on the ticket, each with where it came from — what its agents are given too) */}
          {wb.key && <TicketTodos rowId={rowId} Box={Box} />}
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

/**
 * What plugins put into a ticket's detail view — the adaptive slot ticket.panels (manifest slotItems; ticketPanels as before): a block of
 * their packages each, given the ticket — the news on it, say — arranged by your pins, what you closed and what you use.
 */
export function TicketPanels({ wb, rowId }: { wb: Workbench; rowId: number }) {
  const key = wb.key;
  const items = useMemo(
    () => wb.panels.map((p) => ({ id: p.key, weight: p.weight ?? 1, why: p.why ?? "", from: p.plugin, body: <PageBlock block={p.block} params={{ ticket: key ?? "", row: String(rowId) }} pageId={0} /> })),
    [wb.panels, key, rowId],
  );
  if (!key || !items.length) return null;
  return <AdaptiveBox name="ticket.panels" layout="stack" max={items.length} items={items} />;
}

/** The small round button beside a heading (check again, check comments …) and the base of the filter pills. */
const PILL = "cursor-pointer rounded-full border px-2 py-0.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 disabled:cursor-wait disabled:opacity-60";
const PILL_QUIET = `${PILL} border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800`;

export function Box({ title, count, children, tone = "plain", open: initial = true }: { title: string; count?: number; children: React.ReactNode; tone?: "plain" | "accent"; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className={`rounded-xl p-3 ring-1 ${tone === "accent" ? "bg-violet-50/60 ring-violet-200 dark:bg-violet-950/20 dark:ring-violet-900" : "bg-white ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800"}`}>
      <button type="button" className="flex w-full cursor-pointer items-center gap-1.5 rounded text-left text-xs font-semibold tracking-wide text-zinc-600 uppercase outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 dark:text-zinc-300" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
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
      <Link href={focusHref(rowId)} prefetch={false} className="btn btn-primary btn-sm" title={t("Work on this ticket full screen, with nothing else around it")}>
        ⤢ {t("Focus")}
      </Link>
    </div>
  );
}

/**
 * Its way as stages, each a column: its dot and name (with the Jira column it belongs to) on the line that fills as it goes, and under it
 * every one of its own steps, small — the ones passed with their check, the one it is at marked, the ones to come quiet.
 */
const STEPS_SHOWN = "zeff.stageRail.steps";

export function StageRail({ groups, working }: { groups: Workbench["groups"]; working: boolean }) {
  const t = useT();
  // (the steps under the stages: shown or folded — kept in this browser)
  const [open, setOpen] = useState(true);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from this browser
    if (window.localStorage.getItem(STEPS_SHOWN) === "0") setOpen(false);
  }, []);
  const toggle = () =>
    setOpen((o) => {
      window.localStorage.setItem(STEPS_SHOWN, o ? "0" : "1");
      return !o;
    });
  const hasSteps = groups.some((g) => g.steps.length > 0);
  return (
    <div className="relative">
      {hasSteps && (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="absolute top-0 right-0 z-10 flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-500 outline-none hover:bg-zinc-100 hover:text-zinc-800 focus-visible:ring-2 focus-visible:ring-indigo-500/40 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          title={open ? t("Hide the steps") : t("Show the steps")}
        >
          <span aria-hidden className={`inline-block transition-transform ${open ? "rotate-90" : ""}`}>
            ▸
          </span>
          {t("Steps")}
        </button>
      )}
      <ol className={`grid w-full gap-x-2 overflow-x-auto pb-0.5 ${hasSteps ? "pr-16" : ""}`} style={{ gridTemplateColumns: `repeat(${groups.length}, minmax(7.5rem, 1fr))` }} aria-label={t("Stages")}>
        {groups.map((g, i) => {
        const now = g.state === "now";
        const at = g.steps.find((s) => s.state === "now");
        const stage = now && !g.waits ? { ...g, waits: at?.waits } : g;
        const done = g.steps.filter((s) => s.state === "done").length;
        return (
          <li key={g.name} className="min-w-0" aria-current={now ? "step" : undefined}>
            <div className="flex items-center gap-2">
              <StageDot s={stage} n={i + 1} working={working && g.name === "Umsetzung"} big />
              <span className="flex min-w-0 flex-col leading-tight">
                <span className={`truncate text-sm ${now ? "font-semibold text-zinc-900 dark:text-zinc-50" : g.state === "done" ? "font-medium text-zinc-700 dark:text-zinc-300" : "text-zinc-400 dark:text-zinc-500"}`}>
                  {g.name}
                  <span className="sr-only"> — {g.state === "done" ? t("done") : now ? t("current") : t("still to come")}</span>
                </span>
                {g.jira && (
                  <span
                    className={`truncate text-[10px] ${g.jiraHere ? "font-medium text-sky-700 dark:text-sky-400" : "text-zinc-400 dark:text-zinc-500"}`}
                    title={g.jiraHere ? t("Jira is here: {status}", { status: g.jira }) : t("Jira column: {status}", { status: g.jira })}
                  >
                    Jira: {g.jira}
                  </span>
                )}
                {/* (folded: how far it is — and the step it is at) */}
                {!open && g.steps.length > 0 && (
                  <span className={`truncate text-[10px] ${now ? "font-medium text-violet-700 dark:text-violet-300" : "text-zinc-400 dark:text-zinc-500"}`} title={g.steps.map((s) => `${s.ended === "failed" ? "✗" : s.ended === "skipped" ? "–" : s.state === "done" ? "✓" : s.state === "now" ? "●" : "○"} ${s.name}`).join("\n")}>
                    {done}/{g.steps.length}
                    {now && at ? ` · ${at.name}` : ""}
                  </span>
                )}
              </span>
              {i < groups.length - 1 && <span aria-hidden className={`ml-1 h-0.5 min-w-3 flex-1 rounded-full ${groups[i + 1].state === "next" ? "bg-zinc-200 dark:bg-zinc-800" : "bg-emerald-400 dark:bg-emerald-600"}`} />}
            </div>
            {/* (every step of the stage, small, under its name — folded away with the button) */}
            {open && g.steps.length > 0 && (
              <ul className="mt-1.5 ml-3.5 space-y-0.5 border-l border-zinc-200 pl-3 dark:border-zinc-800" aria-label={t("Steps in {stage}", { stage: g.name })}>
                {g.steps.map((s, k) => (
                  <li key={s.name} className="flex min-w-0 items-center gap-1.5" aria-current={s.state === "now" ? "step" : undefined}>
                    <StageDot s={s} n={k + 1} working={working} />
                    <span
                      className={`truncate text-[11px] ${s.ended === "failed" ? "font-semibold text-rose-700 dark:text-rose-400" : s.ended === "skipped" ? "text-zinc-400 line-through dark:text-zinc-500" : s.state === "now" ? "font-semibold text-violet-700 dark:text-violet-300" : s.state === "done" ? "text-zinc-600 dark:text-zinc-400" : "text-zinc-400 dark:text-zinc-500"}`}
                      title={s.jira ? `${s.name} — Jira: ${s.jira}` : s.name}
                    >
                      {s.name}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
      </ol>
    </div>
  );
}

/** A stage's or step's dot: done (a check; ✗ when changes were asked for), now (working, asking, waiting outside), next (its number). */
function StageDot({ s, n, working, big = false }: { s: Workbench["stages"][number]; n: number; working: boolean; big?: boolean }) {
  const t = useT();
  const now = s.state === "now";
  // (a step's end as its panel shows it: failed ✗, skipped – — not a step at work, not one done)
  const tone = s.ended === "failed" ? "rose" : s.ended === "skipped" ? "skipped" : now ? (s.asking || s.waits === "merge" || s.waits === "approval" ? "amber" : s.waits ? "sky" : "violet") : s.state === "done" ? (s.verdict === "changes" ? "rose" : "done") : "next";
  return (
    <span
      aria-hidden
      title={s.ended === "failed" ? t("failed") : s.ended === "skipped" ? t("skipped") : now && s.waits ? waitLabel(s.waits, t) : undefined}
      className={`flex shrink-0 items-center justify-center rounded-full font-semibold ${big ? "size-7 text-xs" : "size-3.5 text-[8px]"} ${
        tone === "done"
          ? "bg-emerald-500 text-white dark:bg-emerald-600"
          : tone === "rose"
            ? "bg-rose-500 text-white"
            : tone === "skipped"
              ? `${big ? "border-2" : "border"} border-zinc-300 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400`
              : tone === "violet"
              ? `bg-violet-600 text-white ${big ? "shadow-[0_0_0_4px] shadow-violet-200 dark:shadow-violet-900/60" : "shadow-[0_0_0_2px] shadow-violet-200 dark:shadow-violet-900/60"}`
              : tone === "amber"
                ? `bg-amber-400 text-amber-950 ${big ? "shadow-[0_0_0_4px] shadow-amber-100 dark:shadow-amber-900/50" : ""}`
                : tone === "sky"
                  ? "border border-dashed border-sky-400 bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300"
                  : `${big ? "border-2" : "border"} border-zinc-200 bg-white text-zinc-400 dark:border-zinc-700 dark:bg-zinc-950`
      }`}
    >
      {tone === "done" ? (
        "✓"
      ) : tone === "rose" ? (
        "✗"
      ) : tone === "skipped" ? (
        "–"
      ) : now && s.asking ? (
        "?"
      ) : now && s.waits ? (
        s.waits === "merge" || s.waits === "approval" ? "⎇" : "⏳"
      ) : now && working ? (
        <span className="zeff-spinner zeff-spinner-sweep inline-block size-[60%] rounded-full border-2 border-current border-t-transparent" />
      ) : now ? (
        <span className="size-[35%] rounded-full bg-white" />
      ) : big ? (
        n
      ) : null}
    </span>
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
  // `optimistic`: shown as done at once (the button says what follows) and put back with the error if the server says no — a merge waits for GitLab
  const go = async (fn: () => Promise<{ ok: boolean; error?: string }>, ok: string, key = "", optimistic = false) => {
    setBusy(true);
    setDoing({ key, done: optimistic });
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
  const headline = headlineOf(wb, t);
  /** A button that moves the job: its words while it works, and once it has worked until the view has caught up. */
  const moving = (key: string, rest: string, work: string, after: string) => (doing?.key === key ? (doing.done ? <>{after}</> : <>{work}</>) : <>{rest}</>);
  return (
    <Box title={`➜ ${t("Next step")}`} tone="accent">
      <div className="space-y-2">
        <div className="text-sm font-semibold">{headline}</div>
        {/* (a todo on the ticket offers its merge — a colleague said it can be merged: merged here, and the job on into its next column) */}
        {wb.merge && (
          <div className="flex flex-wrap items-center gap-1.5" data-merge-offer>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || !!doing?.done}
              aria-busy={doing?.key === "merge" || undefined}
              title={wb.merge.then ? t("Merges {ref}, then the job goes on to {stage}", { ref: wb.merge.ref, stage: wb.merge.then }) : t("Merges {ref}", { ref: wb.merge.ref })}
              onClick={() => void go(() => postJson(JOB_MOVE, { rowId, what: "merge", todo: wb.merge!.todo, index: wb.merge!.index }), wb.merge!.then ? t("Merged — on to {stage}.", { stage: wb.merge!.then }) : t("Merged."), "merge", true)}
            >
              {moving("merge", `⎇ ${wb.merge.then ? t("Merge {ref} → {stage}", { ref: wb.merge.ref, stage: wb.merge.then }) : t("Merge {ref}", { ref: wb.merge.ref })}`, t("Merging …"), `⎇ ${t("Merged — updating …")}`)}
            </button>
            <span className="min-w-0 truncate text-xs text-zinc-500" title={wb.merge.text || undefined}>
              {wb.merge.todo ? t("From T-{id}: {text}", { id: wb.merge.todo, text: wb.merge.text }) : t("The job's merge request — its checks are through")}
            </span>
          </div>
        )}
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
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || !board} aria-busy={busy || undefined} onClick={() => void go(() => sendRow(rowId, board!), t("Sent to the agents."))}>
                🤖 {t("Send to the agents")}
              </button>
            </div>
          ) : (
            <p className="text-xs text-zinc-500">{t("There is no agent board yet.")}</p>
          ))}
        {wb.job && (state === "Eingang" || state === "Offen" || state === "Fehlgeschlagen") && (
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void go(() => moveJob(wb.job!.rowId, "Ready", state), t("Ready — the agents take it."))}>
              ▶ {state === "Fehlgeschlagen" ? t("Try again") : t("Hand it to the agents")}
            </button>
            {wb.stages.some((s) => s.name === "Planung") && state !== "Fehlgeschlagen" && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void go(() => moveJob(wb.job!.rowId, "Planung", state), t("The agent plans first."))}>
                📝 {t("Plan it first")}
              </button>
            )}
          </div>
        )}
        {/* (a merge request in Code Review: skip it — a colleague looked at the code already — and QA tests it at once; Code Review's worker is stopped) */}
        {wb.job && panel?.review && !!state && ["Code Review", "Zur Prüfung", "Rückfrage", "Fehlgeschlagen"].includes(state) && !panel.team?.reports.some((x) => x.name === "QA" && x.verdict) && (
          <div className="flex flex-wrap gap-1.5" data-skip-review>
            {(() => {
              // (Code Review has reported: on to QA; it hasn't: skipped — a colleague looked at the code already)
              const reported = !!panel.team?.reports.some((x) => x.name === "Code Review" && x.text);
              return (
                <button type="button" className={`btn btn-sm ${reported ? "btn-primary" : ""}`} disabled={busy || !!doing?.done} aria-busy={doing?.key === "skip" || undefined} title={reported ? t("QA tests it now") : t("Code Review is skipped — only QA tests it")} onClick={() => void go(() => moveJob(wb.job!.rowId, "QA", state), reported ? t("On to QA.") : t("On to QA — Code Review skipped."), "skip")}>
                  {moving("skip", reported ? `▶ ${t("Continue to QA")}` : `⏭ ${t("Skip Code Review → QA")}`, t("Moving on …"), `▶ ${t("QA — updating …")}`)}
                </button>
              );
            })()}
          </div>
        )}
        {/* (with a checker — its column, or it asked: its check approved by you, the job on to the next checker or into “Zur Prüfung”, where the merge is offered) */}
        {wb.job && !!state && (wb.job.gates.includes(state) || (state === "Rückfrage" && wb.job.gates.includes(wb.job.asking ?? ""))) && (
          <div className="flex flex-wrap gap-1.5" data-approve-check>
            {(() => {
              const gate = state === "Rückfrage" ? wb.job!.asking! : state;
              const next = wb.job!.gates[wb.job!.gates.indexOf(gate) + 1] ?? "Zur Prüfung";
              return (
                <button type="button" className="btn btn-primary btn-sm" disabled={busy || !!doing?.done} aria-busy={doing?.key === "approve" || undefined} title={t("What {stage} checked is enough: its worker stops, and the job goes on to {next}", { stage: gate, next })} onClick={() => void go(() => postJson(JOB_MOVE, { rowId: wb.job!.rowId, what: "approve" }), t("{stage} approved — on to {next}.", { stage: gate, next }), "approve")}>
                  {moving("approve", `✓ ${t("Approve {stage} → {next}", { stage: gate, next })}`, t("Approving …"), `✓ ${t("{stage} — updating …", { stage: next })}`)}
                </button>
              );
            })()}
          </div>
        )}
        {wb.job && panel && (panel.after ? (
          <>
            {/* (a stage after review: its own steps first — the implementation's work folded away below) */}
            {/* (a Jira draft waiting for you: shown, edited and posted under its step) */}
            <StageSteps rowId={wb.job.rowId} after={panel.after} jiraMove={panel.jiraMove} draft={<JiraDraft rowId={wb.job.rowId} panel={panel} />} />
            <Box title={t("Implementation")} open={false}>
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
                <button type="button" className="btn btn-primary btn-sm" disabled={busy || !!doing?.done} aria-busy={doing?.key === "next" || undefined} title={state === "Zur Prüfung" ? t("Zeff moves it there by itself once its merge request is merged") : t("Zeff moves it there by itself once every step is done")} onClick={() => void go(() => moveJob(wb.job!.rowId, next, state), t("On to {stage}.", { stage: next }), "next")}>
                  {moving("next", `→ ${next}`, t("Moving on …"), `→ ${t("{stage} — updating …", { stage: next })}`)}
                </button>
              ) : null;
            })()}
            <button type="button" className={`btn btn-sm ${wb.job.after.length && state === "Zur Prüfung" ? "" : "btn-primary"}`} disabled={busy || !!doing?.done} aria-busy={doing?.key === "done" || undefined} onClick={() => void go(() => moveJob(wb.job!.rowId, "Fertig", state), t("Done."), "done")}>
              {moving("done", `✓ ${t("Mark as done")}`, t("Marking as done …"), `✓ ${t("Done — updating …")}`)}
            </button>
            {/* (only the last checker needs another round: that column — not Ready, which starts at the planning; a merge request's review has no planning at all) */}
            {(() => {
              const last = panel?.team?.lastGate;
              return (
                <>
                  {last && (
                    <button type="button" className="btn btn-sm" disabled={busy || !!doing?.done} aria-busy={doing?.key === "again-last" || undefined} onClick={() => void go(() => moveJob(wb.job!.rowId, last, state), t("{stage} checks again.", { stage: last }), "again-last")}>
                      {moving("again-last", `↺ ${t("Another round of {stage}", { stage: last })}`, t("Handing it back …"), `↺ ${t("{stage} — updating …", { stage: last })}`)}
                    </button>
                  )}
                  {!panel?.review && (
                    <button type="button" className="btn btn-sm" disabled={busy || !!doing?.done} aria-busy={doing?.key === "again" || undefined} onClick={() => void go(() => moveJob(wb.job!.rowId, "Ready", state), t("Back to the agents."), "again")}>
                      {moving("again", `↺ ${last ? t("Another round from the start") : t("Another round")}`, t("Handing it back …"), `↺ ${t("Back to the agents — updating …")}`)}
                    </button>
                  )}
                </>
              );
            })()}
          </div>
        )}
      </div>
    </Box>
  );
}

/** What the next step's box says first: where the ticket stands and what is asked of you. */
function headlineOf(wb: Workbench, t: (s: string, v?: Record<string, string | number>) => string): string {
  const state = wb.job?.state;
  if (!wb.job) return t("Not with the agents yet");
  if (state === "Eingang" || state === "Offen") return t("Waiting in the inbox");
  if (state === "Ready") return t("Ready — the agents take it next");
  if (state === "Planung") return t("The agent is planning");
  if (state === "Plan prüfen") return t("Check the plan");
  if (state === "Rückfrage") return t("An agent asks you something");
  if (state === "Zur Prüfung") return t("Your review: test it, deliver it");
  if (state === "Fertig") return t("Done");
  if (state === "Fehlgeschlagen") return t("It failed — see why, then try again");
  if (state && wb.job.after.includes(state)) return t("{stage}: its steps", { stage: state });
  return t("{stage}: at work", { stage: state ?? "" });
}

/** A read of the ticket failed while it was shown: it stays as it was, and this says so (Zeff tries again by itself). */
export function StaleNote({ error }: { error: string }) {
  const t = useT();
  return (
    <p role="status" className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
      {t("Couldn't refresh — shown as it was; trying again.")} <span className="text-amber-700/70 dark:text-amber-400/70">{error}</span>
    </p>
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
  source: { icon: "📎", dot: "bg-teal-500" },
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
      { id: "sources", label: `📎 ${t("Sources")}`, kinds: ["source"] },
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
              className={filter === x.id ? `${PILL} border-violet-400 bg-violet-50 text-violet-800 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-300` : PILL_QUIET}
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
  const [fixing, setFixing] = useState<string | null>(null);
  const load = useCallback(async (check = false) => {
    if (check) setChecking(true);
    const r = await postJson<{ tools: NonNullable<typeof tools> }>("/api/workspace/read", { what: "tools", rowId, check });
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
          {l.fix && (
            <button
              type="button"
              disabled={fixing === l.name}
              onClick={() => {
                setFixing(l.name);
                void fixJobToolAction(rowId, l.name).then((r) => {
                  setFixing(null);
                  toast(r.ok ? r.message : (r.error ?? t("That didn't work.")), { tone: r.ok ? "ok" : "error" });
                  void load();
                });
              }}
              title={l.fix === "set-up" ? t("Adds it to the agent's program for this project only — then you sign in") : t("A browser opens on this computer to sign in")}
              className={PILL_QUIET}
            >
              {fixing === l.name ? "…" : l.fix === "set-up" ? t("Set up {name}", { name: l.name }) : t("Sign in")}
            </button>
          )}
        </span>
      ))}
      <span className="ml-auto flex items-center gap-1.5">
        <button
          type="button"
          disabled={checking}
          onClick={() => void load(true)}
          title={t("Connects to each tool now and shows how it stands")}
          className={PILL_QUIET}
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
    notifyChanged();
  };
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void go()}
      title={t("The AI reads the open comments again: do they ask the agent for changes? Then it offers to send the job back into implementation.")}
      className={PILL_QUIET}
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
        {x.todos?.map((n) => (
          <a key={n} href={`/t/${n}`} className="text-indigo-600 hover:underline dark:text-indigo-400">
            → T-{n}
          </a>
        ))}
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
