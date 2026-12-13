/**
 * Links in what a todo comes from (a mail's text, a message, a comment): found, unwrapped from the redirects mail services wrap them in
 * (Outlook's safe links, Google's /url?q=), and shown short — host and path, a single-page app's #route, never the query or a token in
 * the path. The short form is what an AI is shown (it picks a link by its number); the whole address stays in Zeff and is what a button
 * opens. Client-safe.
 */

export type FoundLink = { url: string; text: string };

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"'`»«)\]]+/gi;

/** A link as it really goes: Outlook's safe links (…safelinks.protection.outlook.com/?url=…) and Google's redirect (/url?q=…) unwrapped. */
export function realLink(href: string): string {
  let url = href.trim();
  for (let i = 0; i < 3; i++) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return url;
    }
    const inner = /safelinks\.protection\.outlook\.com$/i.test(u.hostname) ? u.searchParams.get("url") : /^(www\.)?google\.[a-z.]+$/i.test(u.hostname) && u.pathname === "/url" ? (u.searchParams.get("q") ?? u.searchParams.get("url")) : null;
    if (!inner || !/^https?:\/\//i.test(inner)) return url;
    url = inner;
  }
  return url;
}

/** What a link is only for the mail itself — unsubscribing, settings, privacy, a social profile, an image: never what a todo is about. */
const NOISE = /unsubscribe|abmelden|abbestellen|newsletter-?settings|preferences|privacy|datenschutz|impressum|imprint|\/legal\b|facebook\.com|twitter\.com|x\.com\/|linkedin\.com\/(company|in)\/|instagram\.com|youtube\.com\/(channel|user|@)|\.(png|jpe?g|gif|svg|webp)(\?|$)/i;

/** The links in a text (http and https), unwrapped, each once, without the mail's own furniture (unsubscribe, privacy, social). */
export function linksInText(text: string): FoundLink[] {
  return cleanLinks([...String(text ?? "").matchAll(URL_IN_TEXT)].map((m) => ({ url: m[0].replace(/[.,;:!?]+$/, ""), text: "" })));
}

/** Links as found (a page's anchors, a text's addresses): unwrapped, http(s) only, each once, the furniture left out. */
export function cleanLinks(links: FoundLink[]): FoundLink[] {
  const seen = new Set<string>();
  const out: FoundLink[] = [];
  for (const l of links) {
    const url = realLink(l.url);
    if (!/^https?:\/\//i.test(url) || NOISE.test(url) || NOISE.test(l.text)) continue;
    const key = url.replace(/#$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url, text: l.text.trim().replace(/\s+/g, " ").slice(0, 100) });
  }
  return out;
}

/** A path's part that looks like a token (long, of letters and digits only): not shown. */
const TOKENISH = /^[A-Za-z0-9_\-=%.]{24,}$/;

/** A link shown short: host, path (a token-like part as …), a #route (its own query left out) — never the query. */
export function shownLink(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "";
  }
  const part = (p: string) => (TOKENISH.test(p) && /\d/.test(p) && /[A-Za-z]/.test(p) && !/^[a-z-]+$/i.test(p) ? "…" : p);
  const path = u.pathname.split("/").map(part).join("/").replace(/\/$/, "");
  const route = u.hash.startsWith("#/") ? `#${u.hash.slice(1).split("?")[0].split("/").map(part).join("/")}` : "";
  const shown = `${u.hostname.replace(/^www\./, "")}${path}${route}`;
  return shown.length > 110 ? `${shown.slice(0, 109)}…` : shown;
}
