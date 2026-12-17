/**
 * What Zeff records about its own use (docs/usage.md) — the shapes, and how a page's address becomes a name. Names and counts
 * only: which page, flow, function, button action, tool or AI step, when, how long, whether it failed. Never a text of yours,
 * never what a page showed or what you typed. No imports: the page's beacon reads it too.
 */

/**
 *  - page    a page opened: its route ("/todos", "/workspace/[id]" with the page's number as ref); ms: how long it was in view
 *  - flow    a flow run: its name; via: what started it (click, view, schedule, event, manual …)
 *  - lambda  a function run: its name
 *  - action  one of Zeff's own actions done from a view (a button's do=, a <data do>): its name; via: click or view
 *  - tool    a tool called over MCP: its name; via: agent (a run of Zeff's) or session (one of your own)
 *  - ai      an AI step: the task's name
 *  - error   a page or request that failed: its route; via: where (page, render, route, action …)
 */
export const USE_KINDS = ["page", "flow", "lambda", "action", "tool", "ai", "error", "undo", "slot"] as const;
export type UseKind = (typeof USE_KINDS)[number];
export const isUseKind = (v: unknown): v is UseKind => (USE_KINDS as readonly unknown[]).includes(v);

/** One use as it is recorded. */
export type Use = { kind: UseKind; name: string; ref?: string; via?: string; ms?: number | null; ok?: boolean };

/** One use as it was kept. */
export type UseEvent = { id: number; at: string; day: string; hour: number; kind: UseKind; name: string; ref: string; via: string; ms: number | null; ok: boolean };

/** A thing's totals over some days. */
export type UseTotal = { kind: UseKind; name: string; ref: string; n: number; fails: number; ms: number; days: number; last: string };

/** How long single uses are kept, and a day's totals. */
export const KEEP_EVENT_DAYS = 90;
export const KEEP_TOTAL_DAYS = 730;

/** The preference of the switch (Privacy → What Zeff notes about its use): false is off; not set is on. */
export const RECORDING_PREF = "usage.recording";

/** A page counts as in view at most this long (a tab left open over night isn't eight hours of use). */
export const MAX_VIEW_MS = 4 * 3600_000;

/** The parts of an address that name a part of Zeff (a plugin, a settings tab) — kept; any other is somebody's or something's: left out. */
const NAMING_PARAMS = new Set(["integration", "tab", "plugin", "panel"]);
/** The query's parts that name a page of its own within a page (the Todos page's tickets) — the first one set is kept, no other. */
const NAMING_QUERY = ["part", "view", "tab"];
const NAME_PART = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const NUMBER = /^\d{1,12}$/;

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * A page's address as a name: the route with what it was opened for taken out — "/workspace/12" is "/workspace/[id]" with the
 * ref "12" (a page's number says which page, not what is on it), "/personen/anna-b" is "/personen/[...slug]" (whose page it
 * was isn't kept), "/settings/gmail" stays (it names a part of Zeff). `params`: the route's, as useParams() gives them. The
 * query and the anchor are never part of it.
 */
export function routeName(pathname: string, params: Record<string, string | string[] | undefined> = {}, query?: { get(key: string): string | null }): { name: string; ref: string; /** A page at a name instead of its number ("/workspace/habits"): the server looks its number up — the name itself isn't kept. */ slug?: string } {
  const route = routeOnly(pathname, params);
  // (the part of a page that is a page of its own: /todos?part=tickets)
  const sub = NAMING_QUERY.flatMap((k) => {
    const v = query?.get(k) ?? "";
    return NAME_PART.test(v) ? [`${k}=${v.toLowerCase()}`] : [];
  })[0];
  const id = typeof params.id === "string" ? decoded(params.id) : "";
  return { name: sub ? `${route.name}?${sub}` : route.name, ref: route.ref, ...(!route.ref && NAME_PART.test(id) && !NUMBER.test(id) ? { slug: id } : {}) };
}

function routeOnly(pathname: string, params: Record<string, string | string[] | undefined>): { name: string; ref: string } {
  const parts = pathname.split(/[?#]/)[0].split("/").filter(Boolean).map(decoded);
  const out: string[] = [...parts];
  let ref = "";
  // (the catch-alls first: their values are a run of parts, at the address's end)
  for (const [key, value] of Object.entries(params)) {
    if (!Array.isArray(value) || !value.length) continue;
    const run = value.map(decoded);
    const start = parts.length - run.length;
    if (start >= 0 && run.every((v, i) => parts[start + i] === v && out[start + i] === v)) out.splice(start, run.length, `[...${key}]`);
  }
  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== "string" || !value) continue;
    const v = decoded(value);
    const i = out.lastIndexOf(v);
    if (i < 0) {
      // (a page served under another address: its number still says which)
      if (!ref && NUMBER.test(v)) ref = v;
      continue;
    }
    if (NAMING_PARAMS.has(key) && NAME_PART.test(v)) continue;
    if (!ref && NUMBER.test(v)) ref = v;
    out[i] = `[${key}]`;
  }
  return { name: cleanRoute(`/${out.join("/")}`), ref };
}

/**
 * A route as it may be kept: each part a name ("todos", "[id]", "[...slug]") — a number is a "[n]", anything else a "[…]"; at
 * most 8 parts. Of a query only the one part that names a page of its own stays ("?part=tickets").
 */
export function cleanRoute(route: string): string {
  const [path, query = ""] = route.split("#")[0].split("?");
  const parts = path.split("/").filter(Boolean).slice(0, 8);
  const sub = new RegExp(`^(${NAMING_QUERY.join("|")})=[a-z0-9][a-z0-9._-]{0,63}$`, "i").test(query) ? `?${query.toLowerCase()}` : "";
  return `/${parts.map((p) => (/^\[(\.\.\.)?[a-z][a-z0-9_]{0,30}\]$/i.test(p) ? p : NUMBER.test(p) ? "[n]" : NAME_PART.test(p) ? p.toLowerCase() : "[…]")).join("/")}${sub}`;
}

/** A name as it may be kept: one line, at most 120 characters. */
export const cleanName = (name: unknown): string => String(name ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120);
