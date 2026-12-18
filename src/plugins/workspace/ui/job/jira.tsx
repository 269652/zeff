"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Markdown } from "@/components/Markdown";
import { MentionTextarea } from "@/components/MentionTextarea";
import { toast } from "@/components/Toaster";
import { setJobReportDraftAction, setJobReportShotAction } from "../../actions/pages";
import type { JobPanel as JobPanelData } from "../../jobs";
import { Linked } from "./delivery";
import { postJson } from "./post-json";
import { notifyChanged } from "./use-job-act";

/** A stage's Jira draft waits for you (its step shows it — the delivery box doesn't again). */
export const draftWaits = (panel: JobPanelData) => !!panel.after?.steps.some((s) => s.kind === "jira-draft" && s.s === "waiting");

/**
 * The Jira draft of a stage, where its step is: the screenshots, the comment (read, edit — @Name mentions someone) and the button that
 * posts it. Nothing while no draft waits.
 */
export function JiraDraft({ rowId, panel }: { rowId: number; panel: JobPanelData }) {
  const t = useT();
  const [posting, setPosting] = useState(false);
  // (whom the comment pings: picked from the ticket's project's people — @Name before it, a Jira mention)
  const [ping, setPing] = useState<string[]>([]);
  // (where it goes: Jira's ticket — or Teams, to the people picked)
  const [via, setVia] = useState<"jira" | "teams">("jira");
  const people = panel.after?.steps.find((s) => s.kind === "jira-draft" && s.s === "waiting")?.people ?? [];
  const at = panel.delivery?.status === "open" ? panel.delivery.ops.find((o) => o.type === "jira-report")?.at : undefined;
  // (posted: where it went — the comment on Jira, its link)
  // (sent in the background — what went out comes with the card)
  const sentNow = panel.jira?.posting?.state === "done" ? panel.jira.posting.done ?? [] : null;
  const done = sentNow || (panel.after?.steps.some((s) => s.kind === "jira-draft" && s.s === "done") && panel.jira?.reported);
  if (done && panel.jira)
    return (
      <span className="mt-1 block space-y-1">
        {sentNow && !panel.jira.reported && sentNow.map((line, i) => <span key={i} className="block text-xs text-emerald-800 dark:text-emerald-300">✓ <Linked text={line} /></span>)}
        <JiraReport jira={panel.jira} head={panel.head} />
      </span>
    );
  // (on its way: the draft is the messages being sent now — said so, not a box that went away)
  if (panel.jira?.posting?.state === "running" && at === undefined) return <span className="mt-1 block text-xs text-amber-700 dark:text-amber-300">⏳ {t("Sending …")}</span>;
  if (!panel.jira?.draft || at === undefined || !draftWaits(panel)) return null;
  const jira = panel.jira;
  // (through its route, in the background: the click answers at once and the card shows it on its way, then sent — or what failed;
  // a Teams message through the automation Chrome may take a while, and nobody waits at a turning button or loses the answer on the way)
  const post = async () => {
    setPosting(true);
    const r = await postJson<{ done: string[] }>("/api/workspace/job-deliver", { rowId, only: [at], expect: { type: "jira-report" }, mention: ping, via, background: true });
    if (!r.ok) toast(r.error, { tone: "error" });
    else toast(t("Sending … the card shows when it is there."), { tone: "ok" });
    setPosting(false);
    notifyChanged();
  };
  const busy = posting || jira.posting?.state === "running";
  return (
    <span className="mt-1 block space-y-1.5 rounded-md bg-white p-2 text-xs text-zinc-700 ring-1 ring-indigo-200 dark:bg-zinc-950 dark:text-zinc-200 dark:ring-indigo-900">
      <JiraShots rowId={rowId} jira={jira} />
      <span className="inline-flex overflow-hidden rounded-md ring-1 ring-zinc-300 dark:ring-zinc-700" role="radiogroup" aria-label={t("Send via")} data-draft-channels>
        {(["jira", "teams"] as const).map((v) => (
          <button key={v} type="button" role="radio" aria-checked={via === v} className={`px-2 py-0.5 ${via === v ? "bg-indigo-600 text-white" : "hover:bg-zinc-50 dark:hover:bg-zinc-900"}`} onClick={() => setVia(v)}>
            {v === "jira" ? "Jira" : "Teams"}
          </button>
        ))}
      </span>
      {people.length > 0 && (
        <span className="flex flex-wrap items-center gap-1" data-draft-ping>
          <span className="text-zinc-500">{t("Ping:")}</span>
          {people.slice(0, 12).map((p) => {
            const on = ping.includes(p);
            return (
              <button key={p} type="button" aria-pressed={on} className={`rounded-full px-2 py-0.5 ring-1 ${on ? "bg-indigo-600 text-white ring-indigo-600" : "ring-zinc-300 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-900"}`} onClick={() => setPing(on ? ping.filter((x) => x !== p) : [...ping, p])}>
                @{p}
              </button>
            );
          })}
        </span>
      )}
      {jira.posting?.state === "error" && (
        <span className="block rounded bg-red-50 p-1.5 text-red-800 ring-1 ring-red-200 dark:bg-red-950/30 dark:text-red-300 dark:ring-red-900">
          {t("Sending failed:")} {jira.posting.error}
        </span>
      )}
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void post()}>
        {busy ? t("Posting …") : via === "teams" ? `💬 ${t("Send in Teams to {who}", { who: ping.join(", ") || "…" })}` : `🎫 ${t("Post to {ticket}", { ticket: jira.ticket })}`}
      </button>
    </span>
  );
}

/**
 * The report for the Jira ticket before it goes: QA's screenshots (a click opens one big) and the comment — edit it here; your text is
 * posted as you wrote it ("Zeff's draft" writes it anew). `place`: where it goes when that isn't Jira (a merge request's review: GitLab, GitHub).
 */
export function JiraShots({ rowId, jira, place }: { rowId: number; jira: NonNullable<JobPanelData["jira"]>; place?: string }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(jira.draft?.body ?? "");
  const [draft, setDraft] = useState(jira.draft);
  const [big, setBig] = useState<string | null>(null);
  // The server's draft as plain values: a caller may make its draft object anew with every render (the review card does) — that must
  // not count as the server having said something new.
  const serverKey = `${jira.draft?.edited ? 1 : 0}:${jira.draft?.body ?? ""}`;
  // What the server showed when you saved: still what it shows until it has the new text — taking it over would put your old text back.
  const superseded = useRef<string | null>(null);
  const saving = useRef(false);
  useEffect(() => {
    if (editing || saving.current) return;
    if (superseded.current === serverKey) return;
    superseded.current = null;
    setDraft(jira.draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- jira.draft is what serverKey says; the server's draft is taken over while you don't edit it
  }, [serverKey, editing]);
  const [removed, setRemoved] = useState<string[]>(jira.removed ?? []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the server's list taken over
    setRemoved(jira.removed ?? []);
  }, [jira.removed]);
  const src = (name: string) => `/api/workspace/job-shots/${rowId}/${encodeURIComponent(name)}`;
  // A screenshot out of the report (or back in): at once — back if the server says no.
  const toggle = async (name: string, keep: boolean) => {
    const before = removed;
    setRemoved(keep ? removed.filter((x) => x !== name) : [...removed, name]);
    saving.current = true;
    const r = await setJobReportShotAction(rowId, name, keep).finally(() => (saving.current = false));
    if (!r.ok) {
      setRemoved(before);
      return toast(r.error ?? t("That didn't work."), { tone: "error" });
    }
    setRemoved(r.removed);
    superseded.current = serverKey;
    setDraft((d) => (d ? { body: r.body, edited: r.edited } : d));
    // (the report step's button says how many go)
    notifyChanged();
  };
  const kept = jira.shots.length - jira.shots.filter((s) => removed.includes(s)).length;
  const save = async (body: string | null) => {
    const before = draft;
    // At once: shown as saved — back if the server says no.
    if (body !== null) setDraft({ body, edited: true });
    saving.current = true;
    setEditing(false);
    const r = await setJobReportDraftAction(rowId, body).finally(() => (saving.current = false));
    if (!r.ok) {
      setDraft(before);
      return toast(r.error ?? t("That didn't work."), { tone: "error" });
    }
    superseded.current = serverKey;
    setDraft({ body: r.body, edited: r.edited });
    toast(body === null ? t("Zeff's draft again.") : t("Saved — posted as you wrote it."), { tone: "ok" });
  };
  return (
    <div className="space-y-1.5 border-t border-indigo-100 pt-1.5 dark:border-indigo-900">
      {jira.shots.length > 0 && (
        <div>
          <div className="mb-1 font-medium text-zinc-600 dark:text-zinc-300">
            📷 {t("Screenshots of the test run")} · {kept === jira.shots.length ? jira.shots.length : place ? t("{n} of {all} go to {place}", { n: kept, all: jira.shots.length, place }) : t("{n} of {all} go to Jira", { n: kept, all: jira.shots.length })}
          </div>
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
            {jira.shots.map((s) => {
              const out = removed.includes(s);
              return (
                <div key={s} className={`relative overflow-hidden rounded ring-1 ${out ? "ring-zinc-200 opacity-40 dark:ring-zinc-800" : "ring-zinc-200 hover:ring-indigo-400 dark:ring-zinc-700"}`}>
                  <button type="button" onClick={() => setBig(s)} className="block w-full cursor-zoom-in" title={s}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- a local screenshot, served as it is */}
                    <img src={src(s)} alt={s} loading="lazy" className={`aspect-video w-full bg-zinc-50 object-cover object-top dark:bg-zinc-900 ${out ? "grayscale" : ""}`} />
                    <div className={`truncate px-1 py-0.5 text-left text-[10px] text-zinc-500 ${out ? "line-through" : ""}`}>{s}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggle(s, out)}
                    className="absolute top-1 right-1 cursor-pointer rounded-full bg-white/90 px-1.5 text-[11px] leading-5 text-zinc-700 shadow ring-1 ring-zinc-300 hover:bg-red-50 hover:text-red-700 dark:bg-zinc-900/90 dark:text-zinc-200 dark:ring-zinc-700"
                    title={out ? t("Put it back into the report") : t("Leave it out: not attached, not in the comment")}
                    aria-label={out ? t("Put {name} back", { name: s }) : t("Leave {name} out", { name: s })}
                  >
                    {out ? "↺" : "✕"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {big && (
        <div role="dialog" aria-label={big} className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/70 p-4" onClick={() => setBig(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a local screenshot, served as it is */}
          <img src={src(big)} alt={big} className="max-h-full max-w-full rounded shadow-2xl" />
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">{big}</div>
        </div>
      )}
      {draft && (
        <div>
          <div className="mb-1 flex items-center gap-2">
            <span className="font-medium text-zinc-600 dark:text-zinc-300">💬 {t("The comment for {ticket}", { ticket: jira.ticket })}</span>
            {draft.edited && <span className="rounded bg-indigo-50 px-1 text-[10px] text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">{t("your text")}</span>}
            {!editing && (
              <button type="button" className="ml-auto cursor-pointer text-indigo-700 hover:underline dark:text-indigo-300" onClick={() => { setText(draft.body); setEditing(true); }}>
                ✎ {t("Edit")}
              </button>
            )}
          </div>
          {editing ? (
            <div>
              <MentionTextarea className="input w-full font-mono text-xs" rows={Math.min(18, Math.max(6, text.split("\n").length + 1))} value={text} onChange={setText} aria-label={t("The comment")} />
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <button type="button" className="btn btn-primary btn-sm" disabled={!text.trim()} onClick={() => void save(text)}>
                  {t("Save")}
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>
                  {t("Cancel")}
                </button>
                {draft.edited && (
                  <button type="button" className="btn btn-sm" onClick={() => void save(null)} title={place ? t("Written anew from the checkers' reports and the newest screenshots") : t("Written anew from the merge request, QA's report and the newest screenshots")}>
                    ↺ {t("Zeff's draft")}
                  </button>
                )}
                <span className="text-[11px] text-zinc-500">{t("A screenshot shows where its line ![](name.png) is.")} {place ? "" : t("@Name mentions someone in Jira.")}</span>
              </div>
            </div>
          ) : (
            <div className="max-h-56 overflow-auto rounded bg-zinc-50 p-1.5 dark:bg-zinc-900">
              <Markdown text={draft.body.replace(/!\[[^\]]*\]\(([^)\s]+)\)/g, "📷 $1")} className="!text-xs" />
            </div>
          )}
          {!draft.edited && <div className="mt-0.5 text-[11px] text-zinc-500">{place ? t("Zeff writes it anew from the newest reports when it is posted.") : t("Zeff writes it anew when it is posted (with the merge request then).")}</div>}
        </div>
      )}
    </div>
  );
}

/** How the job's report to its Jira ticket stands (lib/jira/outbox.ts): in Zeff's mirror and on its way, on Jira, or not reached. */
export function JiraReport({ jira, head }: { jira: NonNullable<JobPanelData["jira"]>; head?: JobPanelData["head"] }) {
  const t = useT();
  const r = jira.reported;
  if (!r) return null;
  // (a commit made after the report went: what it says is stale)
  const stale = !!head && Date.parse(head.at) > Date.parse(r.at);
  if (r.status === "sent")
    return (
      <div className={`rounded-md p-1.5 text-xs ring-1 ${stale ? "bg-zinc-100 text-zinc-500 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-400 dark:ring-zinc-800" : "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:ring-emerald-900"}`} title={stale ? t("Older than the newest commit — stale") : r.done}>
        {stale ? "○" : "✓"} {t("On Jira: {ticket}", { ticket: jira.ticket })}{stale && <span className="text-amber-700 dark:text-amber-400"> · {t("stale — a newer commit")}</span>} · {new Date(r.at).toLocaleString()} — <span className="opacity-80">{r.done}</span>
        {jira.url && (
          // (the comment itself on Jira — its anchor on the ticket; none known: the ticket)
          <a className="ml-1.5 font-medium underline" href={r.commentId ? `${jira.url}?focusedCommentId=${encodeURIComponent(r.commentId)}&page=com.atlassian.jira.plugin.system.issuetabpanels%3Acomment-tabpanel#comment-${encodeURIComponent(r.commentId)}` : jira.url} target="_blank" rel="noreferrer">
            {r.commentId ? t("Open the comment") : t("Open {ticket}", { ticket: jira.ticket })} ↗
          </a>
        )}
      </div>
    );
  return (
    <div className={`rounded-md p-1.5 text-xs ring-1 ${r.status === "failed" ? "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/30 dark:text-red-300 dark:ring-red-900" : "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/30 dark:text-sky-300 dark:ring-sky-900"}`}>
      {r.status === "failed" ? `✖ ${t("Didn't reach Jira: {error}", { error: r.error ?? "?" })}` : `⏳ ${t("In Zeff's Jira mirror — the Jira sync sends it to {ticket}", { ticket: jira.ticket })}`}
      {r.done && <span className="opacity-80"> · {r.done}</span>}
      {r.status === "waiting" && r.error && <div className="mt-0.5 text-amber-700 dark:text-amber-400">⚠ {t("Last try: {error} — tried again at the next sync", { error: r.error })}</div>}
    </div>
  );
}
