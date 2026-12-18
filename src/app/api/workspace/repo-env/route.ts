import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/workspace/repo-env { repoId, env, password?, backendPassword?, rowId? } — a code project's environment kept (its form's
 * "Keep") → { ok, env } or { ok: false, error }. A route, not a server action: on a card the board's own reading keeps the page's line of
 * server actions full — the click waited behind it and the button turned. The card's check runs again in the background. Only from
 * Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { repoId?: unknown; env?: unknown; password?: unknown; backendPassword?: unknown; rowId?: unknown };
  const { saveRepoEnvironmentAction } = await import("@/plugins/workspace/actions/ai");
  const r = await saveRepoEnvironmentAction(
    Number(b.repoId),
    (b.env && typeof b.env === "object" ? b.env : { url: "" }) as Parameters<typeof saveRepoEnvironmentAction>[1],
    typeof b.password === "string" ? b.password : "",
    false,
    Number(b.rowId) || undefined,
    typeof b.backendPassword === "string" ? b.backendPassword : "",
  );
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
