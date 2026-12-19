"use client";

import { useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import type { StepWhat } from "../after-stages";
import type { JobPanel as JobPanelData } from "../jobs";
import { notifyChanged } from "./job/use-job-act";
import { useWorkingPulse } from "./job/use-working-pulse";
import { postJson, warmUp } from "./job/post-json";
import { Notice } from "./job/notice";
import { BasicAuthForm, EnvForm, LoginForm, RepoEnvironments } from "./repo-environments";
import { PipelineProgress } from "./pipeline-progress";
import { ActivityList } from "./activity-list";

/** The offer's button: create the ticket (not in Jira yet), take it over, move it, or both. */
export function jiraOfferLabel(m: NonNullable<JobPanelData["jiraMove"]>, t: (s: string, v?: Record<string, string | number>) => string): string {
  if (m.create) return t("Create in Jira");
  if (m.assign && m.to) return t("Assign to me and move to “{to}”", { to: m.to });
  if (m.assign) return t("Assign to me in Jira");
  return t("Move in Jira to “{to}”", { to: m.to ?? "" });
}

/**
 * A job in a stage after review (after-stages.ts): its steps in order — done, at work, waiting for you, failed — each with what it found and
 * what you can do (tick it off, start it anew, skip it). And the offer to move the Jira ticket where the board says it belongs now.
 */
export function StageSteps({ rowId, after, jiraMove, draft }: { rowId: number; after?: JobPanelData["after"]; jiraMove?: JobPanelData["jiraMove"]; /** The Jira draft waiting for you — shown under its step. */ draft?: React.ReactNode }) {
  const t = useT();
  // (your click shows at once — the board catches up after)
  const [mine, setMine] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // (what the board shows catching up with your click: the click's own state is dropped — a new state of the steps, or a new offer, is the board's)
  const shown = JSON.stringify(after?.steps.map((s) => [s.key, s.s]));
  const [seen, setSeen] = useState(shown);
  if (seen !== shown) {
    setSeen(shown);
    setMine({});
  }
  const offer = `${jiraMove?.from ?? ""}>${jiraMove?.to ?? ""}`;
  const [moved, setMoved] = useState<string | null>(null);
  const working = !!after?.steps.some((s) => s.s === "running" || s.s === "waiting");
  // (while a step works or waits for its check, the card reads itself again now and then)
  useWorkingPulse(working, 8000);
  // (the routes a click goes to are compiled when the box shows — not at the click, where the first one took half a minute)
  useEffect(() => {
    for (const u of ["/api/workspace/step", "/api/workspace/jira-move"]) warmUp(u);
  }, []);
  const step = async (key: string, what: StepWhat, optimistic: string, v?: { assignee?: string; comment?: string; instruction?: string; skip?: boolean; requestId?: string }) => {
    setBusy(`${key}:${what}`);
    setMine((m) => ({ ...m, [key]: optimistic }));
    // (the card in its new column at once — a step that sends the job on or back)
    const goes = what === "on" ? after?.next : what === "back" || (what === "fix" && after?.steps.find((x) => x.key === key)?.fix === "back") ? after?.back : undefined;
    if (goes) window.dispatchEvent(new CustomEvent("ws-preview-status", { detail: { rowId, propId: "job_status", name: goes } }));
    const r = await postJson<{ said?: string; state?: string | null }>("/api/workspace/step", { rowId, key, what, v }, t("That didn't reach Zeff — try again."));
    if (!r.ok) {
      setMine((m) => ({ ...m, [key]: "" }));
      toast(r.error, { tone: "error" });
    } else {
      // (the step as it stands now — not spinning on until the board has read itself again)
      if (r.state) setMine((m) => ({ ...m, [key]: r.state! }));
      if (r.said) toast(r.said, { tone: "ok" });
    }
    setBusy(null);
    notifyChanged();
  };
  const moveJira = async () => {
    setBusy("jira");
    setMoved(offer);
    const r = await postJson<{ done: string }>("/api/workspace/jira-move", { rowId }, t("That didn't reach Zeff — try again."));
    if (!r.ok) {
      setMoved(null);
      toast(r.error, { tone: "error" });
    } else toast(r.done, { tone: "ok" });
    setBusy(null);
    notifyChanged();
  };
  const icon = (s: string) => (s === "done" ? "✓" : s === "skipped" ? "⤼" : s === "failed" ? "✗" : s === "running" ? null : s === "waiting" ? "⏳" : "○");
  const tone = (s: string) =>
    s === "done" ? "text-emerald-700 dark:text-emerald-400" : s === "failed" ? "text-rose-700 dark:text-rose-400" : s === "skipped" ? "text-zinc-400 line-through" : s === "running" || s === "waiting" ? "text-violet-700 dark:text-violet-300" : "text-zinc-700 dark:text-zinc-300";
  const kindLabel = (k: string) => (k === "reachable" ? t("check") : k === "agent" ? t("agent") : k === "jira-draft" ? t("Jira draft") : k === "handoff" ? t("Jira") : k === "feedback" ? t("Jira · Teams · mail") : t("by you"));
  return (
    <div className="space-y-1.5">
      {jiraMove && moved !== offer && (
        <Notice tone="sky" className="flex flex-wrap items-center gap-2">
          <span className="flex-1">
            {jiraMove.create
              ? jiraMove.ticket
                ? t("Jira doesn't know {ticket} — the board says “{to}”.", { ticket: jiraMove.ticket, to: jiraMove.to ?? "" })
                : t("This job has no Jira ticket yet — the board says “{to}”.", { to: jiraMove.to ?? "" })
              : jiraMove.to
              ? jiraMove.from
                ? t("Jira still says “{from}” — the board says “{to}” now.", { from: jiraMove.from, to: jiraMove.to })
                : t("The board says “{to}” in Jira now.", { to: jiraMove.to })
              : t("{ticket} isn't yours in Jira yet.", { ticket: jiraMove.ticket })}
          </span>
          <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === "jira" || undefined} onClick={() => void moveJira()}>
            {jiraMove.create ? "＋" : "⇢"} {jiraOfferLabel(jiraMove, t)}
          </button>
        </Notice>
      )}
      {after && (
        <div className="rounded-md bg-white p-2 ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800">
          <div className="mb-1 flex items-baseline gap-2 text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300">
            {after.stage}
            <span className="font-normal tracking-normal text-zinc-400 normal-case">{t("then: {next}", { next: after.next })}</span>
          </div>
          <ol className="space-y-1">
            {after.steps.map((s) => {
              const state = mine[s.key] || s.s;
              const ic = icon(state);
              return (
                <li key={s.key} className="zeff-chat-in relative flex items-start gap-x-2 text-sm">
                  <span className={`w-4 shrink-0 text-center ${tone(state)}`} aria-hidden>
                    {ic ?? <span className="zeff-spinner zeff-spinner-sweep inline-block size-3 rounded-full border-2 border-current border-t-transparent" />}
                  </span>
                  <span className={`min-w-0 flex-1 ${tone(state)}`}>
                    {s.kind === "manual" ? (
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input type="checkbox" className="size-3.5 accent-emerald-600" checked={state === "done"} disabled={!!busy} onChange={(e) => void step(s.key, e.target.checked ? "tick" : "untick", e.target.checked ? "done" : "open")} />
                        {s.name}
                      </label>
                    ) : (
                      s.name
                    )}
                    <span className="ml-1.5 text-xs text-zinc-400">{kindLabel(s.kind)}</span>
                    {s.note && <span className="block text-xs [overflow-wrap:anywhere] text-zinc-500">{s.note}</span>}
                    {/* (an agent's step that ended: its whole report, to open — the note is only its first line) */}
                    {s.report && state !== "running" && (
                      <details className="mt-1 text-xs text-zinc-600 dark:text-zinc-400" data-step-report={s.key}>
                        <summary className="cursor-pointer text-zinc-500 select-none hover:text-zinc-700 dark:hover:text-zinc-300">{t("Whole report")}</summary>
                        <div className="mt-1 max-h-96 overflow-auto rounded bg-zinc-50 p-2 whitespace-pre-wrap [overflow-wrap:anywhere] ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800">{s.report}</div>
                      </details>
                    )}
                    {/* (an agent's step at work: what it does, open in a box — its log's last steps, the newest in sight as they come) */}
                    {state === "running" && s.run !== undefined && (
                      <span className="mt-1 block rounded bg-zinc-50 p-1.5 text-xs text-zinc-600 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-400 dark:ring-zinc-800" data-step-activity={s.key}>
                        <span className="mb-1 flex items-baseline gap-1.5 text-[11px] font-semibold text-violet-700 dark:text-violet-300">
                          {t("What the agent is doing")}
                          <span className="font-normal text-zinc-400">W-{s.run}</span>
                        </span>
                        <ActivityList steps={s.activity ?? []} live />
                      </span>
                    )}
                    {s.kind === "reachable" && s.deploy?.mr && state !== "skipped" && (
                      <span className="mt-1 flex flex-col text-zinc-700 dark:text-zinc-300">
                        <span className="flex flex-wrap items-center gap-1.5 text-xs">
                          <a href={s.deploy.mr.url} target="_blank" rel="noreferrer" className="truncate underline" title={s.deploy.mr.title}>
                            {s.deploy.host === "github" ? "#" : "!"}
                            {s.deploy.mr.iid} {s.deploy.mr.title.slice(0, 70)} ↗
                          </a>
                          <span className={`rounded px-1 ${s.deploy.mr.state === "merged" ? "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300" : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"}`}>{s.deploy.mr.state === "merged" ? t("merged into {main}", { main: s.deploy.main }) : t("open")}</span>
                          {s.deploy.mr.state === "opened" && (
                            <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} aria-busy={busy === `${s.key}:merge` || undefined} onClick={() => void step(s.key, "merge", "waiting")}>
                              {busy === `${s.key}:merge` ? t("Merging …") : `⎇ ${t("Merge into {main}", { main: s.deploy.main })}`}
                            </button>
                          )}
                        </span>
                        <DeployPhases d={s.deploy} done={state === "done"} />
                        <PipelineProgress host={s.deploy.host} project={s.deploy.project} iid={s.deploy.mr.iid} initial={s.deploy.pipeline} merged={s.deploy.mr.state === "merged"} />
                      </span>
                    )}
                    {s.kind === "reachable" && s.setup && state !== "done" && (
                      <EnvForm repoId={s.setup.repo} rowId={rowId} compact env={{ ...(s.setup.envId ? { id: s.setup.envId } : {}), kind: "test", label: "Test", url: s.setup.url, user: s.setup.user, hasPassword: s.setup.hasPassword }} logins={s.setup.logins} />
                    )}
                    {s.login &&
                      state === "waiting" &&
                      (s.login.kind === "all" ? (
                        // (the whole environment to change — addresses, both basic auths, the CMS logins; then the step again)
                        <span className="mt-1 block space-y-1.5 rounded-md bg-zinc-50 p-2 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800">
                          <RepoEnvironments repoId={s.login.repo} />
                          <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} aria-busy={busy === `${s.key}:retry` || undefined} onClick={() => void step(s.key, "retry", "running")}>
                            ↻ {t("Run the step again")}
                          </button>
                        </span>
                      ) : s.login.kind === "basic-frontend" || s.login.kind === "basic-backend" ? (
                        <BasicAuthForm repoId={s.login.repo} envId={s.login.env} which={s.login.kind === "basic-backend" ? "backend" : "frontend"} url={s.login.url} user={s.login.basic?.user} hasPassword={s.login.basic?.hasPassword} rowId={rowId} stepKey={s.key} />
                      ) : (
                        <LoginForm repoId={s.login.repo} envId={s.login.env} envs={s.login.envs} kind={s.login.kind} url={s.login.url} rowId={rowId} stepKey={s.key} />
                      ))}
                    {s.kind === "jira-draft" && ((state === "waiting" && !s.login) || state === "done") && draft}
                    {s.kind === "handoff" && state === "waiting" && <Handoff s={s} busy={!!busy} onGo={(v) => void step(s.key, "handoff", "running", v)} />}
                    {!!s.perm?.length && state === "running" && (
                      <span className="mt-1 flex flex-col gap-1 rounded-md bg-amber-50 p-2 text-xs ring-1 ring-amber-200 dark:bg-amber-950/40 dark:ring-amber-900">
                        <span className="font-medium">{t("The agent asks for your permission — it waits for it:")}</span>
                        {s.perm.map((p) => (
                          <span key={p.requestId} className="flex flex-col gap-1">
                            <code className="[overflow-wrap:anywhere]">{p.text}</code>
                            <span className="flex gap-1">
                              <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => void step(s.key, "allow", "running", { requestId: p.requestId })}>
                                ✓ {t("Allow")}
                              </button>
                              <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void step(s.key, "deny", "running", { requestId: p.requestId })}>
                                ✗ {t("Deny")}
                              </button>
                            </span>
                          </span>
                        ))}
                      </span>
                    )}
                    {s.toSetup && (state === "done" || state === "failed") && <ToSetup s={s} busy={busy} onGo={(text) => void step(s.key, "setup", "running", { instruction: text })} />}
                    {s.kind === "feedback" && state === "waiting" && <Feedback s={s} next={after.next} back={after.back} busy={busy} onGo={(what, v) => void step(s.key, what, what === "wait" ? "waiting" : "done", v)} />}
                  </span>
                  {s.kind !== "manual" && s.kind !== "feedback" && s.kind !== "handoff" && (state === "failed" || state === "waiting" || state === "running" || state === "skipped") && (
                    // (pinned to the row's top right — the step's text and forms keep their width, nothing jumps when they come and go)
                    <span className="absolute top-0 right-0 z-10 flex gap-1 rounded-md bg-white/90 pl-2 backdrop-blur-sm dark:bg-zinc-950/90">
                      {state === "failed" && s.fix && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={!!busy}
                          aria-busy={busy === `${s.key}:fix` || undefined}
                          onClick={() => void step(s.key, "fix", "failed")}
                          title={s.fix === "back" ? t("Its findings go back into implementation — the change is made, then checked again") : t("Zeff looks into why it failed and repairs that (the agents' instructions, their tools, the test system) — then “Again”")}
                        >
                          🩹 {t("Fix")}
                        </button>
                      )}
                      {s.approve?.length ? (
                        <div className="flex flex-col gap-1 text-sm">
                          <span className="font-medium">{t("A safety check refused this — approve it and the step goes on from where it stood:")}</span>
                          <ul className="list-disc pl-5">
                            {s.approve.map((b, i) => (
                              <li key={i}>
                                {b.action || b.tool}
                                {b.why ? <span className="text-muted"> — {b.why}</span> : null}
                              </li>
                            ))}
                          </ul>
                          <button type="button" className="btn btn-sm btn-primary self-start" disabled={!!busy} aria-busy={busy === `${s.key}:approve` || undefined} onClick={() => void step(s.key, "approve", "running")} title={t("Allows exactly these actions for this step — it runs again and does them; what it did before stays")}>
                            ✓ {t("Approve and continue")}
                          </button>
                        </div>
                      ) : null}
                      {state === "failed" && (s.kind === "agent" || s.kind === "jira-draft") && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!!busy}
                          aria-busy={busy === `${s.key}:accept` || undefined}
                          onClick={() => void step(s.key, "accept", "done")}
                          title={t("Count it as done with its gaps: the next steps run (check, Jira comment, screenshots) and take its open points along as known gaps")}
                        >
                          → {t("Continue anyway")}
                        </button>
                      )}
                      {(state === "failed" || state === "skipped" || (state === "waiting" && (s.kind === "reachable" || s.kind === "agent"))) && (
                        <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === `${s.key}:retry` || undefined} onClick={() => void step(s.key, "retry", "running")}>
                          ↻ {s.kind === "reachable" ? t("Check now") : t("Again")}
                        </button>
                      )}
                      {state === "running" && (s.kind === "agent" || s.kind === "jira-draft") && (
                        <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === `${s.key}:stop` || undefined} onClick={() => void step(s.key, "stop", "failed")} title={t("Stop the agent — “Again” starts it anew")}>
                          ■ {t("Stop")}
                        </button>
                      )}
                      {(s.kind === "agent" || (s.kind === "jira-draft" && !(state === "waiting" && !s.login))) && s.login?.kind !== "all" && (
                        <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === `${s.key}:logins` || undefined} onClick={() => void step(s.key, "logins", "waiting")} title={t("Stop the agent and change the test system's addresses and logins — then run the step again")}>
                          🔑 {t("Logins")}
                        </button>
                      )}
                      {state !== "skipped" && (
                        <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === `${s.key}:skip` || undefined} onClick={() => void step(s.key, "skip", "skipped")} title={t("Count this step as done without it")}>
                          {t("Skip")}
                        </button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

type StepView = NonNullable<JobPanelData["after"]>["steps"][number];

/** Where the change is on its way to test, as a chain: merged → main's pipeline → deployed to test (waited for — hourly, say) → test answers. */
function DeployPhases({ d, done }: { d: NonNullable<StepView["deploy"]>; done: boolean }) {
  const t = useT();
  const merged = d.mr?.state === "merged";
  const p = d.pipeline?.status ?? "";
  const pipeOk = merged && p === "success";
  const pipeRuns = merged && /^(created|waiting_for_resource|preparing|pending|running|scheduled)$/.test(p);
  const rolled = !!d.rollout?.done || (done && pipeOk);
  const at = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
  const phases: { label: string; s: "done" | "now" | "open" | "failed"; title?: string }[] = [
    { label: t("Merged"), s: merged ? "done" : "now", title: merged ? at(d.mergedAt) : undefined },
    { label: t("Pipeline"), s: !merged ? "open" : pipeOk ? "done" : p === "failed" || p === "canceled" ? "failed" : "now" },
    { label: t("Deploy to test"), s: !pipeOk ? "open" : rolled ? "done" : "now", title: d.rollout?.at ? t("Test was deployed {at}", { at: at(d.rollout.at) }) : undefined },
    { label: t("Test answers"), s: done ? "done" : rolled ? "now" : "open" },
  ];
  const look = (s: string) => (s === "done" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : s === "now" ? "bg-violet-100 text-violet-800 ring-1 ring-violet-300 dark:bg-violet-950 dark:text-violet-200 dark:ring-violet-800" : s === "failed" ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300" : "bg-zinc-100 text-zinc-500 dark:bg-zinc-800");
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
      {phases.map((x, i) => (
        <span key={x.label} className="inline-flex items-center gap-1">
          {i > 0 && <span className="text-zinc-300">→</span>}
          <span className={`rounded px-1.5 py-0.5 ${look(x.s)}`} title={x.title}>
            {x.s === "done" ? "✓ " : x.s === "now" ? (pipeRuns && i === 1 ? "⟳ " : "⏳ ") : x.s === "failed" ? "✗ " : ""}
            {x.label}
            {i === 2 && x.s === "now" && d.rollout?.at ? ` · ${t("test: {at}", { at: at(d.rollout.at) })}` : ""}
          </span>
        </span>
      ))}
    </span>
  );
}

/** The ticket to a colleague: who as suggested (yours to change — the project's people to pick from), a comment with it, then out. */
function Handoff({ s, busy, onGo }: { s: StepView; busy: boolean; onGo: (v: { assignee: string; comment: string }) => void }) {
  const t = useT();
  const [who, setWho] = useState(s.assignee ?? "");
  const [comment, setComment] = useState(s.comment ?? "");
  const list = `handoff-${s.key}`;
  return (
    <span className="mt-1 flex flex-col gap-1 text-zinc-700 dark:text-zinc-300">
      <span className="flex flex-wrap items-center gap-1.5">
        <input className="input input-sm min-w-0 flex-1" list={list} value={who} placeholder={t("Who tests it?")} aria-label={t("Who tests it?")} onChange={(e) => setWho(e.target.value)} />
        <datalist id={list}>
          {(s.people ?? []).map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !who.trim()} onClick={() => onGo({ assignee: who.trim(), comment })}>
          ⇢ {t("Hand over in Jira")}
        </button>
      </span>
      <textarea className="input min-h-14 text-xs" value={comment} placeholder={t("A comment with it (optional)")} aria-label={t("A comment with it (optional)")} onChange={(e) => setComment(e.target.value)} />
    </span>
  );
}

/**
 * Waiting for the feedback: what came (Jira, Teams, mail) and what the AI makes of it — suggested, never done by itself: on into the next stage,
 * or back into implementation with the wishes (yours to change). Without a suggestion yet you can decide anyway.
 */
/** A check that ended: back to the step before it that sets things up — with what is missing (what it found, to change or add to). */
function ToSetup({ s, busy, onGo }: { s: { key: string; toSetup?: { name: string; missing: string[] } }; busy: string | null; onGo: (text: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState((s.toSetup?.missing ?? []).map((m) => `- ${m}`).join("\n"));
  const name = s.toSetup?.name ?? "";
  if (!open)
    return (
      <button type="button" className={`btn btn-sm mt-1 ${s.toSetup?.missing.length ? "btn-primary" : ""}`} disabled={!!busy} onClick={() => setOpen(true)} title={t("Something isn't set up on the test system: the step before sets it up, then this one checks again")}>
        ↺ {t("Back to “{step}”", { step: name })}
      </button>
    );
  return (
    <span className="mt-1 flex flex-col gap-1">
      <textarea className="input min-h-16 text-xs" value={text} aria-label={t("What is missing in the setup?")} placeholder={t("What is missing in the setup?")} onChange={(e) => setText(e.target.value)} />
      <span className="flex gap-1">
        <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || !text.trim()} aria-busy={busy === `${s.key}:setup` || undefined} onClick={() => onGo(text)}>
          ↺ {t("Send back to “{step}”", { step: name })}
        </button>
        <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => setOpen(false)}>
          {t("Cancel")}
        </button>
      </span>
    </span>
  );
}

function Feedback({ s, next, back, busy, onGo }: { s: StepView; next: string; back: string; busy: string | null; onGo: (what: "on" | "back" | "wait", v?: { instruction: string; skip?: boolean }) => void }) {
  const t = useT();
  const [wish, setWish] = useState(s.instruction ?? "");
  const [writing, setWriting] = useState(false);
  const [skip, setSkip] = useState(false);
  // (a new suggestion from the AI replaces what the box held)
  const [seenWish, setSeenWish] = useState(s.instruction ?? "");
  if (seenWish !== (s.instruction ?? "")) {
    setSeenWish(s.instruction ?? "");
    setWish(s.instruction ?? "");
  }
  const backOpen = s.suggest === "back" || writing;
  return (
    <span className="mt-1 flex flex-col gap-1 text-zinc-700 dark:text-zinc-300">
      {!!s.heard?.length && (
        <span className="flex flex-col gap-0.5 border-l-2 border-zinc-200 pl-2 text-xs dark:border-zinc-700">
          {s.heard.map((h, i) => (
            <span key={i} className="[overflow-wrap:anywhere]">
              <span className="text-zinc-400">
                {h.where} · {h.by}:
              </span>{" "}
              {h.text.split("\n")[0].slice(0, 160)}
            </span>
          ))}
        </span>
      )}
      {s.suggest && (
        <span className={`rounded px-2 py-1 text-xs font-medium ${s.suggest === "on" ? "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900" : "bg-amber-50 text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900"}`}>
          {s.suggest === "on" ? t("Suggested: on to {stage}", { stage: next }) : t("Suggested: back into implementation")}
        </span>
      )}
      {backOpen && <textarea className="input min-h-16 text-xs" value={wish} placeholder={t("What should be changed?")} aria-label={t("What should be changed?")} onChange={(e) => setWish(e.target.value)} />}
      {backOpen && (
        <label className="flex items-center gap-1.5 text-xs" title={t("Small changes: the round comes straight back to you, no code review and QA agent checks it")}>
          <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
          {t("Without code review and QA")}
        </label>
      )}
      <span className="flex flex-wrap gap-1">
        <button type="button" className={`btn btn-sm ${s.suggest === "on" ? "btn-primary" : ""}`} disabled={!!busy} onClick={() => onGo("on")}>
          → {t("On to {stage}", { stage: next })}
        </button>
        <button type="button" className={`btn btn-sm ${s.suggest === "back" ? "btn-primary" : ""}`} disabled={!!busy || (backOpen && !wish.trim())} onClick={() => (backOpen ? onGo("back", { instruction: wish, ...(skip ? { skip: true } : {}) }) : setWriting(true))}>
          {busy?.endsWith(":back") ? <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent align-[-2px]" aria-hidden /> : "↺"} {busy?.endsWith(":back") ? t("Sending it back …") : t("Back to {stage}", { stage: back })}
        </button>
        {s.suggest && (
          <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => onGo("wait")}>
            {t("Keep waiting")}
          </button>
        )}
      </span>
    </span>
  );
}
