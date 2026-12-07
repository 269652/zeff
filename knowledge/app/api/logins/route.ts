import { NextResponse } from "next/server";
import { fail, unauthorized } from "@k/http";
import { accessesFor, loginSources } from "@k/search";

/**
 * A system's login from the knowledge: { url, terms?, lines? } → accesses: what the compile found for its host as data (user, password,
 * kind, the page) — no AI, no text read; with lines=true also the pages' lines around login words (for what isn't compiled yet).
 * Behind the server's token like the rest: what comes back carries passwords.
 */
export async function POST(req: Request) {
  const no = unauthorized(req);
  if (no) return no;
  try {
    const b = (await req.json()) as { url?: unknown; terms?: unknown; limit?: number; lines?: unknown };
    const url = String(b.url ?? "");
    const terms = (Array.isArray(b.terms) ? b.terms : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
    return NextResponse.json({ accesses: accessesFor(url), pages: b.lines === false ? [] : loginSources(url, terms, Math.min(Number(b.limit) || 8, 20)) });
  } catch (e) {
    return fail(e, 400);
  }
}
