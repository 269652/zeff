import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/mr-assign { project, iid, userId?, rowId? } — who can take a merge request and who has it; with `userId`: given to them
 * and a Teams message draft added as a suggested action on the ticket row. A route, not a server action: the board's own reads keep the page's line of server
 * actions full — the list of colleagues came long after the click. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { project?: unknown; iid?: unknown; userId?: unknown; rowId?: unknown };
  const { mrAssignAction } = await import("@/plugins/workspace/actions/pages");
  const r = await mrAssignAction(String(b.project ?? ""), Number(b.iid) || 0, Number(b.userId) || undefined, Number(b.rowId) || undefined);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
