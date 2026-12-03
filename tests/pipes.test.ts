import assert from "node:assert/strict";
import test from "node:test";
import { evalExpr, FLOW_FILTERS } from "@/plugins/workspace/flows/expr";
import { flowReference } from "@/plugins/workspace/flows/reference";
import { splitPipes } from "@/plugins/workspace/pipes";
import { FILTER_DIFFERENCES, NOT_IN_VIEWS } from "@/plugins/workspace/view-filters";
import { renderView, viewFilterNames, viewReference, type ViewData } from "@/plugins/workspace/view-template";
import type { Property, Row } from "@/plugins/workspace/model";

/** The pipe of views and flows: one cut, the flows' filters in views, and the names that mean something else — written down. */

const NOW = new Date(2026, 11, 3, 12);
const data = (extra: Partial<ViewData> = {}): ViewData => ({ rows: [], props: [], titleName: "Title", state: {}, app: {}, db: { id: 1, title: "T" }, now: NOW, ...extra });

const textIn = (n: unknown): string => (typeof n === "string" ? n : ((n as { c?: unknown[] }).c ?? []).map(textIn).join(""));
const draw = (src: string, extra: Partial<ViewData> = {}) => {
  const r = renderView(src, data(extra));
  return { text: r.nodes.map(textIn).join(""), errors: r.errors.map((e) => e.message), warnings: r.warnings.map((e) => e.message) };
};

/** What `value | call` gives in a view and in a flow, both as JSON (an error: its own text). */
const inView = (v: unknown, call: string): string => {
  const r = draw(`<text>{{ app.v | ${call} | tojson }}</text>`, { app: { v } });
  return r.errors.length ? "error" : r.text;
};
const inFlow = (v: unknown, call: string): string => {
  try {
    return JSON.stringify(evalExpr(`v | ${call}`, { v })) ?? "undefined";
  } catch {
    return "error";
  }
};

test("pipes: cut at the single bars only — not in quotes, brackets or braces, not ||", () => {
  assert.deepEqual(splitPipes(`a | join(' | ') | upper`), ["a", "join(' | ')", "upper"]);
  assert.deepEqual(splitPipes(`a || b | default({"x":"|"})`), ["a || b", `default({"x":"|"})`]);
  assert.deepEqual(splitPipes(`x | f([1|2])`), ["x", "f([1|2])"]);
  // A backslash before a quote: a flow's text goes on, a view's quote ends there (as each did).
  assert.deepEqual(splitPipes(`a | split('\\') | first`), ["a", "split('\\')", "first"]);
  assert.deepEqual(splitPipes(`a | default('it\\'s | here')`, { escapes: true }), ["a", "default('it\\'s | here')"]);
});

const PEOPLE = [
  { name: "Ada", age: 36, city: "London" },
  { name: "bob", age: 7, city: "" },
  { name: "Cy", age: 36, city: "Paris" },
];
const PROBES: [unknown, string][] = [
  [[1, 2, 6], "avg"], [PEOPLE, "avg('age')"], [5, "clamp(1, 3)"], [[1, 2, 3], "count"], ["abc", "count"], [{ a: 1, b: 2 }, "count"],
  ["2026-12-03", "date"], ["", "default('x')"], [null, "default('x')"], [0, "default('x')"], [[1, 2, 3, 4], "drop(1)"], [[3, 4], "first"],
  [{ a: { b: 2 } }, "get('a')"], [{ a: { b: 2 } }, "get('a.b')"], [[5, 6], "get(1)"], [["a", "b"], "join"], [["a", "b"], "join(' / ')"], [{ a: 1 }, "json"],
  [{ a: 1, b: 2 }, "keys"], [[1], "keys"], [[3, 4], "last"], ["AbC", "lower"], [[1, 9, 3], "max"], [PEOPLE, "min('age')"], [3.14159, "number(2)"], ["12,5", "number"],
  [PEOPLE, "pluck('name')"], [PEOPLE, "pluck('age')"], [3, "range"], [[1, 2, 3], "reverse"], [PEOPLE, "sort('name')"], [PEOPLE, "sort('city')"], [[3, 1, 2], "sort"],
  [[1, 2, 3], "sum"], [PEOPLE, "sum('age')"], ["abcdefghij", "truncate(5)"], ["AbC", "upper"],
  [PEOPLE, "where('city', 'London')"], [PEOPLE, "where('name', 'ada')"], [PEOPLE, "where('city')"], [PEOPLE, "where('age', '>', 10)"],
];

test("pipes: a name views and flows both have answers the same, or its difference is written down", () => {
  const both = Object.keys(FLOW_FILTERS).filter((n) => viewFilterNames().includes(n));
  const probed = new Set(PROBES.map(([, c]) => /^\w+/.exec(c)![0]));
  // (the ones a view takes from flows are the same function: only the view's own need a look)
  const differ = new Set<string>();
  for (const [v, call] of PROBES) {
    const name = /^\w+/.exec(call)![0];
    if (inView(v, call) !== inFlow(v, call)) {
      differ.add(name);
      assert.ok(FILTER_DIFFERENCES[name], `${name}: a view and a flow answer differently for ${JSON.stringify(v)} | ${call} (${inView(v, call)} / ${inFlow(v, call)}) — write it into FILTER_DIFFERENCES`);
    }
  }
  assert.deepEqual(
    Object.keys(FILTER_DIFFERENCES).filter((n) => !differ.has(n)),
    [],
    "a listed difference that no probe shows — it is gone, or wants a probe",
  );
  const OWN_PROBED_ELSEWHERE = both.filter((n) => !probed.has(n)).filter((n) => ["avg", "clamp", "count", "date", "default", "drop", "first", "get", "join", "json", "keys", "last", "lower", "max", "min", "number", "pluck", "range", "reverse", "sort", "sum", "truncate", "upper", "where"].includes(n));
  assert.deepEqual(OWN_PROBED_ELSEWHERE, []);
});

test("pipes: a view takes the flows' filters it doesn't have", () => {
  assert.equal(draw(`<text>{{ state.q | trim | capitalize }}</text>`, { state: { q: "  zeff " } }).text, "Zeff");
  assert.equal(draw(`<text>{{ app.l | take(2) | concat(app.m) | join }}</text>`, { app: { l: [1, 2, 3], m: [9] } }).text, "1, 2, 9");
  assert.equal(draw(`<text>{{ app.l | includes(state.x) }}</text>`, { app: { l: ["a", "b"] }, state: { x: "b" } }).text, "true");
  assert.equal(draw(`<text>{{ app.o | has('k') }}</text>`, { app: { o: { k: 1 } } }).text, "true");
  assert.equal(draw(`<text>{{ app.s | replace('a', 'o') | startsWith('bo') }}</text>`, { app: { s: "banana" } }).text, "true");
  // Nothing there is no mistake in a view.
  const nothing = draw(`<text>[{{ app.none | trim }}{{ app.none | addDays(3) }}{{ state.q | startsWith('a') }}{{ app.none | compact | join }}]</text>`, { app: { none: null }, state: { q: "" } });
  assert.deepEqual([nothing.text, nothing.errors], ["[]", []]);
  // A property's value: the value itself, and what is written for a filter that reads a text.
  const props = [{ id: "due", name: "Due", type: "date" }, { id: "n", name: "Amount", type: "number" }] as unknown as Property[];
  const rows: Row[] = [{ id: 1, title: "A", icon: "", cells: { due: "2026-12-30", n: 1234 }, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }];
  const row = draw(`{{#each rows}}<text>{{ Due | addDays(3) }};{{ Amount | padStart(6, '0') }}</text>{{/each}}`, { props, rows });
  assert.deepEqual(row.errors, []);
  assert.match(row.text, /^2027-01-02;\D*0*1/);
  // Rows stay with the view's own filters, and it says so.
  assert.match(draw(`<text>{{ rows | take(1) | count }}</text>`, { props, rows }).errors.join(" "), /take doesn't take rows/);
  // A function of the view's own keeps its name.
  assert.equal(draw(`<def name="chunk" args="s" value="'mine'"/><text>{{ state.q | chunk }}</text>`, { state: { q: "  x " } }).text, "mine");
  // What is left out stays left out, and is said.
  for (const name of Object.keys(NOT_IN_VIEWS)) {
    assert.ok(!viewFilterNames().includes(name), name);
    assert.match(draw(`<text>{{ state.q | ${name}('a', 'b') }}</text>`, { state: { q: "a" } }).errors.join(" "), /no filter/, name);
  }
  // A strict filter still says what is wrong.
  assert.match(draw(`<text>{{ app.n | trim | startsWith(5) }}</text>`, { app: { n: "a" } }).errors.join(" "), /must be text/);
});

test("pipes: where() with one argument in a view is named — it keeps the empty ones", () => {
  const r = draw(`<text>{{ app.l | where('city') | count }}</text>`, { app: { l: PEOPLE } });
  assert.equal(r.text, "1");
  assert.match(r.warnings.join(" "), /where\('city'\) keeps the items where it is empty — write where\('city', 'empty'\) or where\('city', 'filled'\)/);
  assert.deepEqual(draw(`<text>{{ app.l | where('city', 'filled') | count }}</text>`, { app: { l: PEOPLE } }).warnings, []);
});

test("pipes: a flow's where() takes comparisons as a view writes them; get() a position", () => {
  const names = (src: string) => evalExpr(`l | ${src} | pluck('name')`, { l: PEOPLE });
  assert.deepEqual(names("where('age', '>', 10)"), ["Ada", "Cy"]);
  assert.deepEqual(names("where('age', '<=', 7)"), ["bob"]);
  assert.deepEqual(names("where('city', '!=', 'Paris')"), ["Ada", "bob"]);
  assert.deepEqual(names("where('name', 'contains', 'd')"), ["Ada"]);
  assert.deepEqual(names("where('city', 'in', 'London|Paris')"), ["Ada", "Cy"]);
  assert.deepEqual(names("where('city', 'empty', '')"), ["bob"]);
  assert.deepEqual(names("where('city', 'filled', '')"), ["Ada", "Cy"]);
  // As before: one and two arguments.
  assert.deepEqual(names("where('city')"), ["Ada", "Cy"]);
  assert.deepEqual(names("where('age', 36)"), ["Ada", "Cy"]);
  assert.equal(evalExpr("l | get(1)", { l: [5, 6] }), 6);
});

test("pipes: both references list the filters and the differences", () => {
  const flow = flowReference();
  for (const s of ["startsWith('ab')", "padStart(5, '0')", "formatDate('DD.MM.YYYY HH:mm')", "stripHtml", "where('f', '>', 5)"]) assert.ok(flow.includes(s), `flow reference: ${s}`);
  const view = viewReference();
  for (const s of ["FILTERS FROM FLOWS", "capitalize", "addDays(n)"]) assert.ok(view.includes(s), `view reference: ${s}`);
  for (const name of Object.keys(FILTER_DIFFERENCES)) {
    assert.ok(flow.includes(`${name} — here:`), `flow reference: the difference of ${name}`);
    assert.ok(view.includes(`${name} — here:`), `view reference: the difference of ${name}`);
  }
});
