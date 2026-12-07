import { NextResponse } from "next/server";
import { fail, unauthorized } from "@k/http";
import { loginSources } from "@k/search";

/**
 * Where the knowledge may hold a system's login: { url, terms? } → pages naming its host (or the project's pages about logins), each
 * with only the lines around its login words. No AI. Behind the server's token like the rest: what comes back may be a password.
 */
export async function POST(req: Request) {
  const no = unauthorized(req);
  if (no) return no;
  try {
    const b = (await req.json()) as { url?: unknown; terms?: unknown; limit?: number };
    const terms = (Array.isArray(b.terms) ? b.terms : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
    return NextResponse.json({ pages: loginSources(String(b.url ?? ""), terms, Math.min(Number(b.limit) || 8, 20)) });
  } catch (e) {
    return fail(e, 400);
  }
}
