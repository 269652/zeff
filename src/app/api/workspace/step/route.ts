import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

const WHATS = ["tick", "untick", "retry", "skip", "handoff", "on", "back", "wait", "merge", "stop", "logins", "fix", "accept", "approve", "setup", "allow", "deny"] as const;

/**
 * POST /api/workspace/step { rowId, key, what, v? } — a click on a stage step of a card (Stop, Again, Skip …) → { ok, said } or
 * { ok: false, error }. A route, not a server action: a page's server actions run one after the other, and a board that reads
 * itself again every few seconds keeps that line full — a "Stop" waited behind it, never sent. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const body = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; key?: unknown; what?: unknown; v?: { assignee?: unknown; comment?: unknown; instruction?: unknown; skip?: unknown; requestId?: unknown } };
  try {
    const what = String(body.what) as (typeof WHATS)[number];
    if (!WHATS.includes(what)) throw new Error("No such step action.");
    const str = (x: unknown) => (typeof x === "string" ? x.slice(0, 6000) : undefined);
    const { stepAction, stepStates } = await import("@/plugins/workspace/after-stages");
    const { recordUse } = await import("@/lib/usage");
    let said: string | void;
    try {
      said = await stepAction(Number(body.rowId), String(body.key), what, { assignee: str(body.v?.assignee), comment: str(body.v?.comment), instruction: str(body.v?.instruction), requestId: str(body.v?.requestId), skip: body.v?.skip === true });
    } catch (e) {
      recordUse({ kind: "action", name: `stage-step.${what}`, ref: String(body.rowId), via: "click", ok: false });
      throw e;
    }
    // (which button on which job's step — its name, not what was written: docs/usage.md)
    recordUse({ kind: "action", name: `stage-step.${what}`, ref: String(body.rowId), via: "click" });
    // (how the step stands now — the card shows it at once, not only when the board has read itself again)
    const state = stepStates(Number(body.rowId))[String(body.key)]?.s ?? null;
    return Response.json({ ok: true, said: said ?? "", state });
  } catch (e) {
    const { errorMessage } = await import("@/lib/errors");
    return Response.json({ ok: false, error: errorMessage(e) }, { status: 400 });
  }
}
