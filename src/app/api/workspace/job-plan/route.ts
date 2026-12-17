import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/job-plan { rowId, what: "save" | "approve" | "again" | "take" | "open-steps", plan?, note? } — a job's plan as you checked it: kept as you
 * edited it (`plan`, sent along with any of them), approved (the job goes to Ready), or made again with your note; "take": a plan the
 * agent finished, taken in now (to "Plan prüfen") before the board's next turn → { ok } or
 * { ok: false, error }. A route, not a server action: the board reading itself every few seconds keeps the page's line of server
 * actions full — the approve waited behind it and looked dead. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; what?: unknown; plan?: unknown; note?: unknown; dismissed?: unknown };
  const rowId = Number(b.rowId);
  const { setCellAction } = await import("@/plugins/workspace/actions/databases");
  const { approvePlanAction, replanJobAction, takeInPlanAction } = await import("@/plugins/workspace/actions/ai");
  if (typeof b.plan === "string") {
    const saved = await setCellAction(rowId, "job_plan", b.plan);
    if (!saved.ok) return Response.json(saved, { status: 400 });
  }
  const r =
    b.what === "approve"
      ? await approvePlanAction(rowId)
      : b.what === "again"
        ? await replanJobAction(rowId, typeof b.note === "string" ? b.note : undefined)
        : b.what === "take"
          ? await takeInPlanAction(rowId)
          : b.what === "save"
            ? ({ ok: true } as const)
            : b.what === "open-steps"
              ? await (await import("@/plugins/workspace/jobs")).openStepsToWork(rowId, undefined, { dismissed: b.dismissed === true }).then((x) => ({ ok: true as const, ...x }), (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
            : ({ ok: false, error: "Save, approve or plan again?" } as const);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
