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
  const body = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; only?: unknown; expect?: { todoId?: unknown; type?: unknown } };
  const only = Array.isArray(body.only) ? body.only.map(Number).filter(Number.isInteger) : undefined;
  const { runJobDeliveryAction } = await import("@/plugins/workspace/actions/pages");
  const r = await runJobDeliveryAction(Number(body.rowId), only, typeof body.expect?.type === "string" ? { type: body.expect.type, todoId: Number(body.expect.todoId) || undefined } : undefined);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
