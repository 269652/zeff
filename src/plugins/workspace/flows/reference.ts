import { differencesText, filterSignatures } from "../view-filters";
import { FLOW_FILTERS } from "./expr";
import { EVENTS, NODE_KINDS, type FlowNodeKind, type FlowPermissions } from "./types";

/**
 * The flow language as the AI reads it before writing a flow (workspace_flow_docs) — made from what the code has: every kind
 * of step (NODE_NOTES has one line per kind in types.ts, or it doesn't compile), every permission a flow can ask for
 * (PERMISSION_NOTES: one per field of FlowPermissions), every event a trigger can wait for (EVENTS). The actions a step can run
 * come from the catalog (declare.ts), beside this. Client-safe.
 */

/** How each kind of step is written, and what it does. */
export const NODE_NOTES: Record<FlowNodeKind, string> = {
  action: "{ kind: action, action, input: { … }, retry, onError: continue } — runs an action of the catalog; retry: tries again that often; onError=continue: its error is its output",
  set: "{ kind: set, vars: { name: value } } — sets variables (vars.name)",
  if: "{ kind: if, when, then: [], else: [] } — when: a condition (steps.r.count > 3 and not vars.done)",
  switch: "{ kind: switch, on, cases: [{ value, nodes }], default: [] } — on: an expression (input.action); the case whose value is its text runs, else default",
  foreach: "{ kind: foreach, items, as, nodes, max } — its nodes once per item (item, index; `as` names the item too); items: an expression (steps.q.rows); its output: each round's last output",
  parallel: "{ kind: parallel, branches: [[…], […]] } — the branches side by side; its output: each branch's last output",
  try: "{ kind: try, nodes, catch, finally } — when a node fails the catch nodes run (error.message); the finally nodes run either way",
  script: "{ kind: script, code, input } — JavaScript in a sandbox (no network, no files): input, steps, vars, item are there as data; `return` the output; log(...)",
  ask: "{ kind: ask, title, text, fields: [{ name, kind: scale|number|choice|yesno|text, label, min, max, options, required }], expiresMinutes } — asks the user (a card on every page of Zeff) and waits; output { <field>: answer, at }; unanswered it lapses, a newer one of the same flow replaces it",
  approve: "{ kind: approve, title, text, options } — waits for the user's choice; output { choice, note }",
  wait: "{ kind: wait, minutes | until } — waits a while, or until a time (an expression giving an ISO date)",
  call: "{ kind: call, flow, input } — runs another flow by its name; its output is the other's",
  return: "{ kind: return, value } — ends the flow with this output",
  fail: "{ kind: fail, message } — ends the flow as failed",
  fn: "{ kind: fn, name, params: [a, b], nodes, output } — a function of the flow's own: its params are vars.<param> inside; defined wherever it stands, called by apply (it may call itself, at most 20 deep)",
  apply: "{ kind: apply, fn, args: { a: value } } — calls a function made with fn; its output is what the function returns (a return node, its output, or its last node)",
  while: "{ kind: while, when, nodes, max } — its nodes again while the condition holds (at most max rounds, 200 by default); its output: each round's last output",
  tx: "{ kind: tx, nodes } — its nodes as one database transaction: their writes (core.sql.exec, core.pref.set) are kept together or not at all; only nodes that never wait may stand inside (no http, ai, ask, approve, wait, parallel, call, script)",
};

/** What a flow can ask for (`permissions`) — and what it is for. */
export const PERMISSION_NOTES: Record<keyof FlowPermissions, string> = {
  web: "['api.example.com' | '*.example.org' | '*'] — the web addresses it may fetch",
  write: "[database id | '@pkg.iN'] | 'all' — the databases it may write",
  create: "true — may make databases (db.ensure), and write the ones it made",
  ai: "true — may use the AI",
  send: "true — may send things out of Zeff (mail, messages)",
  api: "true — may run every command of Zeff's apps (see commands) and call plugin methods not marked safe for automations",
  commands: "['time.entry-add' | 'time.*'] — the commands of Zeff's apps it may run, each by its name or a family: the actions the catalog marks “a command” (they change what an app keeps). Ask for exactly the ones the steps name; api allows all",
  sync: "['gcalendar'] — the sources it may read into Zeff",
  store: "['<plugin>.<store>'] — the plugins' stores it may read and write",
  oauth: "['<plugin>.<id>'] — the sign-ins it may use",
  driver: "['name'] — the driver functions it may run (a scraper in the automation browser)",
  money: "true — may book money (payments, what a payment settles)",
  todos: "true — may mark todos done",
  hints: "true — may leave hints on pages of Zeff (hint.put)",
  assistant: "true — may hand a request to the Workspace assistant (assistant.run), who makes and changes pages, views and flows with all its tools; what it makes that runs code stays switched off, and the run can be undone as one",
  meta: "['read', 'pages', 'databases', 'schema:<id>', 'blocks', 'flows', 'plugins', 'delete'] — the parts of Zeff's structure it may read or change (meta.*)",
  sql: "['table'] — the tables core.sql.query may read",
  sqlWrite: "['table'] — the tables core.sql.exec may change",
  sqlMaxRows: "N — the rows a query gives at most (5000; up to 50000)",
  fs: "[{ root: '/absolute/folder', write, maxEntries, maxBytes }] — the folders core.fs.* may reach",
  secret: "['NAME'] — the secrets core.http may put into a header (never readable by the flow)",
  pref: "['finances.*'] — the preferences it may read and write",
  runTimeoutMs: "N — the most milliseconds one run may take",
  maxSteps: "N — the most nodes one run may take (500)",
};

export function flowReference(): string {
  return [
    `FLOWS — what an app does on the server. A flow: { name (lowercase, dots: movie.enrich), title, description, inputs: [{ name, type: text|number|boolean|json|list|date|url|db|row, required, default, label }], nodes: [...], output (an expression; none: the last node's output), triggers: [{ kind: manual } | { kind: schedule, everyMinutes (+ from: '08:00', to: '22:00' — only in those hours) | at: '07:30', days: [0..6] (0 Sunday) } | { kind: event, event: ${EVENTS.join("|")}, db, field, equals, name }], permissions (asked for — see PERMISSIONS), lookup: { label, what, fields: { name: what it is }, slow } (makes it a lookup source 'flow.<name>': called with input.mode 'search' (input.query, input.language) → hits [{ id, title, subtitle, image }]; mode 'details' (input.id) → the fields) }.`,
    `NODES (each has an id; its output is steps.<id> for the nodes after it) — ${NODE_KINDS.length} kinds:\n${NODE_KINDS.map((k) => `- ${NODE_NOTES[k]}`).join("\n")}`,
    `PERMISSIONS (only asked for: the user grants them — until then a node that needs one fails and says what is missing):\n${(Object.keys(PERMISSION_NOTES) as (keyof FlowPermissions)[]).map((k) => `- ${k}: ${PERMISSION_NOTES[k]}`).join("\n")}`,
    "EXPRESSIONS in any text: {{ input.q }}, {{ steps.search.hits[0].id }}, {{ steps.list.rows | pluck('title') | join(', ') }}, {{ row.Status }} (the row a button or an event is about), {{ secrets.TMDB_KEY }} (keys the user set; never logged), {{ env.today }}, {{ env.local }} (now, local: 2026-11-08T14:00 — for a date field with its time), {{ env.hour }}; a text that is only {{ … }} keeps the value's kind (a list stays a list). Conditions: steps.r.count > 3 and not vars.done.",
    `FILTERS (after |): ${filterSignatures(Object.keys(FLOW_FILTERS)).join(", ")}. where('f', '>', 5) compares (=, !=, >, <, >=, <=, contains, in 'a|b', empty, filled).`,
    `THE SAME NAME, ANOTHER MEANING in a view — ${differencesText("flow")}.`,
    "In a view: <button run=\"name\" with=\"q={{ state.q }}\" into=\"result\"/>, <data name=\"x\" flow=\"name\" with=\"…\"/> (workspace_view_template_docs).",
  ].join("\n");
}
