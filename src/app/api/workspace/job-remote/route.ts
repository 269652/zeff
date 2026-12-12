import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/job-remote { rowId, again? } — whether the remote a job's delivery goes to answers → { ok, remote } or { ok: false, error }.
 * A route, not a server action: the board reading itself every few seconds keeps the page's line of server actions full — the push and merge
 * buttons stayed "asking the remote" behind it. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; again?: unknown };
  const { jobRemoteAction } = await import("@/plugins/workspace/actions/pages");
  const r = await jobRemoteAction(Number(b.rowId), b.again === true);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
