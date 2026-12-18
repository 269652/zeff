import { connection, NextResponse } from "next/server";
import { prefixedUrl } from "@/lib/redirect";
import { HOME_STAY, homeTarget } from "@/lib/home";

/**
 * GET /api/home — a page load of "/" (the proxy sends it here): a 307 to Home's page before any of "/" is sent. Rendered as a page, "/"
 * streamed the header first and its redirect came seconds later with the page's script — a click meanwhile (the 🔔's View) was
 * overruled by it. Before the setup: "/" itself (?start), the layout's way into the setup assistant.
 */
export async function GET(req: Request) {
  await connection();
  const sp = new URL(req.url).searchParams;
  const target = await homeTarget({ week: sp.get("week") ?? undefined, by: sp.get("by") ?? undefined });
  return NextResponse.redirect(prefixedUrl(target ?? `/?${HOME_STAY}=1`, req.url), { status: 307, headers: { "cache-control": "no-store" } });
}
