import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/deploy-state { host, project, iid } — a merge request's pipeline as it stands (deployStateAction). A route, not a
 * server action: the board's own reads keep the page's line of server actions full — a new pipeline would show long after it started.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { host?: unknown; project?: unknown; iid?: unknown };
  const { deployStateAction } = await import("@/plugins/workspace/actions/ai");
  const r = await deployStateAction(b.host === "github" ? "github" : "gitlab", String(b.project ?? ""), Number(b.iid) || 0);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
