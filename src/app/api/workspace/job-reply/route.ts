import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/job-reply { runId, text, rowId?, said? } — your reply to what a job's worker said, sent into its session (and kept in
 * the job's chat) → { ok } or { ok: false, error }. A route, not a server action: the board reading itself every few seconds keeps the page's
 * line of server actions full — the click waited behind it and looked dead. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { runId?: unknown; text?: unknown; rowId?: unknown; said?: unknown };
  const { answerJobWorkerAction } = await import("@/plugins/workspace/actions/ai");
  const r = await answerJobWorkerAction(Number(b.runId), { text: String(b.text ?? ""), rowId: Number(b.rowId) || undefined, said: typeof b.said === "string" ? b.said : undefined });
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
