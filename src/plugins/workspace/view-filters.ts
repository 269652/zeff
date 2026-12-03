import { FLOW_FILTERS } from "./flows/expr";
import { STDLIB, stdlibFilters } from "./flows/stdlib";

/**
 * What views and flows have in common as filters. A view has its own (view-template.ts LIST_FILTERS, card-template.ts FILTERS) and
 * takes a flow's besides, for the names it doesn't have. Where both have a name and mean something else by it, that is written down
 * here — told to whoever writes a view or a flow, and held by tests/pipes.test.ts: a name in both either answers the same or is
 * listed. Neither meaning changes under what was already written. Pure; client-safe.
 */

/** What flows have and a view doesn't take, and why. */
export const NOT_IN_VIEWS: Record<string, string> = {
  regexTest: "a view draws by itself: one bad pattern would freeze the page",
  regexMatch: "a view draws by itself: one bad pattern would freeze the page",
  regexAll: "a view draws by itself: one bad pattern would freeze the page",
  regexReplace: "a view draws by itself: one bad pattern would freeze the page",
  repeat: "a view draws by itself: repeated text can fill the memory",
  groupBy: "a view has groupby, which keeps rows as rows",
};

/** The same name, another meaning: what it is in a view, what it is in a flow. */
export const FILTER_DIFFERENCES: Record<string, { view: string; flow: string }> = {
  clamp: { view: "clamp(3): the text cut to 3 lines on the screen", flow: "clamp(lo, hi): a number held between the two" },
  count: { view: "how many items (a text or an object is one — len gives its length)", flow: "how many items (a text: its length, an object: its keys)" },
  date: { view: "the day as people write it (3 Dec)", flow: "the day as YYYY-MM-DD" },
  drop: { view: "drop(i): without the item at position i", flow: "drop(n): without the first n items" },
  get: { view: "get('key') or get(0): one step", flow: "get('a.b'): deep, along a path" },
  keys: { view: "an object's keys (a list has none)", flow: "an object's keys (a list: its positions)" },
  number: { view: "number(2): written for people, in their language", flow: "a text read as a number (round(2) rounds)" },
  pluck: { view: "that field of every item, as texts", flow: "that field of every item, as it is" },
  sort: { view: "items without the value come last", flow: "items without the value sort as empty texts (first when ascending)" },
  truncate: { view: "truncate(5): 5 characters, then …", flow: "truncate(5): 5 characters with the … among them" },
  where: { view: "where('f', v) ignores capitals; where('f') alone keeps the items where f is empty — write 'empty' or 'filled'", flow: "where('f', v) is exact; where('f') keeps the items where f is filled" },
};

/** The names a view takes from flows (`own`: the view's own filter names, which stay what they are). */
export const sharedFilterNames = (own: ReadonlySet<string>): string[] => Object.keys(FLOW_FILTERS).filter((n) => !own.has(n) && !(n in NOT_IN_VIEWS));

const empty = (v: unknown) => v === null || v === undefined || v === "";

/**
 * A flow's filter on a view's value (already plain: no property wrappers, no rows). An empty value is no mistake in a view — a row
 * without a date, a search box nothing is typed into: a list filter gets an empty list, one that reads a text or a number gives nothing.
 */
export function applyShared(name: string, value: unknown, args: unknown[]): unknown {
  const def = FLOW_FILTERS[name];
  if (!def || name in NOT_IN_VIEWS) throw new Error(`There is no filter “${name}”.`);
  const want = def === stdlibFilters[name] ? STDLIB[name].params[0] : undefined;
  if (empty(value)) {
    if (want === "list") return def.fn([], ...args);
    if ((want && want !== "any") || name === "parse" || name === "round") return null;
  }
  return def.fn(value, ...args);
}

/** The names with the way each is called — "padStart(5, '0')", "trim" — as the references list them. */
export function filterSignatures(names: string[]): string[] {
  return names.map((n) => {
    const what = FLOW_FILTERS[n]?.what ?? "";
    const call = what.startsWith(`${n}(`) ? /^\w+\(.*?\)(?=:| →|$)/.exec(what)?.[0] : undefined;
    return call ?? n;
  });
}

/** "clamp — here: …; in a flow: …" for every difference, as seen from one of the two. */
export function differencesText(from: "view" | "flow"): string {
  const other = from === "view" ? "flow" : "view";
  return Object.entries(FILTER_DIFFERENCES)
    .map(([n, d]) => `${n} — here: ${d[from]}; in a ${other}: ${d[other]}`)
    .join(". ");
}
