"use client";

import { useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import type { JobPanel as JobPanelData } from "../../jobs";
import { JiraShots } from "./jira";
import { postJson } from "./post-json";
import { notifyChanged } from "./use-job-act";

/**
 * A merge request's review on its card (job-review.ts): the merge request (where it is, who wrote and approved it, the checkers it was sent
 * past) and, once its checkers are through, the comment for it — QA's screenshots, the text to read and change — and the button that
 * posts it. Nothing goes to GitLab or GitHub before that click.
 */
/** The review's Jira ticket — its acceptance criteria are what QA checks, its card the one the job belongs to: shown, and chosen or changed by you. */
function ReviewTicket({ rowId, ticket }: { rowId: number; ticket: string }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(ticket);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const res = await postJson<{ key: string }>("/api/workspace/job-move", { rowId, what: "ticket", key: value.trim() });
    setBusy(false);
    if (!res.ok) return toast(res.error, { tone: "error" });
    toast(res.key ? t("Ticket {key} — its card and acceptance criteria belong to this review now.", { key: res.key }) : t("No ticket."), { tone: "ok" });
    setEditing(false);
    notifyChanged();
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-review-ticket>
      <span className="text-zinc-500">🎫 {t("Jira ticket")}:</span>
      {editing ? (
        <>
          <input className="input w-32 py-0.5 font-mono text-xs" value={value} placeholder="ABC-123" aria-label={t("Jira ticket")} autoFocus onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} />
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>
            {busy ? t("Saving …") : t("Assign")}
          </button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => (setEditing(false), setValue(ticket))}>
            {t("Cancel")}
          </button>
          <span className="text-zinc-500">{t("Empty: the one its branch or title names.")}</span>
        </>
      ) : (
        <>
          {ticket ? <span className="font-mono font-medium">{ticket}</span> : <span className="text-zinc-500">{t("none")}</span>}
          <button type="button" className="text-sky-700 hover:underline dark:text-sky-300" onClick={() => setEditing(true)}>
            {ticket ? t("change") : t("assign")}
          </button>
        </>
      )}
    </div>
  );
}

export function ReviewBox({ rowId, panel }: { rowId: number; panel: JobPanelData }) {
  const t = useT();
  const [posting, setPosting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const r = panel.review;
  if (!r) return null;
  const place = r.host === "github" ? "GitHub" : "GitLab";
  const draft = r.draft;
  // (through its route, not a server action: the board's own reads keep that line full)
  const post = async () => {
    if (!draft) return;
    setPosting(true);
    // (in the background: the card shows it on its way, then posted — or what failed)
    const res = await postJson<{ done: string[] }>("/api/workspace/job-deliver", { rowId, only: [draft.at], expect: { todoId: draft.todoId, type: "mr-report" }, background: true });
    if (!res.ok) toast(res.error, { tone: "error" });
    else toast(t("Posting … the card shows when it is there."), { tone: "ok" });
    setPosting(false);
    notifyChanged();
  };
  // (the comment drafted from the reports there are — a review made before drafts came with each checker, or one whose draft was lost)
  const reported = !!panel.team?.reports.some((x) => x.text);
  const makeDraft = async () => {
    setDrafting(true);
    const res = await postJson("/api/workspace/job-move", { rowId, what: "review-draft" });
    if (!res.ok) toast(res.error, { tone: "error" });
    else toast(t("The comment is drafted — read it, change it and post it."), { tone: "ok" });
    setDrafting(false);
    notifyChanged();
  };
  return (
    <div className="space-y-1.5 rounded-md bg-white p-2 text-xs text-zinc-700 ring-1 ring-sky-200 dark:bg-zinc-950 dark:text-zinc-200 dark:ring-sky-900">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span aria-hidden>{r.host === "github" ? "🐙" : "🦊"}</span>
        <a className="font-medium text-sky-700 hover:underline dark:text-sky-300" href={r.url} target="_blank" rel="noreferrer" title={t("Open in {place}", { place })}>
          {r.ref} ↗
        </a>
        <span className="min-w-0 truncate">{r.title}</span>
        {r.author && <span className="text-zinc-500">· {r.author}</span>}
        {r.source && (
          <span className="font-mono text-[11px] text-zinc-500">
            {r.source}
            {r.target ? ` → ${r.target}` : ""}
            {r.sha ? ` @ ${r.sha.slice(0, 8)}` : ""}
          </span>
        )}
      </div>
      <ReviewTicket rowId={rowId} ticket={r.ticket} />
      {(r.approvedBy.length > 0 || r.skipped.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {r.approvedBy.length > 0 && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">✓ {t("Approved by {names}", { names: r.approvedBy.join(", ") })}</span>}
          {r.skipped.length > 0 && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">⏭ {t("Skipped: {names}", { names: r.skipped.join(", ") })}</span>}
        </div>
      )}
      {!draft && r.shots.length > 0 && (
        <div>
          <div className="mb-1 font-medium text-zinc-600 dark:text-zinc-300">📷 {t("Screenshots of the test run")} · {r.shots.length}</div>
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
            {r.shots.map((s) => (
              <a key={s} href={`/api/workspace/job-shots/${rowId}/${encodeURIComponent(s)}`} target="_blank" rel="noreferrer" className="block overflow-hidden rounded ring-1 ring-zinc-200 hover:ring-indigo-400 dark:ring-zinc-700" title={s}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a local screenshot, served as it is */}
                <img src={`/api/workspace/job-shots/${rowId}/${encodeURIComponent(s)}`} alt={s} loading="lazy" className="aspect-video w-full bg-zinc-50 object-cover object-top dark:bg-zinc-900" />
                <div className="truncate px-1 py-0.5 text-[10px] text-zinc-500">{s}</div>
              </a>
            ))}
          </div>
        </div>
      )}
      {r.posted ? (
        <div className="rounded bg-emerald-50 p-1.5 text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:ring-emerald-900">
          ✓ {t("Review posted in {ref}", { ref: r.ref })}
          {r.posted && <span className="opacity-80"> · {new Date(r.posted.at).toLocaleString()}</span>}
          {r.posted?.url && (
            <a className="ml-1.5 font-medium underline" href={r.posted.url} target="_blank" rel="noreferrer">
              {t("Open the comment")} ↗
            </a>
          )}
        </div>
      ) : draft ? (
        <>
          <JiraShots rowId={rowId} jira={{ ticket: r.ref, url: r.url, shots: draft.shots, merged: false, reported: null, draft: { body: draft.body, edited: draft.edited }, removed: draft.removed }} place={place} />
          {r.posting?.state === "error" && (
            <div className="mb-1 rounded bg-red-50 p-1.5 text-red-800 ring-1 ring-red-200 dark:bg-red-950/30 dark:text-red-300 dark:ring-red-900">
              {t("Posting to {ref} failed:", { ref: r.ref })} {r.posting.error}
            </div>
          )}
          {(() => {
            const busy = posting || r.posting?.state === "running";
            return (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void post()} title={t("Posts this comment in {ref} on {place} — nothing is posted before", { ref: r.ref, place })}>
                {busy ? t("Posting …") : r.posting?.state === "error" ? `💬 ${t("Post again")}` : `💬 ${t("Post to {ticket}", { ticket: r.ref })}`}
              </button>
            );
          })()}
        </>
      ) : reported ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-zinc-500">{t("The checkers found something — no comment for {ref} is drafted yet.", { ref: r.ref })}</span>
          <button type="button" className="btn btn-primary btn-sm" disabled={drafting} aria-busy={drafting || undefined} onClick={() => void makeDraft()}>
            {drafting ? t("Drafting …") : `✎ ${t("Draft the comment for {ref}", { ref: r.ref })}`}
          </button>
        </div>
      ) : (
        <div className="text-zinc-500">{t("The checkers look at it — the comment for {ref} is drafted once they are through, for you to read and post.", { ref: r.ref })}</div>
      )}
    </div>
  );
}
