import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/reply-drafts { rowId, todoId, only? } — the worker's drafted replies sent one by one; the answer is a stream of lines
 * (JSON each): what is posted now, what went out, what failed, and at the end "done". A route, not a server action: the board's own reading
 * keeps the page's line of server actions full — the click waited behind it, and nothing showed meanwhile. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const body = ((await req.json().catch(() => null)) ?? {}) as { rowId?: unknown; todoId?: unknown; only?: unknown; edits?: Record<string, unknown> };
  const only = Array.isArray(body.only) ? body.only.map(Number).filter(Number.isInteger) : undefined;
  const { sendDrafts } = await import("@/plugins/workspace/reply-drafts");
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: unknown) => controller.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
      try {
        const edits = Object.fromEntries(Object.entries(body.edits ?? {}).map(([k, v]) => [Number(k), String(v)]));
        await sendDrafts(Number(body.rowId), Number(body.todoId), only, emit, edits);
      } catch (e) {
        emit({ type: "error", error: e instanceof Error ? e.message : String(e) });
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}
