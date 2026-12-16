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
export function ReviewBox({ rowId, panel }: { rowId: number; panel: JobPanelData }) {
  const t = useT();
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState<string[] | null>(null);
  const r = panel.review;
  if (!r) return null;
  const place = r.host === "github" ? "GitHub" : "GitLab";
  const draft = r.draft;
  // (through its route, not a server action: the board's own reads keep that line full)
  const post = async () => {
    if (!draft) return;
    setPosting(true);
    const res = await postJson<{ done: string[] }>("/api/workspace/job-deliver", { rowId, only: [draft.at], expect: { todoId: draft.todoId, type: "mr-report" } });
    if (!res.ok) toast(res.error, { tone: "error" });
    else {
      setPosted(res.done);
      toast(res.done.join(" · ") || t("Done."), { tone: "ok" });
    }
    setPosting(false);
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
      {(r.approvedBy.length > 0 || r.skipped.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {r.approvedBy.length > 0 && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">✓ {t("Approved by {names}", { names: r.approvedBy.join(", ") })}</span>}
          {r.skipped.length > 0 && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">⏭ {t("Skipped: {names}", { names: r.skipped.join(", ") })}</span>}
        </div>
      )}
      {r.posted || posted ? (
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
          <button type="button" className="btn btn-primary btn-sm" disabled={posting} aria-busy={posting || undefined} onClick={() => void post()} title={t("Posts this comment in {ref} on {place} — nothing is posted before", { ref: r.ref, place })}>
            {posting ? t("Posting …") : `💬 ${t("Post to {ticket}", { ticket: r.ref })}`}
          </button>
        </>
      ) : (
        <div className="text-zinc-500">{t("The checkers look at it — the comment for {ref} is drafted once they are through, for you to read and post.", { ref: r.ref })}</div>
      )}
    </div>
  );
}
