import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

/**
 * POST /api/gitlab/resolve-all { keys: ["note:1", …], resolved? } — several GitLab comments marked done together (their threads resolved in
 * GitLab, a few at a time) → { ok, failed: [{ key, error }] }. A route, not a server action: no waiting in the page's line of actions.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { keys?: unknown; resolved?: unknown };
  const keys = [...new Set((Array.isArray(b.keys) ? b.keys : []).map(String).filter((k) => /^note:\d+$/.test(k)))].slice(0, 100);
  const resolved = b.resolved !== false;
  const { setGitlabResolvedAction } = await import("@/plugins/gitlab/server-actions");
  const failed: { key: string; error: string }[] = [];
  const queue = [...keys];
  // (four at a time: GitLab answers each in a few seconds, one after the other would be the four waits again)
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let key = queue.shift(); key; key = queue.shift()) {
        const r = await setGitlabResolvedAction(key, resolved);
        if (!r.ok) failed.push({ key, error: r.error ?? "?" });
      }
    }),
  );
  return Response.json({ ok: failed.length === 0, failed });
}
