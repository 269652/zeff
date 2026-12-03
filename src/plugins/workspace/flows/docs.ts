import type { CatalogEntry } from "./declare";
import { needsLine } from "./needs";
import { flowReference } from "./reference";

/**
 * What workspace_flow_docs answers: the flow language and the actions. There are far more actions than a reader takes in at once
 * (the Workspace assistant reads a docs answer up to agent.ts resultCap and no further), so the answer is in two steps: the families
 * every app is built from in full and every other action by name — then the ones asked for, in full. Pure.
 */

/** How long an answer may be to be read whole (agent.ts resultCap gives the flow docs a little more). */
export const FLOW_DOCS_MAX = 30_000;

/** The families every kind of app is built from: told in full with the language, in this order, while there is room. */
export const CORE_FAMILIES = ["db", "row", "rows", "ai", "web", "files", "data", "store", "pref", "extract", "lookup", "hint", "signal", "notify", "http", "api", "fn", "meta"];

const familyOf = (name: string) => name.split(".")[0];

export const actionLine = (a: CatalogEntry): string =>
  `- ${a.name} — ${a.summary} Input: ${a.input.map((f) => `${f.name}${f.required ? "*" : ""} (${f.type}${f.options ? `: ${f.options.join("|")}` : ""})`).join(", ") || "none"}. Gives: ${a.output}.${needsLine(a) ? ` ${needsLine(a)}` : ""}`;

/** "time: entry-add, entry-hours" per family, in the catalog's order. */
function byFamily(catalog: CatalogEntry[]): string {
  const families = new Map<string, string[]>();
  for (const a of catalog) families.set(familyOf(a.name), [...(families.get(familyOf(a.name)) ?? []), a.name.slice(familyOf(a.name).length + 1) || a.name]);
  return [...families].map(([f, names]) => `${f}: ${names.join(", ")}`).join("\n");
}

/** The actions asked for: by name, by family ("time" or "time.*"). */
function askedFor(catalog: CatalogEntry[], asked: string[]): { found: CatalogEntry[]; unknown: string[] } {
  const found = new Set<CatalogEntry>();
  const unknown: string[] = [];
  for (const raw of asked) {
    const name = raw.trim().replace(/\.\*$/, "");
    const hits = catalog.filter((a) => a.name === name || familyOf(a.name) === name);
    if (!hits.length) unknown.push(raw);
    for (const a of hits) found.add(a);
  }
  return { found: [...found], unknown };
}

/** As many lines as fit in `room`, and the actions that didn't. */
function fitting(actions: CatalogEntry[], room: number): { lines: string[]; left: CatalogEntry[] } {
  const lines: string[] = [];
  let used = 0;
  for (let i = 0; i < actions.length; i++) {
    const line = actionLine(actions[i]);
    if (used + line.length + 1 > room) return { lines, left: actions.slice(i) };
    lines.push(line);
    used += line.length + 1;
  }
  return { lines, left: [] };
}

export function flowDocs(catalog: CatalogEntry[], lookupIds: string[], asked: string[] = []): string {
  const howToAsk = 'ask workspace_flow_docs with actions (e.g. ["time.*", "mail.send"]) for inputs, output and what an action needs before using it';
  if (asked.length) {
    const { found, unknown } = askedFor(catalog, asked);
    const { lines, left } = fitting(found, FLOW_DOCS_MAX - 2000);
    return [
      found.length ? `ACTIONS asked for (inputs: * required; Gives: what the step's output holds):\n${lines.join("\n")}` : "",
      left.length ? `Too many at once — ask again for these:\n${byFamily(left)}` : "",
      unknown.length ? `There is no action or family: ${unknown.join(", ")}. The families: ${[...new Set(catalog.map((a) => familyOf(a.name)))].join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  const language = flowReference();
  const sources = `LOOKUP SOURCES (lookup.search source=): ${lookupIds.join(", ") || "none"}`;
  // (room for the full lines: what is left once the language and the names of everything are in)
  let room = FLOW_DOCS_MAX - language.length - sources.length - byFamily(catalog).length - 600;
  const full: string[] = [];
  const told = new Set<CatalogEntry>();
  for (const family of CORE_FAMILIES) {
    const actions = catalog.filter((a) => familyOf(a.name) === family);
    const lines = actions.map(actionLine);
    const size = lines.reduce((n, l) => n + l.length + 1, 0);
    if (!actions.length || size > room) continue;
    room -= size;
    full.push(...lines);
    for (const a of actions) told.add(a);
  }
  const rest = catalog.filter((a) => !told.has(a));
  return [
    language,
    `ACTIONS every app is built from, in full (inputs: * required; Gives: what the step's output holds):\n${full.join("\n")}`,
    rest.length ? `EVERY OTHER ACTION by name (family: names — the action is family.name) — ${howToAsk}:\n${byFamily(rest)}` : "",
    sources,
  ]
    .filter(Boolean)
    .join("\n\n");
}
