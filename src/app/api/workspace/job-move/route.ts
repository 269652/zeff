import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/job-move { rowId, what: "move", column } | { rowId, what: "send", to } — a ticket's next step from its workbench: its
 * job moved to a column (on, done, back to the agents — "Try again"), or the ticket handed to an agents board (`to`: its id) → { ok } or
 * { ok: false, error }. A route, not a server action: the card's panel reads its parts through the page's one line of server actions,
 * and the click waited behind them. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; what?: unknown; column?: unknown; to?: unknown };
  const rowId = Number(b.rowId);
  const r =
    b.what === "move" && typeof b.column === "string"
      ? await (await import("@/plugins/workspace/actions/ai")).moveJobAction(rowId, b.column)
      : b.what === "send"
        ? await (await import("@/plugins/workspace/actions/rows")).sendRowAction(rowId, Number(b.to))
        : ({ ok: false, error: "Move or send?" } as const);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
