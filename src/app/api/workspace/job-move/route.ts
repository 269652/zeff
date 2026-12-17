import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/job-move { rowId, what: "move", column } | { rowId, what: "send", to } | { rowId, what: "merge", todo, index } | { rowId, what: "ticket", key } (a review's Jira ticket chosen) | { rowId, what: "approve" } (the checker's
 * check approved by you — jobs.ts approveCheck) | { rowId, what: "mr-feedback" } (its merge request's open comments to its agent — mr-feedback.ts) | { rowId, what: "notes", text } — a
 * ticket's next step from its workbench: its job moved to a column (on, done, back to the agents — "Try again"), the ticket handed to an
 * agents board (`to`: its id), or the merge an open todo on it offers run and the job moved on (ticket-workbench.ts mergeFromNextStep) →
 * { ok } or { ok: false, error }. A route, not a server action: the card's panel reads its parts through the page's one line of server actions,
 * and the click waited behind them. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; what?: unknown; column?: unknown; to?: unknown; todo?: unknown; index?: unknown; text?: unknown };
  const rowId = Number(b.rowId);
  const r =
    b.what === "move" && typeof b.column === "string"
      ? await (await import("@/plugins/workspace/actions/ai")).moveJobAction(rowId, b.column)
      : b.what === "send"
        ? await (await import("@/plugins/workspace/actions/rows")).sendRowAction(rowId, Number(b.to))
        : b.what === "merge"
          ? await (await import("@/plugins/workspace/ticket-workbench")).mergeFromNextStep(rowId, Number(b.todo), Number(b.index))
          : b.what === "ticket"
          ? await (await import("@/plugins/workspace/job-review")).setReviewTicket(rowId, (b as { key?: unknown }).key)
          : b.what === "approve"
          ? await (await import("@/plugins/workspace/jobs")).approveCheck(rowId).then((x) => ({ ok: true as const, ...x }), (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
          : b.what === "mr-feedback"
          ? await (await import("@/plugins/workspace/mr-feedback")).feedbackToWork(rowId).then((x) => ({ ok: true as const, ...x }), (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
          : b.what === "notes"
            ? (await import("@/plugins/workspace/job-review")).saveJobNotes(rowId, b.text)
            : b.what === "review-draft"
            ? await (await import("@/plugins/workspace/job-review")).draftReviewNow(rowId)
            : ({ ok: false, error: "Move, send, merge or review-draft?" } as const);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
