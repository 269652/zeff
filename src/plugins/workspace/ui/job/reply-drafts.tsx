"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { discardReplyDraftAction, replyDraftsReachAction } from "../../actions/pages";
import type { JobPanel as JobPanelData } from "../../jobs";
import { AskAgain, BODY, Notice, NoticeTitle } from "./notice";
import { readLines, warmUp } from "./post-json";
import { notifyChanged, type Act } from "./use-job-act";
import { useReach } from "./use-reach";

type Drafts = NonNullable<JobPanelData["replyDrafts"]>;

/** The worker's drafted replies in the review threads: read them, change one if you like, send them all (its session goes on after). */
function DraftsBox({ rowId, drafts, busy, act, onSending }: { rowId: number; onSending: (on: boolean) => void; drafts: Drafts; busy: boolean; act: Act }) {
  const t = useT();
  const [edits, setEdits] = useState<Record<number, string>>({});
  // GitLab out of reach (the VPN): the send buttons are off, and it is asked again by itself until it answers.
  const { reach, asking, down, ask } = useReach(
    useCallback(async () => {
      const r = await replyDraftsReachAction(drafts.todoId);
      return r.ok ? r.reach : null;
    }, [drafts.todoId]),
  );
  const discard = (at: number) => void act(async () => { const r = await discardReplyDraftAction(drafts.todoId, at, rowId); return r.ok ? { ok: true as const } : r; }, t("Draft thrown away."));
  // Sent through a route that answers line by line: each reply's outcome shows as it happens (not behind the board's own reading).
  useEffect(() => warmUp("/api/workspace/reply-drafts"), []);
  const [sending, setSending] = useState(false);
  // (the list as it was when you clicked: a posted reply leaves the todo, its line stays to say so)
  const [frozen, setFrozen] = useState<typeof drafts.items | null>(null);
  const items = frozen ?? drafts.items;
  const [prog, setProg] = useState<Record<string, { s: "posting" | "posted" | "failed"; error?: string; ms?: number }>>({});
  const send = async (only?: number[]) => {
    setSending(true);
    onSending(true);
    setFrozen(drafts.items);
    setProg({});
    const picked = drafts.items.filter((i) => !only || only.includes(i.at));
    const edited = Object.fromEntries(picked.filter((i) => edits[i.at] !== undefined).map((i) => [i.at, edits[i.at]]));
    let end: { settled: boolean; posted: number } | null = null;
    let problem: string | null = null;
    try {
      await readLines<{ type: string; note?: string; error?: string; ms?: number; settled?: boolean; posted?: number }>("/api/workspace/reply-drafts", { rowId, todoId: drafts.todoId, only, edits: edited }, (e) => {
        const note = e.note;
        if (e.type === "posting" && note) setProg((p) => ({ ...p, [note]: { s: "posting" } }));
        else if (e.type === "posted" && note) setProg((p) => ({ ...p, [note]: { s: "posted", ms: e.ms } }));
        else if (e.type === "failed" && note) {
          problem = e.error ?? "failed";
          setProg((p) => ({ ...p, [note]: { s: "failed", error: e.error } }));
        } else if (e.type === "error") problem = e.error ?? "failed";
        else if (e.type === "done") end = { settled: !!e.settled, posted: e.posted ?? 0 };
      });
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
    setSending(false);
    onSending(false);
    setFrozen(null);
    if (problem) toast(problem, { tone: "error" });
    else if (end) toast((end as { settled: boolean }).settled ? t("Replies posted in GitLab — the agent goes on.") : t("Reply posted in GitLab."), { tone: "ok" });
    setEdits({});
    notifyChanged();
  };
  return (
    <Notice tone="amber">
      <NoticeTitle tone="amber">↩ {t("The agent drafted {n} replies in the merge request", { n: items.length })}</NoticeTitle>
      <div className={`mt-0.5 text-xs ${BODY.amber}`}>{t("Nothing is sent until you click. After the last one, the agent goes on by itself.")}</div>
      {down && (
        <Notice tone="red" size="xs" className="mt-1.5 flex flex-wrap items-center gap-1.5 text-red-800 dark:text-red-300">
          <span>✕ {t("{host} doesn't answer — is the VPN connected? Sending waits until it does (checked by itself).", { host: reach?.host ?? "GitLab" })}</span>
          <AskAgain asking={asking} onClick={() => void ask(true)} label={t("Ask again")} busyLabel={t("asking …")} />
        </Notice>
      )}
      <div className="mt-1.5 space-y-2">
        {items.map((i) => (
          <div key={i.at}>
            <div className="flex items-center gap-1 text-xs text-zinc-500">
              <span className="truncate">{i.ref}</span>
              {prog[i.ref]?.s === "posting" && <span className="text-amber-700 dark:text-amber-300">⏳ {t("posting …")}</span>}
              {prog[i.ref]?.s === "posted" && <span className="text-emerald-700 dark:text-emerald-400">✓ {t("posted")}{prog[i.ref].ms ? ` (${Math.round(prog[i.ref].ms! / 1000)} s)` : ""}</span>}
              {prog[i.ref]?.s === "failed" && <span className="text-red-700 dark:text-red-400" title={prog[i.ref].error}>✕ {t("failed")}: {(prog[i.ref].error ?? "").slice(0, 80)}</span>}
              <button type="button" className="icon-btn ml-auto !size-5" disabled={busy} title={t("Throw this draft away")} aria-label={t("Throw this draft away")} onClick={() => discard(i.at)}>
                ✕
              </button>
            </div>
            <textarea className="input w-full text-sm" rows={4} value={edits[i.at] ?? i.body} readOnly={busy} aria-label={t("Reply")} onChange={(e) => setEdits({ ...edits, [i.at]: e.target.value })} />
            {items.length > 1 && (
              <button type="button" className="btn btn-sm" disabled={busy || sending || down} onClick={() => void send([i.at])}>
                {down ? "✕ " : ""}{t("Send this one")}
              </button>
            )}
          </div>
        ))}
      </div>
      <button type="button" className="btn btn-primary btn-sm mt-2" disabled={busy || sending || down} title={down ? t("GitLab doesn't answer — the VPN?") : undefined} aria-busy={sending || undefined} onClick={() => void send()}>
        {down ? "✕ " : ""}{items.length > 1 ? t("Send all {n} replies", { n: items.length }) : t("Send reply")}
      </button>
    </Notice>
  );
}

/**
 * The box stays while the replies are sent: each one leaves the todo as it is posted, so the box would be gone before the last one —
 * the drafts as they were when you clicked are kept until the send is over.
 */
export function ReplyDrafts({ rowId, drafts, busy, act }: { rowId: number; drafts?: Drafts; busy: boolean; act: Act }) {
  const [kept, setKept] = useState<Drafts | undefined>(drafts);
  const [sending, setSending] = useState(false);
  if (drafts && drafts !== kept) setKept(drafts);
  const shown = drafts ?? (sending ? kept : undefined);
  return shown ? <DraftsBox rowId={rowId} drafts={shown} busy={busy} act={act} onSending={setSending} /> : null;
}
