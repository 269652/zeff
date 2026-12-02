/**
 * Which page a page's beacon means (lib/usage, lib/hints): its number as the address had it — or, for a Workspace page opened at
 * its name ("/workspace/habits"), the number that name stands for. The name itself is never kept. Server only.
 */
import { isInstalled } from "@/plugins/state";

export async function pageRef(name: string, ref: unknown, slug: unknown): Promise<string> {
  if (typeof ref === "string" && /^\d{1,12}$/.test(ref)) return ref;
  if (typeof slug !== "string" || !slug || !name.startsWith("/workspace/[id]") || !isInstalled("workspace")) return "";
  try {
    const id = (await import("@/plugins/workspace/slugs")).resolvePageRef(slug);
    return id === null ? "" : String(id);
  } catch {
    return "";
  }
}

/**
 * The Workspace page a request came from — its number, from the address the browser says it was sent from (the Referer:
 * "/workspace/12", "/privat/workspace/habits"). So a flow a view read or a button ran is noted with the page it was for, and
 * what is slow or fails can be said where it happens. "": not from a Workspace page, or not in a request. Nothing else of the
 * address is used. `referer`: a route's own (req.headers); without it, the request's this code runs in (a server action).
 */
export async function requestPageRef(referer?: string | null): Promise<string> {
  try {
    const from = referer !== undefined ? referer : (await (await import("next/headers")).headers()).get("referer");
    if (!from) return "";
    const m = /(?:^|\/)workspace\/([^/?#]+)/.exec(new URL(from, "http://x").pathname);
    if (!m) return "";
    return pageRef("/workspace/[id]", decodeURIComponent(m[1]), decodeURIComponent(m[1]));
  } catch {
    return ""; // (not in a request)
  }
}
