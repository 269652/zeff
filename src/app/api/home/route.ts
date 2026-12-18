import { connection } from "next/server";
import { requestPrefix } from "@/db/accounts";
import { withPrefix } from "@/lib/account-routes";
import { HOME_STAY, homeTarget } from "@/app/home-target";

/**
 * GET /api/home — a page load of "/" (the proxy sends it here): a 307 to Home's page before any of "/" is sent. Rendered as a page, "/"
 * streamed the header first and its redirect came seconds later with the page's script — a click meanwhile (the 🔔's View) was
 * overruled by it. Before the setup: "/" itself (?start), the layout's way into the setup assistant.
 */
export async function GET(req: Request) {
  await connection();
  const sp = new URL(req.url).searchParams;
  const target = await homeTarget({ week: sp.get("week") ?? undefined, by: sp.get("by") ?? undefined });
  // (a relative address: the browser stays on the host it asked — req.url here is the rewrite's, localhost, not 127.0.0.1 or the front door's)
  return new Response(null, { status: 307, headers: { location: withPrefix(requestPrefix(), target ?? `/?${HOME_STAY}=1`), "cache-control": "no-store" } });
}
