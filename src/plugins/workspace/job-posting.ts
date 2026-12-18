/**
 * A job's delivery step run in the background (the review's "Post"): the click returns at once and the card shows how it stands — a post to
 * GitLab through the automation Chrome may take minutes, and nobody should wait at a turning button. Kept in memory: a restart
 * forgets a post that was on its way (the step then still stands on the card, to click again).
 */
type Posting = { state: "running" | "error" | "done"; error?: string; done?: string[]; at: number };

const posting = (): Map<number, Posting> => ((globalThis as { __zeffJobPosting?: Map<number, Posting> }).__zeffJobPosting ??= new Map());

/** How the row's post stands (none: nothing posts, nothing failed that you haven't seen). */
export function postingOf(rowId: number): Posting | null {
  const p = posting().get(rowId);
  // (a post that has been "running" for longer than any driver call may: it died with its server)
  // (and what went out, said on the card for ten minutes)
  return p && !(p.state === "running" && Date.now() - p.at > 15 * 60_000) && !(p.state === "done" && Date.now() - p.at > 10 * 60_000) ? p : null;
}

/** Starts the step; false when one runs for this row already. */
export function startPosting(rowId: number, run: () => Promise<{ ok: boolean; error?: string; done?: string[] }>): boolean {
  if (postingOf(rowId)?.state === "running") return false;
  posting().set(rowId, { state: "running", at: Date.now() });
  void run()
    .then((r) => {
      if (r.ok) posting().set(rowId, { state: "done", done: r.done ?? [], at: Date.now() });
      else failed(rowId, r.error ?? "That didn't work.");
    })
    .catch((e) => failed(rowId, e instanceof Error ? e.message : String(e)));
  return true;
}

/** A post that failed: on the card — and kept as a problem (lib/problems), for the Problems page and the AI's repair. */
function failed(rowId: number, error: string): void {
  posting().set(rowId, { state: "error", error, at: Date.now() });
  void import("@/lib/problems")
    .then(({ recordProblem }) =>
      recordProblem({ kind: "job", ref: `job-deliver:${rowId}`, title: "Posting a job's delivery step failed", error, detail: { note: `Job row ${rowId}: a delivery step run from its card in the background (a Jira comment, a Teams message, a merge request's comment — job-posting.ts, actions/pages.ts runJobDeliveryAction) failed.` } }),
    )
    .catch(() => undefined);
}

/** You saw the failure (or try again). */
export function clearPosting(rowId: number): void {
  if (posting().get(rowId)?.state === "error") posting().delete(rowId);
}
