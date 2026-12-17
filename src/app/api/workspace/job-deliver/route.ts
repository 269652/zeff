import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/job-deliver { rowId, only? } — a step of a job's delivery run now (the Jira draft's "Post", …) → { ok, done } or
 * { ok: false, error }. A route, not a server action: a board that reads itself again every few seconds keeps the page's line of server
 * actions full — the click waited behind it, its button turning long after the comment was on Jira. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const body = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; only?: unknown; expect?: { todoId?: unknown; type?: unknown }; mention?: unknown };
  const mention = Array.isArray(body.mention) ? body.mention.map(String).slice(0, 10) : [];
  const via = (body as { via?: unknown }).via === "teams" ? "teams" : "jira";
  const only = Array.isArray(body.only) ? body.only.map(Number).filter(Number.isInteger) : undefined;
  const { runJobDeliveryAction } = await import("@/plugins/workspace/actions/pages");
  const expect = typeof body.expect?.type === "string" ? { type: body.expect.type, todoId: Number(body.expect.todoId) || undefined } : undefined;
  // background: the step runs on and the card shows how it stands (a post through the automation Chrome may take minutes)
  if ((body as { background?: unknown }).background === true) {
    const { startPosting, clearPosting } = await import("@/plugins/workspace/job-posting");
    clearPosting(Number(body.rowId));
    const started = startPosting(Number(body.rowId), () => runJobDeliveryAction(Number(body.rowId), only, expect, mention, via));
    return Response.json(started ? { ok: true, done: [], started: true } : { ok: false, error: "It is being posted already." }, { status: started ? 200 : 400 });
  }
  const r = await runJobDeliveryAction(Number(body.rowId), only, expect, mention, via);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
