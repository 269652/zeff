import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/jira-move { rowId } — the ticket of a job moved in Jira the way the board says (assigned to you, status) → { ok, done } or
 * { ok: false, error }. A route, not a server action: the board reading itself every few seconds keeps the page's line of server actions
 * full — the click waited behind it. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const body = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown };
  const { moveJiraAsBoardAction } = await import("@/plugins/workspace/actions/ai");
  const r = await moveJiraAsBoardAction(Number(body.rowId));
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
