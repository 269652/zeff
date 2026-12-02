import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/hints — the hints flows left for you on a page (lib/hints, docs/hints.md; components/PageHints.tsx asks):
 *
 *  - { page, ref?, slug? }   the hints to show on this page (its route, as lib/usage names it) → { hints: [{ id, text, href, label }] }
 *  - { dismiss: id }         you closed one: it doesn't come back
 *
 * Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { page?: unknown; ref?: unknown; slug?: unknown; dismiss?: unknown };
  const hints = await import("@/lib/hints");
  if (typeof b.dismiss === "number") {
    hints.dismissHint(b.dismiss);
    return Response.json({});
  }
  if (typeof b.page !== "string" || !b.page.startsWith("/")) return Response.json({ hints: [] });
  const ref = await (await import("@/lib/usage/page-ref")).pageRef(b.page, b.ref, b.slug);
  return Response.json({ hints: hints.hintsFor(b.page, ref).map((h) => ({ id: h.id, text: h.text, href: h.href, label: h.label })) });
}
