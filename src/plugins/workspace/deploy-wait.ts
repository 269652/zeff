/**
 * What a stage step waits for outside Zeff and you — the merge request's pipeline, the deploy to test, the test system — read from its
 * state (after-stages.ts' reachable check). "merge": it waits for you (the merge request to merge). Null: it doesn't wait on anything.
 * Plain data, for the server and the page alike.
 */
export type DeployWait = "approval" | "merge" | "pipeline" | "deploy" | "test";

const RUNNING = /^(created|waiting_for_resource|preparing|pending|running|scheduled)$/;

export function deployWait(step: { kind: string; s: string; deploy?: { mr: { state: string } | null; pipeline: { status: string } | null; rollout?: { done: boolean } } | null }): DeployWait | null {
  if (step.kind !== "reachable" || step.s !== "waiting") return null;
  const d = step.deploy;
  if (d?.mr?.state === "opened") return "merge";
  if (d?.mr?.state === "merged" && (!d.pipeline || RUNNING.test(d.pipeline.status))) return "pipeline";
  if (d?.rollout && !d.rollout.done) return "deploy";
  return "test";
}

/** What a step waits for, said (`t`: the page's or the server's translation). */
export const waitLabel = (w: string, t: (s: string) => string) => (w === "approval" ? t("Waits for the approval of the merge request") : w === "merge" ? t("Waits for your merge") : w === "pipeline" ? t("Waits for the pipeline") : w === "deploy" ? t("Waits for the deploy to test") : t("Waits for the test system"));
