/**
 * A job's delivery step run in the background (the review's "Post"): the click returns at once and the card shows how it stands — a post to
 * GitLab through the automation Chrome may take minutes, and nobody should wait at a turning button. Kept in memory: a restart
 * forgets a post that was on its way (the step then still stands on the card, to click again).
 */
type Posting = { state: "running" | "error"; error?: string; at: number };

const posting = (): Map<number, Posting> => ((globalThis as { __zeffJobPosting?: Map<number, Posting> }).__zeffJobPosting ??= new Map());

/** How the row's post stands (none: nothing posts, nothing failed that you haven't seen). */
export function postingOf(rowId: number): Posting | null {
  const p = posting().get(rowId);
  // (a post that has been "running" for longer than any driver call may: it died with its server)
  return p && !(p.state === "running" && Date.now() - p.at > 15 * 60_000) ? p : null;
}

/** Starts the step; false when one runs for this row already. */
export function startPosting(rowId: number, run: () => Promise<{ ok: boolean; error?: string }>): boolean {
  if (postingOf(rowId)?.state === "running") return false;
  posting().set(rowId, { state: "running", at: Date.now() });
  void run()
    .then((r) => {
      if (r.ok) posting().delete(rowId);
      else posting().set(rowId, { state: "error", error: r.error ?? "That didn't work.", at: Date.now() });
    })
    .catch((e) => posting().set(rowId, { state: "error", error: e instanceof Error ? e.message : String(e), at: Date.now() }));
  return true;
}

/** You saw the failure (or try again). */
export function clearPosting(rowId: number): void {
  if (posting().get(rowId)?.state === "error") posting().delete(rowId);
}
