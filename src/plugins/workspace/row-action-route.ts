import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/row-action { rowId, op, mode?, from? } — one of a row's suggested actions run now (a Teams message sent, a mail …)
 * → { ok, href, what } or { ok: false, error }. A route, not a server action: a board that reads itself again every few seconds keeps the
 * page's line of server actions full — a message sent through the automation Chrome (up to minutes) waited behind it and it behind the
 * message, until the click timed out. Only from Zeff's own page.
 */
export async function rowActionRoute(req: Request): Promise<Response> {
  const why = foreignRequest(req);
  if (why) return refused(why);
  const body = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; op?: unknown; mode?: unknown; from?: unknown };
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
  const { rowActionAction } = await import("./actions/rows");
  const r = await rowActionAction(Number(body.rowId), obj(body.op) ?? {}, body.mode === "send" || body.mode === "draft" ? body.mode : undefined, obj(body.from));
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
