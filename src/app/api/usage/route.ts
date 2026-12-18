import { connection } from "next/server";
import { foreignRequest, refused } from "@/lib/request-guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/usage — what a page says about its own use (components/UsageBeacon.tsx; lib/usage, docs/usage.md):
 *
 *  - { name, ref?, slug? }      a page was opened: its route ("/workspace/[id]", the page's number as ref — or the name it was
 *                               opened at, looked up here and not kept) → { id }
 *  - { seen: id, ms }           how long that page has been in view so far
 *  - { failed: name }           a page failed while it was drawn (app/error.tsx): its route, nothing of the error
 *  - { slot, id, via }          an adaptive slot's candidate shown, used or closed (src/rsi/slots.ts, docs/adaptive-slots.md)
 *
 * Names only — the route is cleaned once more on this side (lib/usage/shared.ts cleanRoute). Nothing is noted while the
 * switch is off. Only from Zeff's own page.
 */
export async function POST(req: Request) {
  await connection();
  const why = foreignRequest(req);
  if (why) return refused(why);
  const b = ((await req.json().catch(() => null)) ?? {}) as { name?: unknown; ref?: unknown; slug?: unknown; seen?: unknown; ms?: unknown; failed?: unknown; slot?: unknown; id?: unknown; via?: unknown };
  if (typeof b.slot === "string" && typeof b.id === "string" && (b.via === "shown" || b.via === "used" || b.via === "closed")) {
    await (await import("@/rsi/slots")).noteSlot(b.slot, b.id, b.via);
    return Response.json({});
  }
  const usage = await import("@/lib/usage");
  if (typeof b.seen === "number") {
    usage.pageSeen(b.seen, Number(b.ms));
    return Response.json({});
  }
  if (typeof b.failed === "string") {
    usage.recordUse({ kind: "error", name: b.failed, via: "page", ok: false });
    return Response.json({});
  }
  if (typeof b.name !== "string" || !b.name.startsWith("/")) return Response.json({ id: null });
  // (drawn without failing: that page's problems are over — also while noting use is switched off)
  (await import("@/lib/problems")).pageWentWell((await import("@/lib/usage/shared")).cleanRoute(b.name));
  // (a Workspace page opened at its name: noted by its number, as when opened by it)
  const ref = await (await import("@/lib/usage/page-ref")).pageRef(b.name, b.ref, b.slug);
  return Response.json({ id: usage.recordUse({ kind: "page", name: b.name, ref }) });
}
