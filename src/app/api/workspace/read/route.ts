import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/read { what, rowId, … } — what a ticket's page reads again and again (the workbench and its job's panel, the tool
 * lights, the test links; a database — `row`: only that row, for its own page) → the same answer the action gives. A route, not a server action: a page's server actions go through one line, and
 * a page that reads itself every few seconds would keep that line full — every click waited behind a read. Reads here run side by side.
 * Only the reads listed; only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { what?: unknown; rowId?: unknown; dbId?: unknown; check?: unknown; row?: unknown };
  const rowId = Number(b.rowId);
  const dbId = Number(b.dbId);
  const ai = await import("@/plugins/workspace/actions/ai");
  const pages = await import("@/plugins/workspace/actions/pages");
  const databases = await import("@/plugins/workspace/actions/databases");
  const r =
    b.what === "database" ? await databases.loadDatabaseAction(dbId, b.row != null ? { row: Number(b.row) } : {}) : b.what === "workbench" ? await ai.ticketWorkbenchAction(rowId) : b.what === "tools" ? await pages.jobToolsAction(rowId, !!b.check) : b.what === "test-links" ? await pages.checkTestLinksAction(rowId) : { ok: false as const, error: "Unknown read." };
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
