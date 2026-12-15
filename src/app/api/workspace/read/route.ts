import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/read { what, rowId, … } — what a ticket's page reads again and again (the workbench and its job's panel, the ticket's todos, the tool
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
  try {
    const ai = await import("@/plugins/workspace/actions/ai");
    const pages = await import("@/plugins/workspace/actions/pages");
    const databases = await import("@/plugins/workspace/actions/databases");
    const read = () =>
      b.what === "database" ? databases.loadDatabaseAction(dbId, b.row != null ? { row: Number(b.row) } : {}) : b.what === "workbench" ? ai.ticketWorkbenchAction(rowId) : b.what === "ticket-todos" ? ai.ticketTodosAction(rowId) : b.what === "tools" ? pages.jobToolsAction(rowId, !!b.check) : b.what === "test-links" ? pages.checkTestLinksAction(rowId) : Promise.resolve({ ok: false as const, error: "Unknown read." });
    // The same read asked for while it is on its way (two tabs, a board and its card's panel, each reading at every change): one answer
    // for all of them. (The test links look at the systems: each asked for, its own.)
    const { currentAccountId } = await import("@/kernel/storage/accounts");
    const key = b.what === "test-links" ? null : `${currentAccountId()}\0${b.what}\0${dbId}\0${rowId}\0${b.row ?? ""}\0${!!b.check}`;
    let r = key ? onTheirWay.get(key) : undefined;
    if (!r) {
      r = read();
      if (key) {
        onTheirWay.set(key, r);
        void r.finally(() => onTheirWay.delete(key)).catch(() => undefined);
      }
    }
    const res = await r;
    return Response.json(res, { status: res.ok ? 200 : 400 });
  } catch (e) {
    // (what fails around the read — its code not loading, the account — is an answer the page shows, not Next's error page, and a
    // problem with what was read, for the repair; a read's own failure is its action's answer, above)
    const error = e instanceof Error ? e.message : String(e);
    const { recordProblem } = await import("@/lib/problems");
    recordProblem({ kind: "action", ref: `workspace.read:${String(b.what)}`, title: `Reading ${String(b.what)} failed`, error, detail: { what: String(b.what), ...(rowId ? { rowId } : {}), ...(dbId ? { dbId } : {}), ...(e instanceof Error && e.stack ? { stack: e.stack } : {}) } });
    return Response.json({ ok: false, error }, { status: 500 });
  }
}
const onTheirWay = new Map<string, Promise<{ ok: boolean }>>();
