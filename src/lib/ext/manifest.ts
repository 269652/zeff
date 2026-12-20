import path from "node:path";
import { z } from "zod";
import { KERNEL_SERVICES, type KernelService } from "@/kernel/services";
import { PROMPT_GROUPS } from "@/lib/prompts/groups";
import { PLUGIN_CATEGORIES } from "./categories";

export { PLUGIN_CATEGORIES, type PluginCategoryId } from "./categories";

/**
 * External plugins: a folder in <data>/plugins/<id>/ with a zeff-plugin.json — loaded when Zeff
 * runs, no rebuild, no source changes. This is the manifest's definition (docs/plugins/manifest.md
 * is its reference, docs/plugins/zeff-plugin.schema.json its JSON Schema, generated from here).
 *
 * Client-safe: no database, no file access.
 */

/** The version of the extension API this Zeff speaks (a plugin says which it was written for). */
export const API_VERSION = 1;

/**
 * What a plugin may be allowed to do — each named in its manifest, granted by you when you enable it.
 * A permission is an id like "work.read": Zeff brings `prompt`, `exec` and `network`; every plugin that
 * brings API methods brings the permissions they use (see lib/plugins/api.ts, GET /ext/docs for the list).
 */
export type Permission = string;
/** Set by lib/plugins/api-point.ts: whether some plugin brings the permission. Without it, every well-formed id passes. */
let permissionCheck: (p: string) => boolean = () => true;
export const setPermissionCheck = (fn: (p: string) => boolean) => {
  permissionCheck = fn;
};
const permissionId = z.string().regex(/^[a-z][a-z0-9]*(\.[a-z0-9]+)*$/, "a permission id like work.read or exec").refine((p) => permissionCheck(p), "no plugin brings this permission");

/**
 * The events a hook can listen to (docs/plugins/hooks.md). Like permissions they are brought by plugins
 * (Code: work.run.started, work.run.finished, work.changed; Todos: todos.changed; Kanban: kanban.changed …).
 */
export type ExtEvent = string;
let eventCheck: (e: string) => boolean = () => true;
/** Set by lib/plugins/api-point.ts: whether some plugin brings the event. */
export const setEventCheck = (fn: (e: string) => boolean) => {
  eventCheck = fn;
};
const eventId = z.string().regex(/^[a-z][a-z0-9]*(\.[a-z0-9]+)+$/, "an event name like work.run.finished").refine((e) => eventCheck(e), "no plugin brings this event");

/** Ids a plugin can't take: they're Zeff's own paths under /ext. */
export const RESERVED_IDS = ["sdk", "docs", "view", "raw"];

const slug = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,39}$/, "lower-case letters, digits and dashes, starting with a letter (2–40 characters)")
  .refine((s) => !RESERVED_IDS.includes(s), "this id is reserved");

const shortId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, "lower-case letters, digits and dashes, starting with a letter");

/** A path inside the plugin's folder: relative, no "..". */
const relPath = z
  .string()
  .min(1)
  .max(200)
  .refine((p) => !path.isAbsolute(p) && !/^[a-zA-Z]:/.test(p) && !p.split(/[\\/]/).includes(".."), "a path inside the plugin's folder (relative, no ..)");

const mcpStdio = z.object({
  command: z.string().min(1).max(300).describe('The program. "node" is the Node that runs Zeff; "./x" is relative to the plugin folder.'),
  args: z.array(z.string().max(1000)).max(50).default([]),
  env: z.record(z.string(), z.string().max(2000)).default({}),
});
const mcpHttp = z.object({
  url: z.url({ protocol: /^https?$/ }).describe("An http(s) MCP endpoint."),
  headers: z.record(z.string(), z.string().max(2000)).default({}),
});

const command = z.object({
  id: shortId,
  label: z.string().min(1).max(40).describe('What the "/" menu shows.'),
  description: z.string().max(200).default(""),
  template: z.string().min(1).max(8000).describe("The text put into the message box when picked. May contain line breaks."),
});

const panel = z.object({
  id: shortId,
  title: z.string().min(1).max(40),
  entry: relPath.describe("The panel's HTML page, relative to the plugin's ui/ folder."),
  placement: z
    .enum(["tab", "session"])
    .default("tab")
    .describe('"tab": a view of its own, linked in Code\'s sidebar. "session": a drawer beside a session, which gets that session\'s ids.'),
});

const app = z.object({
  panel: shortId.optional().describe("The id of one of the plugin's panels (workPanels) this entry opens. Or page."),
  page: z
    .string()
    .regex(/^@[a-z0-9][a-z0-9.-]*\.i\d+$/, 'a page of one of its packages: "@<package id>.i<n>"')
    .optional()
    .describe('A page one of its packages (workspacePackages) brings, as "@<package id>.i<n>": opened as it is in the Workspace — an app made of the kit. Or panel.'),
  label: z.string().min(1).max(30).describe("Its name in the menu."),
  short: z.string().min(1).max(12).describe("Its name in the header, when you put it there."),
  hint: z.string().max(80).default("").describe("A line under the name in the menu."),
});

const hook = z.object({
  command: z.array(z.string().max(1000)).min(1).max(50).describe('Program and arguments, no shell. "node" is the Node that runs Zeff; "./x" is relative to the plugin folder.'),
  timeoutMs: z.number().int().min(200).max(30000).default(5000),
});

const fnDecl = z.object({
  name: shortId.describe("Its name: how it is called (plugin id + this)."),
  title: z.string().max(80).default(""),
  description: z.string().max(300).default(""),
  runtime: z.enum(["python", "node"]).describe("The language of its file: it runs like a Notebook cell, in a Docker container (or on this computer), by the Notebook plugin."),
  file: relPath.describe("Its code, relative to the plugin folder. The arguments arrive as `inputs` (and as variables); what it returns — its last expression, or a top-level return — is the result."),
  input: z.record(z.string().max(60), z.string().max(200)).default({}).describe("The arguments it takes: name → what it is (documentation)."),
  needs: z.array(z.string().max(60)).max(30).default([]).describe("What of Zeff its code reads or changes through zeff.* (tables, metrics, outputs, databases, database:<id>, write:outputs, write:database:<id>, delete:database:<id>, meta:…, call:<plugin>.<name>): you grant them for the function in Settings → Notebook; without them the call is refused."),
  timeoutSeconds: z.number().int().min(1).max(600).default(60),
  webhook: z.boolean().default(false).describe("Programs outside Zeff may call it: POST /api/ext/hook/<plugin>/<name> with a secret you make in Settings → Notebook (only the functions that say so)."),
  image: z
    .string()
    .regex(/^[\w][\w./:@-]{0,200}$/, "an image name: python:3.12, node:22 …")
    .optional()
    .describe(
      "The container image it runs in instead of the Notebook's for its language — one that has the tools it needs (python:3.12 has git and a compiler): it then runs only in a container (never on this computer itself, whatever the Notebook's mode), sealed off like every Notebook container, in a session and folder of its own that are kept.",
    ),
  volume: z
    .string()
    .regex(/^\/opt\/[a-z0-9][a-z0-9_.-]{0,40}$/, "a folder under /opt: /opt/lean …")
    .optional()
    .describe(
      "With image: a folder in its container (/opt/<name>) kept in a Docker volume of the plugin's own — for a toolchain or cache the function installs. Unlike the session's folder (/work, shared from this computer: slow for many files on Windows and macOS), it is fast everywhere; functions of the plugin naming the same folder share it.",
    ),
});

const flowActionDecl = z.object({
  name: shortId.describe("Its name in flows: <plugin id>.<this>."),
  label: z.string().min(1).max(60),
  summary: z.string().max(400).default("").describe("What it does — the Studio shows it and the AI reads it when it builds a flow."),
  group: z.string().max(30).default("plugin"),
  function: shortId.describe("The plugin function (contributes.functions) that does it: its arguments are the action's input, its result the action's output."),
  input: z
    .array(z.object({ name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "letters, digits and _, starting with a letter").max(40), type: z.enum(["text", "number", "boolean", "json", "list", "date", "url"]).default("text"), label: z.string().max(60).optional(), required: z.boolean().optional(), help: z.string().max(200).optional() }))
    .max(20)
    .default([]),
  output: z.string().max(200).default("what the function returns"),
  writes: z.boolean().default(false).describe("It changes something: a dry run of a flow does not call it."),
  view: z
    .enum(["auto", "click"])
    .optional()
    .describe('A view may do it as you (src/os/rights.ts): "auto" — by itself (<data do>, a check) and on a click; "click" — only on a click (<button do>). Without: only flows granted it. An action that writes takes a click.'),
});

const chatDecl = z.object({
  id: shortId,
  title: z.string().max(80).default(""),
  rules: relPath.describe("A text file with the agent's rules. {{name}} is replaced by what the context function gives (a list becomes lines); {{key}}, {{plugin}} and {{chat}} are always there."),
  context: shortId.optional().describe("The plugin function that gives the values for the rules, called with { key } each time a session starts."),
  tools: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/).max(60)).max(40).default([]).describe("Zeff's MCP tools the agent may use beside the chat's own (workspace_call_function calls the plugin's functions)."),
  home: z.string().max(60).optional().describe("Where what the chat makes goes when it names no place — a database, a page, a flow: a page's id, or its place in the plugin's package (@my-pkg.i4)."),
  conversation: z
    .object({
      database: z.string().max(60).describe("The database that keeps the conversation, one row per message: its id, or its place in the plugin's package (@my-pkg.i9)."),
      text: z.string().max(60).describe("The field with the message's text (the row's title column is a short form of it)."),
      role: z.string().max(60).describe("A choice field for who said it."),
      roles: z
        .object({ you: z.string().max(40).default("you"), agent: z.string().max(40).default("agent"), system: z.string().max(40).default("system") })
        .default({ you: "you", agent: "agent", system: "system" })
        .describe('The names of the choices in that field: the person, the agent ("teacher", "coach" …), what happened on the side.'),
      key: z.string().max(60).describe("The field that tells which key (which lesson, ticket …) the message belongs to."),
      kind: z.string().max(60).optional().describe('A choice field for the kind of message: "message" for what is said, and the kinds `watch` names.'),
      run: z.string().max(60).optional(),
      order: z.string().max(60).optional(),
      at: z.string().max(60).optional(),
      shown: z
        .string()
        .max(60)
        .optional()
        .describe('A field for what Zeff\'s tools showed in the chat (a widget the agent built, a board): each becomes a message of its own — kind "widget", "tickets", "mod" or "lambda", its whole content as JSON in this field — drawn where it was said with <embed value="{{ Field }}"/>.'),
      watch: z
        .array(z.object({ function: shortId, kind: z.string().min(1).max(40), field: z.string().max(60).optional() }))
        .max(10)
        .default([])
        .describe("Calls of the plugin's functions that are messages of their own, in the kind named (an exercise made, a step mastered): { function, kind, field? } — `field` is the argument whose value is the message's text."),
    })
    .optional()
    .describe("Keep the conversation in a database the person can edit: what is changed there is what the agent goes on with."),
  only: z
    .boolean()
    .default(false)
    .describe(
      "The agent gets only the tools listed — none of the chat's own (todos, mail, the knowledge …), and workspace_call_function only for this plugin's functions; Zeff refuses any other. For an agent that reads pages from the web: what it reads can't make it reach your data.",
    ),
  autopilot: z
    .object({
      function: shortId.optional().describe("The plugin function that gives the next message, called with { key, used, budget } (tokens in the last hour, the hour's budget): { message, title? } (title: the todo of a conversation it begins) — or { stop: true, why } to end the autopilot."),
      message: z.string().max(2000).default("").describe("The next message when there is no function (or it gives none)."),
    })
    .optional()
    .describe("The chat may go on by itself (switched on per conversation, with a budget of tokens per hour — the flow actions chat.autopilot and chat.autopilot-set): when the agent's turn is over, the next message is sent for you."),
});

const scheduleDecl = z.object({
  id: shortId,
  function: shortId.describe("The plugin function that is run."),
  everyMinutes: z.number().int().min(5).max(10080).describe("How often (5 minutes to a week), as long as Zeff is running and the plugin is on."),
  args: z.record(z.string().max(60), z.unknown()).default({}).describe("The arguments it is called with."),
});

/** An id its plugin's id is put in front of ("my-plugin.birds"): lower-case, digits, dots, dashes. */
const dotId = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/).max(60);

const lookupDecl = z.object({
  id: dotId.describe("How a template names it: <plugin id>.<this>."),
  label: z.string().min(1).max(60),
  what: z.string().max(300).default("").describe("One line: what it finds (the AI reads it)."),
  fields: z.record(z.string().max(60), z.string().max(200)).default({}).describe("The fields a hit has: name → what it is."),
  credit: z.string().max(200).optional(),
  slow: z.boolean().default(false),
  search: shortId.describe("The plugin function that searches: gets { query, language }, gives back a list of { id, title, subtitle?, image? }."),
  details: shortId.describe("The plugin function that reads one hit: gets { id, language }, gives back its fields by name (text, number, list of texts or null)."),
});

const sourceDecl = z.object({
  id: dotId.describe("Its id: <plugin id>.<this>."),
  label: z.string().min(1).max(60),
  icon: z.string().max(8).default("🔌"),
  hint: z.string().max(200).default("").describe("One line: what the records are."),
  read: shortId.optional().describe("The plugin function that reads the records: gives back a list of { ref, title, key?, fields?, text?, url?, updatedAt? }."),
  lambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).optional().describe("Or a lambda of the plugin (kind function) that reads them — no Notebook needed; its records may also say status, typed (fields of fixed id and type) and dataType."),
  replaces: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).optional().describe("A port's: the built-in's source it stands in for (its id, as the databases name it) — only its own built-in's (lib/ext/stores.ts REPLACEABLE_SOURCES)."),
  noNewRows: z.boolean().default(true).describe("The records are only read from where they live: a row cannot be made by hand."),
  pull: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).optional().describe("A two-way source: a flow of the plugin that gets { rows: [{ cells }] } (the rows of the database it fills) before each read and takes back what was edited in them (a box ticked off)."),
  lockedFields: z.array(z.string().max(40)).max(40).default([]).describe("Fields (by their id) the records fix: not changed by hand on the rows the source brings."),
}).refine((s) => !!s.read || !!s.lambda, { message: "a source reads its records by a function (read) or a lambda" });

const fieldTypeDecl = z.object({
  id: dotId.describe("Its id: <plugin id>.<this>."),
  label: z.string().min(1).max(40),
  icon: z.string().max(8).default("🏷️"),
  description: z.string().max(200).default(""),
  display: z.enum(["text", "rating", "progress", "badge", "link"]).default("text"),
  max: z.number().int().min(1).max(20).optional().describe("Stars, for the rating display."),
  href: z.string().max(300).optional().describe("A link's address with {value} in it."),
  kind: z.enum(["text", "number", "choice"]).default("text").describe("What an entry is: any text (checked by `pattern`), a number (between `min` and `max`) or one of `options`."),
  pattern: z.string().max(200).optional().describe("A regular expression a text entry must match."),
  min: z.number().optional(),
  maxValue: z.number().optional().describe("The largest number (kind number)."),
  options: z.array(z.string().max(60)).max(100).default([]),
});

// The stored forms of the Workspace's extension points (docs/kernel-contract.md): what a built-in plugin brings in TypeScript, an
// external plugin declares here — a formula, or a function of its own that answers.
const formulaFnDecl = z.object({
  name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/, "a formula name: letters and digits, starting with a small letter"),
  args: z.array(z.string().regex(/^[a-zA-Z][\w]{0,39}$/)).max(8).default([]).describe('Its arguments, by name — read in `value` as prop("name").'),
  value: z.string().min(1).max(2000).describe('What it gives: a formula of Zeff\'s formula language, its arguments as prop("name") — no code, nothing it can change.'),
  what: z.string().max(200).default("").describe("One line: what it gives (the formula help and the AI read it)."),
  unit: z.string().max(20).optional(),
});
const personFormulaDecl = z.object({
  name: z.string().regex(/^[A-Za-zÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß]{0,39}$/, "a formula name: letters and digits"),
  aliases: z.array(z.string().regex(/^[A-Za-zÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß]{0,39}$/)).max(5).default([]).describe("Its other names (English …)."),
  unit: z.string().max(20).default(""),
  what: z.string().max(200).default(""),
  lambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).describe('The lambda (kind function) that keeps the snapshot: { "total": number, "byId": { "<contact id>": number }, "byName": { "<lower-case name>": number } } — byName for what has no contact, matched by the contact\'s name or alias.'),
  args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}).describe("What the lambda is called with."),
  everyMinutes: z.number().int().min(1).max(1440).default(5),
});
const aiTaskDecl = z.object({
  id: shortId,
  label: z.string().min(1).max(60).describe("Its name in Settings → AI."),
  what: z.string().max(300).default("").describe("What the AI does in it, in a sentence."),
  idempotent: z.boolean().optional().describe("The same input gives an equal answer: a repeat within minutes is answered from memory."),
  small: z.boolean().optional().describe("Short and frequent: when Settings → AI names no model for it, a small one of its backend (Claude: Haiku)."),
});
const knowledgeDocsDecl = z.object({
  id: shortId,
  lambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).describe('The lambda (kind function) giving the pages for the knowledge server: [{ "id", "space", "title", "url", "version", "updatedAt", "author", "body" }] (the id starts with "zeff:" so it counts as one of Zeff own sources).'),
  args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}).describe("What the lambda is called with."),
  everyMinutes: z.number().int().min(1).max(1440).default(30),
  replaces: z.string().max(60).optional().describe("The id of the built-in plugin whose pages these are: only given while that one is not installed."),
});
const docGeneratorDecl = z.object({
  id: shortId,
  label: z.string().min(1).max(80).describe("Its name, as a todo's plan shows it (\"Payslips from ADP World\")."),
  describe: z.string().min(1).max(600).describe("What it is — for the AI planning a todo to match it to what is needed (\"payslips / salary statements of the last months\")."),
  documents: z.object({
    source: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).describe("The documents it is: those this plugin's sync stored with documents.add under this source."),
    newest: z.number().int().min(1).max(24).default(3).describe("How many of them, the newest first."),
  }),
  flow: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).optional().describe("Its sync flow, run first (it fetches what is new — the payslips not taken yet); offered even before it has run once."),
});
const metricDecl = z.object({
  id: shortId,
  label: z.string().min(1).max(60).describe("Its name as a Kennzahl (formulas read it with kennzahl(\"…\"))."),
  unit: z.string().max(20).default(""),
  what: z.string().max(200).default(""),
  function: shortId.optional().describe("The plugin function that gives the number (called with {}); its last answer is what the Kennzahl shows."),
  lambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).optional().describe("Or a lambda of the plugin (kind function) that gives it — called with `args` (one lambda may answer several Kennzahlen)."),
  args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}).describe("What a lambda is called with: { \"which\": \"owe-open\" }."),
  replaces: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).optional().describe("A port's: the built-in plugin (its id) whose Kennzahl of this name it is — the built-in's counts while it is installed; the Kennzahl keeps its name, so pages and formulas that read it go on."),
  everyMinutes: z.number().int().min(1).max(1440).default(15).describe("How old its last answer may be before it is asked again (in the background)."),
}).refine((m) => !!m.function || !!m.lambda, { message: "a metric is answered by a function or a lambda" });
const rowBadgeDecl = z.object({
  prefix: z.string().regex(/^[a-z][a-z0-9-]{0,39}:$/, 'the start of its records\' refs, with the colon: "film:"').describe("The rows its sources brought (by their record's ref) it puts badges on."),
  function: shortId.optional().describe('The plugin function that gives the badges: { "film:12": [{ "label": "2 new", "tone": "warn" }] }.'),
  lambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).optional().describe("Or one of its lambdas (kind function) that gives them — it only reads. A part may say `todo: true` (counted in the todos' own pill)."),
}).refine((b) => !!b.function || !!b.lambda, { message: "badges are given by a function or a lambda" });
const seriesDecl = z.object({
  id: shortId.describe("Its id: <plugin id>.<this> among the Correlations' series providers."),
  replaces: z.string().regex(/^[a-z][a-z0-9-]*\.[a-z0-9.-]+$/).max(80).optional().describe("A port's: the built-in provider's id it takes over (its series keep their ids); the built-in's gives nothing while the port is on."),
  lambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).describe('The lambda (kind function) that gives the series for a period, called with { from, to } (days): [{ "id", "label", "group", "kind": "number|ordinal|binary", "unit"?, "levels"?, "values": { "YYYY-MM-DD": number } }].'),
});
const tabMenuDecl = z.object({
  tab: z.string().regex(/^\/[\w/-]{0,80}$/).describe('The tab (by its address, "/my-app") whose menu it fills.'),
  function: shortId.describe("The plugin function that gives the entries: [{ href, label, hint? }]."),
});
const widgetSettingDecl = z.object({
  key: z.string().regex(/^[a-zA-Z][\w]{0,39}$/),
  label: z.string().min(1).max(60),
  kind: z.enum(["number", "select", "text", "checkbox"]).default("text"),
  default: z.union([z.string().max(200), z.number(), z.boolean()]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  options: z.array(z.object({ value: z.string().max(100), label: z.string().max(100) })).max(50).optional(),
  optionsFrom: z.enum(["series"]).optional().describe("A select's options from Zeff: \"series\" — the daily series you may see (your databases' fields first)."),
});
const widgetDecl = z.object({
  id: shortId.describe("Its id: <plugin id>.<this>."),
  label: z.string().min(1).max(60),
  icon: z.string().max(8).default("🧩"),
  description: z.string().max(200).default(""),
  size: z.enum(["third", "half", "full"]).default("half"),
  ttl: z.number().int().min(5).max(86400).default(60).describe("Seconds its data is kept."),
  replaces: z.string().regex(/^[a-z][a-z0-9-]*.[a-z0-9.-]+$/).max(80).optional().describe("A built-in widget's id this one takes over (a port): its id is that one then, so the widgets on your pages go on working; while the built-in is there, the built-in's counts."),
  settings: z.array(widgetSettingDecl).max(10).default([]),
  lambda: z.string().regex(/^[a-z][a-z0-9_-]*(.[a-z0-9_-]+)*$/).max(80).optional().describe("Or one of its lambdas (kind function), called the same way — no Notebook needed."),
  function: shortId.optional().describe('The plugin function that gives its data, called with { config }: { "kind": "list", "items": [{ id, text, detail?, meta?, href?, badge?, tone?, done?, actions? }] }, { "kind": "stats", "tiles": [{ label, value, detail?, tone?, href? }] } or { "kind": "figure", value, caption, detail?, href? }.'),
  actLambda: z.string().regex(/^[a-z][a-z0-9_-]*(.[a-z0-9_-]+)*$/).max(80).optional().describe("Or one of its lambdas for the buttons."),
  actFlow: z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/).optional().describe("Or a flow of the plugin's package a button runs, called with { action, payload, config }: the flow may write (what its package was allowed), where a lambda only reads. What it returns is shown when it is widget data, else the data is read again."),
  act: shortId.optional().describe("The plugin function a button of it runs, called with { action, payload, config }; what it gives (data as above) is shown, else the data is read again."),
});
const storeColumn = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "lower-case letters, digits and _"),
  type: z.enum(["text", "integer", "real", "json"]).default("text").describe("json: any value, kept as JSON and read back as it was."),
});
const storeDecl = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "lower-case letters, digits and _").describe("Its name (unique in the plugin): <plugin>.<name> in the store actions and a flow's permissions."),
    columns: z.array(storeColumn).min(1).max(40),
    key: z.union([z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)).min(1).max(4)]).describe("The column — or columns together — that tell its rows apart (store.put replaces the row with the same key)."),
    indexes: z.array(z.array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)).min(1).max(4)).max(8).default([]).describe("Columns looked up together often."),
    adopts: z.string().regex(/^[a-z_][a-z0-9_]{0,59}$/).optional().describe("A port's: the built-in's own table it keeps using (only one the kernel lets the built-in's port adopt — lib/ext/stores.ts ADOPTABLE)."),
  })
  .refine((s) => (Array.isArray(s.key) ? s.key : [s.key]).every((k) => s.columns.some((c) => c.name === k)), { message: "its key must be one of its columns" });
const appViewDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin)."),
  dataType: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).describe('The databases of this type get it (as their first view when Zeff makes one, and in the View menu): "mail", "message", "inbox" …'),
  label: z.string().min(1).max(40),
  icon: z.string().max(8).default("🧩"),
  template: relPath.describe("Its view template (the view language), a file in the plugin."),
});
const pageNavDecl = z.object({
  function: shortId.describe("The plugin function that gives entries under pages in the Workspace tree: [{ pageId, entries: [{ id, label, icon?, n?, group?, href? }] }]."),
});
const reviewSourceDecl = z.object({
  id: shortId.describe("Its id: <plugin id>-<this> in the review queue."),
  label: z.string().min(1).max(60),
  list: shortId.optional().describe("The plugin function that gives what waits for a word: [{ id, title, detail?, confidence?, href?, actions: [{ id, label, primary? }] }]."),
  act: shortId.optional().describe("The plugin function a button runs, called with { item, action }; what it gives (a text) is said."),
  listLambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).optional().describe("Or one of its lambdas (kind function) that gives them — it only reads."),
  actFlow: z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/).optional().describe("Or a flow of the plugin's package a button runs, called with { item, action }: the flow may write what its package was allowed. What it returns as `message` (a text) is said."),
}).refine((r) => (!!r.list || !!r.listLambda) && (!!r.act || !!r.actFlow), { message: "a review source is listed by a function or a lambda, and decided by a function or a flow" });
const toolDecl = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/, "a tool name: lower-case letters, digits and _, 3–41 characters (web_search)").describe("Its name among Zeff's tools — one Zeff or another plugin already has is left out."),
  title: z.string().max(80).default(""),
  description: z.string().min(1).max(1500).describe("What it does and when the AI should use it — the AI reads only this."),
  function: shortId.optional().describe("The plugin function that does it: called with the arguments; what it returns is the answer (text, or JSON)."),
  lambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).optional().describe("Or one of its lambdas (contributes.lambdas, kind function) — runs without the Notebook: a Node process of its own, only the domains it names."),
  input: z
    .array(z.object({ name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).max(40), type: z.enum(["text", "number", "boolean", "json", "list"]).default("text"), description: z.string().max(300).default(""), required: z.boolean().default(false) }))
    .max(20)
    .default([]),
  readOnly: z.boolean().default(false).describe("It only reads: the AI may call it without asking where its tools are limited to reading."),
});
const oauthDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin): <plugin>.<id> in the oauth actions and a flow's permissions."),
  label: z.string().min(1).max(60),
  authUrl: z.string().regex(/^https:\/\/[^\s]{4,300}$/, "an https address").describe("Where the user signs in (the provider's authorization endpoint)."),
  tokenUrl: z.string().regex(/^https:\/\/[^\s]{4,300}$/, "an https address").describe("Where the code and the refresh token are exchanged for access tokens."),
  scopes: z.array(z.string().min(1).max(200)).min(1).max(20).describe("What it asks for by default."),
  scopeSets: z.record(shortId, z.array(z.string().min(1).max(200)).min(1).max(20)).default({}).describe('More of what it can ask for, by name: connecting "with" one asks for that set instead (a narrow and a wide access).'),
  clientId: z.string().regex(/^[a-zA-Z][\w]{0,39}$/).describe("The key of its settings (kind text or secret) that holds the client id."),
  clientSecret: z.string().regex(/^[a-zA-Z][\w]{0,39}$/).describe("The key of its settings (kind secret) that holds the client secret."),
  authParams: z.record(z.string().max(60), z.string().max(200)).default({}).describe('More parameters of the sign-in address ({ "access_type": "offline" }).'),
  identity: z.enum(["none", "id_token"]).default("none").describe("id_token: the e-mail address in the id token the provider sends (to show who is connected)."),
});
/** A kernel action a view may do (<data do>, <button do>) — by its name: jira.connection, workspace.agents-board … (lib/setup/steps.ts runs it). */
const viewActionName = z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/, "a kernel action's name: jira.connection").max(80);
const actionInput = z.record(z.string().max(60), z.union([z.string().max(500), z.number(), z.boolean()])).default({});
/** Where in an action's answer something holds: dotted paths, joined by && or ||, each may start with ! (os: holds()). */
const answerPath = z
  .string()
  .regex(/^!?[A-Za-z_]\w*(\.\w+)*(\s*(&&|\|\|)\s*!?[A-Za-z_]\w*(\.\w+)*)*$/, 'a dotted path in its answer ("connected", "board.id"), several joined by && or || (&& binds closer) — each may start with ! (not)')
  .max(200);
const checkDecl = z.object({
  do: viewActionName.describe("A kernel action a view may do by itself (it only reads — <data do=…> names the same)."),
  with: actionInput.describe("What it is asked with."),
  is: answerPath.describe("Where in its answer it holds: true, a text, a number other than 0, a list with something in it."),
});
const settingDecl = z.object({
  key: z.string().regex(/^[a-zA-Z][\w]{0,39}$/),
  label: z.string().min(1).max(60),
  kind: z.enum(["text", "secret", "number", "checkbox", "select"]).default("text").describe("secret: kept encrypted, never shown again once saved (an API key)."),
  help: z.string().max(300).default(""),
  required: z.boolean().default(false),
  default: z.union([z.string().max(500), z.number(), z.boolean()]).optional(),
  options: z.array(z.string().max(100)).max(50).optional(),
  try: z
    .object({
      label: z.string().min(1).max(60).describe("The button's words: “Try TMDB”."),
      do: viewActionName.describe("An action a click may do (<button do=…> names the same) — a search with the key, a connection test."),
      with: actionInput.describe("What it is asked with."),
      is: answerPath.optional().describe("Where in its answer it worked (none: an answer at all)."),
      ok: z.string().max(300).default("").describe("What it says when it worked — {{ … }} reads the answer: “It works: {{ hits | pluck('title') | take(3) | join(' · ') }}”."),
      no: z.string().max(300).default("").describe("What it says when it answered but `is` doesn't hold."),
    })
    .optional()
    .describe("A button beside the setting, once it is set: the action done on a click (as yours: os/rights.ts) and what came of it said — an error says itself."),
});
const promptDecl = z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]*$/, "lower-case words with dashes: questions-plan").max(60).describe("What its code reads it by (the read prompts.fill: key) — one Zeff's own prompts don't have."),
  group: z.enum(PROMPT_GROUPS).describe("The folder of System → Prompts it is in."),
  title: z.string().min(1).max(80),
  uses: z.string().max(200).default("").describe("What uses it, in a few words."),
  file: relPath.describe("Its text as it comes (Markdown) — a file of the plugin: the page starts with it, and goes back to it on reset."),
  vars: z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/).max(40)).max(20).default([]).describe("The placeholders its text may hold ({{name}}), filled in by its code."),
});
const blockName = z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/, "a block's name: team-setup.jira-boards").max(80);
const setupStepDecl = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).describe('How a setup template names it in its guide ("jira-connect").'),
  label: z.string().min(1).max(40).describe("Its name in the setup's list of steps and above it."),
  intro: z.string().max(300).default("").describe("What it is for, in a line under its name."),
  block: blockName.describe("The block of its packages that is the step — drawn on the setup page as on a page (its buttons do kernel actions as you)."),
  done: checkDecl.optional().describe("When it is done (✓ in the list of steps)."),
  start: z.object({ do: viewActionName, with: actionInput }).optional().describe("What it sets up at once when a template that names it is taken (before anyone sees the step): a kernel action a view's button may do."),
  next: z
    .object({
      label: z.string().min(1).max(60),
      href: z.string().regex(/^\/(?!\/)[^\s]{0,300}$/).optional().describe("Where it leads (inside Zeff)."),
      from: checkDecl.optional().describe("Or the address in a kernel action's answer: `is` names where it is (board.href)."),
    })
    .refine((n) => !n.href !== !n.from, { message: "next leads to an href or to the address in an answer (from) — one of them" })
    .optional()
    .describe("Where the setup's last step leads on, once this step is done."),
});
/**
 * A probe: a check a plugin keeps on what it set up, asked by the clock (src/rsi/probes.ts). It doesn't hold: a problem of the plugin's
 * (kind probe), for the assistant to repair or for you to set right; it holds again: the problem is over.
 */
const probeDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin)."),
  label: z.string().min(1).max(80).describe('What it keeps an eye on, said as what holds ("Jira is connected").'),
  check: checkDecl.describe("What is asked (a kernel action a view may do by itself), and where in its answer it holds."),
  every: z.number().int().min(5).max(1440).default(60).describe("How often it is asked, in minutes (5–1440)."),
  fix: z.string().max(300).default("").describe("What sets it right when it doesn't hold, in words (the setup step to open, what to sign in to) — kept with the problem, read by the assistant."),
  href: z.string().regex(/^\/(?!\/)[^\s]{0,300}$/).optional().describe("Where in Zeff it is set right."),
});
const todayCardDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin)."),
  block: blockName.describe("The block of its packages that is the card — drawn in Today's side column."),
  show: checkDecl.optional().describe("While it holds the card is there (none: always) — a card someone dismissed answers no."),
});
const ticketPanelDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin)."),
  block: blockName.describe("The block of its packages drawn in a ticket's detail view — given the ticket as its params ticket (its key) and row (its row's id)."),
});
const headerItemDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin)."),
  icon: z.string().trim().min(1).max(8).describe("An emoji — the button in the header."),
  label: z.string().min(1).max(60).describe("What it is (the button's name and tooltip; translated by its locales)."),
  block: blockName.describe("The block of its packages that opens under the button (a popover)."),
  show: checkDecl.optional().describe("While it holds the button is there (none: always)."),
  alert: checkDecl.optional().describe("While it holds a red dot is on the button (something there needs you)."),
  status: z
    .object({ flow: z.string().max(80).optional(), do: z.string().max(80).optional() })
    .refine((s) => !!s.flow !== !!s.do, "status: a flow or a view action (do), one of them")
    .optional()
    .describe("How the button is now: a flow of its package or a view action, asked with { path } (the page you are at) when the page changes and every two minutes — its answer { icon, dot, tip } gives the button another emoji, a dot, a tooltip."),
});
/** A strip under the header on every page (os/bars.ts): a block of its packages, drawn with the page you are at (param `path`). */
const barDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin)."),
  block: blockName.describe("The block of its packages drawn in the strip — with the param path (the address you are at), drawn again when you go elsewhere."),
  show: checkDecl.optional().describe("While it holds the strip is there (none: always)."),
});
/**
 * An offer: something the plugin does for you on one click — in the header's 🔔 while its check holds, until it is taken or you say
 * "Not now" (then it stays away, for this account). src/rsi/offers.ts.
 */
const offerDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin) — what \"Not now\" keeps."),
  icon: z.string().trim().min(1).max(8).default("💡").describe("An emoji before it in the 🔔."),
  title: z.string().min(1).max(100).describe("What it offers, in a line (translated by its locales)."),
  body: z.string().max(400).default("").describe("Why, and what the click does (translated by its locales)."),
  label: z.string().min(1).max(40).describe("The button's words (translated by its locales)."),
  do: viewActionName.describe("What the click does: an action a view's button may do (<button do=…> names the same), done as you (os/rights.ts) — its answer's `what` is said after it."),
  with: actionInput.describe("What it is asked with."),
  show: checkDecl.describe("While it holds the offer is in the 🔔 — once it is done it should not hold any more (the action read by itself)."),
  href: z.string().regex(/^\/(?!\/)[^\s]{0,300}$/).optional().describe("Where in Zeff it is set up by hand (a View link beside the button)."),
});
const rowActionDecl = z.object({
  id: shortId.describe("Its id (unique in the plugin)."),
  icon: z.string().trim().min(1).max(8).optional().describe("An emoji before its label."),
  label: z.string().min(1).max(60).describe("The button's words (translated by its locales)."),
  tip: z.string().max(200).optional().describe("Its tooltip (translated by its locales)."),
  block: blockName.describe("The block of its packages that opens in a dialog — given the ticked rows (its parameter `rows`: their ids, \"12,13\") and the database (`db`: its id)."),
  source: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/).optional().describe("Only on the databases a source keeps (jira: Jira's boards, keep: Google Keep …); none: on every database."),
  min: z.number().int().min(1).max(500).default(1).describe("At least this many rows ticked."),
  max: z.number().int().min(1).max(500).optional().describe("At most this many."),
});
const reviewLinkDecl = z.object({
  id: shortId,
  label: z.string().min(1).max(60),
  href: z.string().regex(/^\/(?!\/)[^\s]{0,300}$/).describe("Where the things waiting are (inside Zeff)."),
  count: shortId.describe("The plugin function that gives how many wait (a number)."),
});

const contributes = z.object({
  workerRules: z
    .union([relPath, z.array(relPath).max(10)])
    .transform((v) => (Array.isArray(v) ? v : [v]))
    .default([])
    .describe("Text files whose content is added to the rules of every Code worker. Needs the prompt permission."),
  workCommands: z.array(command).max(50).default([]).describe('Entries of the Code message box\'s "/" menu.'),
  workerMcpServers: z.record(shortId, z.union([mcpStdio, mcpHttp])).default({}).describe("MCP servers every Code worker gets (stdio: needs exec; http: needs network)."),
  workPanels: z.array(panel).max(20).default([]).describe("Views in Code, shown in a sandboxed frame."),
  apps: z.array(app).max(10).default([]).describe("Entries in Zeff's menu (Apps) that open one of its panels as a page of its own — you can put them in the header (Menu → Customize)."),
  hooks: z.record(eventId, hook).default({}).describe("Programs Zeff runs when something happens. Needs the exec permission."),
  flowActions: z.array(flowActionDecl).max(50).default([]).describe("Actions for flows (the Studio's and the AI's catalog): each is done by one of the plugin's functions. A flow that uses one needs the permission to call that function."),
  fieldTypes: z.array(fieldTypeDecl).max(20).default([]).describe("Field types for the Workspace's databases: an entry is checked (a pattern, a number range or a list of choices) and drawn as text, stars, a bar, a badge or a link. No code needed."),
  schedules: z.array(scheduleDecl).max(10).default([]).describe("Functions run on their own, every so often, for every account the plugin is on in (upkeep, reminders, syncs). They do only what the user granted them."),
  chats: z.array(chatDecl).max(10).default([]).describe("Kinds of live chat with an agent in Zeff: its own rules, tools and a conversation kept in a database (a teacher, a coach, a reviewer)."),
  lookups: z.array(lookupDecl).max(20).default([]).describe("Lookups for views (<lookup>: a film, a book …): a search and a details function of the plugin."),
  sources: z.array(sourceDecl).max(20).default([]).describe("Data sources for the pipelines: a database can follow one; a function of the plugin reads its records."),
  functions: z.array(fnDecl).max(50).default([]).describe("Server functions of its own: code (Python or Node.js) that runs in the Notebook's sessions and is called over HTTP (POST /api/ext/fn/<plugin>/<name>), from Notebook cells (zeff.call) and by other functions."),
  formulaFunctions: z.array(formulaFnDecl).max(30).default([]).describe("Functions for formulas (views, formula fields, tables): each a formula of its own, called by its name like Zeff's own (a name Zeff or another plugin has already is left out)."),
  aiTasks: z.array(aiTaskDecl).max(20).default([]).describe("AI tasks it has Zeff run: each a row in Settings → AI (its own backend and model), asked for as the id `<plugin id>.<id>` (flow action ai.json, task=…)."),
  docGenerators: z.array(docGeneratorDecl).max(10).default([]).describe("Documents this plugin can provide to a todo's plan (its guided steps): the newest it synced into the documents — the AI offers them where a task needs them."),
  knowledgeDocs: z.array(knowledgeDocsDecl).max(10).default([]).describe("Pages this plugin gives the knowledge server (its Zeff export): a lambda returns them; the last answer is kept and asked for again after everyMinutes."),
  personFormulas: z.array(personFormulaDecl).max(10).default([]).describe("Formulas of a contact or a circle — Schulden(@Chris), SUMME(Schulden(@Freunde)): a contact gives one number, a circle one per contact who has any, no argument the total; read from a snapshot the lambda keeps and asks again after everyMinutes."),
  metrics: z.array(metricDecl).max(20).default([]).describe("Kennzahlen: numbers a plugin function gives, kept and asked again when they are older than everyMinutes."),
  stores: z.array(storeDecl).max(10).default([]).describe("Data of its own, beyond Workspace databases (many rows, looked up by key): tables the kernel keeps for it — read and written through the store actions, by its flows with the permission, read by its lambdas."),
  appViews: z.array(appViewDecl).max(10).default([]).describe("App views for the databases of a type (a mail client for mails): a template of the view language each, made the database's view."),
  seriesProviders: z.array(seriesDecl).max(10).default([]).describe("Daily series for the Correlations, given by a lambda for a period."),
  rowBadges: z.array(rowBadgeDecl).max(10).default([]).describe("Badges on the rows its sources brought (by their refs), given by a plugin function."),
  tabMenus: z.array(tabMenuDecl).max(10).default([]).describe("The menu of a tab (its address): entries a plugin function gives."),
  widgets: z.array(widgetDecl).max(20).default([]).describe("Widgets for pages and the dashboard (New block → widget): a list, figures or one figure, given by a plugin function, with buttons that run another."),
  pageNav: z.array(pageNavDecl).max(5).default([]).describe("Entries under its pages in the Workspace tree, given by a plugin function."),
  reviewSources: z.array(reviewSourceDecl).max(10).default([]).describe("Things that wait for your word in the review queue, listed and decided by plugin functions."),
  services: z
    .array(z.object({ name: z.enum(Object.keys(KERNEL_SERVICES) as [KernelService, ...KernelService[]]).describe("A service of the kernel (lib/kernel/contract.ts KERNEL_SERVICES)."), lambda: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(80).describe("Its lambda (kind function) that answers in the service's shape.") }))
    .max(10)
    .default([])
    .describe("Places of the kernel it fills (web.search …): what Zeff calls stays the same, this plugin answers."),
  compute: relPath.optional().describe("A script of pure functions its views run in the browser (<data compute=\"<plugin>.<fn>\">): it defines ZeffCompute = { fn(input) }; input is the view's rows, fields, state, extras and with=. It runs in a sandboxed frame of its own — no network, nothing of Zeff."),
  lambdas: relPath.optional().describe("A folder of lambdas (<name>/lambda.json and its code, _lib.mjs shared): lookups and functions that run without the Notebook, each in a Node process of its own with only the domains and Zeff calls it names. Their secrets are the plugin's settings they name."),
  tools: z.array(toolDecl).max(30).default([]).describe("Tools for the AI (Zeff's MCP, the Workspace chat, agents), each done by a plugin function — beside Zeff's own."),
  settings: z.array(settingDecl).max(30).default([]).describe("What the user sets for it (Plugins → its Settings): texts, numbers, choices and secrets (kept encrypted). Its functions get them as `inputs.zeffSettings`."),
  oauth: z.array(oauthDecl).max(5).default([]).describe("Signing in to a service with an OAuth client of the user's own (authorization code with PKCE): the kernel serves the way there and back (/api/ext/oauth/<plugin>/<id>/connect and /callback), keeps the tokens encrypted and refreshes them. Its lambdas ask for a fresh access token (the read action oauth.token); its flows call the service as the user (oauth.fetch, oauth.upload, oauth.download). The client id and secret are its settings."),
  reviewLinks: z.array(reviewLinkDecl).max(10).default([]).describe("Things waiting on a page of their own: the review queue shows how many and links there."),
  setupSteps: z.array(setupStepDecl).max(10).default([]).describe("Steps of the setup assistant, for what only this plugin knows how to set up (a sign-in, what to follow): each a block of its packages. A setup template names the ones it wants in its guide."),
  todayCards: z.array(todayCardDecl).max(5).default([]).describe("Cards in Today's side column (a way in for someone new): each a block of its packages, shown while its check holds. The same as slotItems for the slot today.cards — use those (they arrange themselves)."),
  ticketPanels: z.array(ticketPanelDecl).max(3).default([]).describe("Panels in a ticket's detail view (its workbench and its focus view), under its next step: each a block of its packages, given the ticket (params ticket and row) — it shows what it has about the ticket, nothing when it has none. The same as slotItems for the slot ticket.panels — use those (they arrange themselves)."),
  slotItems: z
    .array(
      z.object({
        slot: z.string().min(1).max(80).describe("The adaptive slot it is for: Zeff's own — today.cards (Today's side column), ticket.panels (a ticket's detail view, given ticket and row) — or any page's <adaptive name=…>"),
        id: z.string().min(1).max(60).regex(/^[\w.:-]+$/),
        block: blockName.describe("The block of its packages it shows, by name"),
        show: checkDecl.optional().describe("While it holds it is a candidate (none: always) — a kernel action a view may do by itself, asked on the server: what Zeff's own slots use"),
        when: z.string().max(300).optional().describe("In a page's <adaptive>: when it is relevant — an expression of the view language over the page's data (data.mr.open, rows | count > 0)"),
        weight: z.number().min(0).max(10).optional(),
        why: z.string().max(200).optional().describe("Why it is there, in words (ⓘ Why here?)"),
        about: z.string().max(30).optional().describe("The context it is for (ticket, person, mr, page) — shown only where the slot's for= is that"),
        at: z.string().max(20).optional().describe("Hours it belongs to: 08:30-10:00"),
        days: z.string().max(40).optional().describe("Days it belongs to: mon-fri, sat,sun"),
      }),
    )
    .max(30)
    .default([])
    .describe("Candidates for adaptive slots (docs/adaptive-slots.md): blocks that offer themselves to a named place on a page — the slot shows what is relevant now and learns its order from use."),
  rules: z
    .array(z.string().max(300))
    .max(30)
    .default([])
    .describe("Its rules for self-improvement, in the RSI language (docs/rsi.md), one a line: “when flow:my-plugin* fails 2 times => repair”, “when routine 4 times => automate”, “goal tool:my-plugin/* fails < 10%”. They come after yours and before Zeff's own; a line that doesn't compile is left out (rsi.rules says which)."),
  prompts: z.array(promptDecl).max(20).default([]).describe("Its AI prompts as pages of System → Prompts, where you change them: its lambdas and flows read one with prompts.fill (the key, their own text as the template) — your page's text when there is one."),
  rowActions: z.array(rowActionDecl).max(5).default([]).describe("Buttons in the bar over a database's ticked rows: each opens a block of its packages in a dialog, given the rows (and the database) — what is done with them is the block's (its buttons, its flows)."),
  bars: z.array(barDecl).max(2).default([]).describe("A thin strip under the header on every page: a block of its packages, drawn with the address you are at (param path) — quick buttons for what you are likely to do next, say. Shown while its check holds; closed for a day by the person."),
  headerItems: z.array(headerItemDecl).max(3).default([]).describe("Buttons at the header's right end (before the communications circle): each an emoji that opens a block of its packages under it, shown while its check holds, with a red dot while its alert holds."),
  offers: z.array(offerDecl).max(5).default([]).describe("Offers in the header's 🔔: something it does for you on one click (switch to a better way, finish a setup), shown while its check holds — taken with its button, or put away with \"Not now\" (src/rsi/offers.ts)."),
  probes: z.array(probeDecl).max(20).default([]).describe("Checks the clock keeps on what the plugin set up (a sign-in, a board, a folder): one that stops holding is a problem of the plugin's, over when it holds again (src/rsi/probes.ts)."),
  workspacePackages: z.array(relPath).max(20).default([]).describe("Workspace apps it brings: package files (JSON — a page exported with its databases, widgets, flows), offered under New → templates and made with one click."),
  locales: z
    .record(z.string().regex(/^[a-z]{2}$/, "a language code: de, es …"), relPath)
    .default({})
    .describe('Its texts in other languages: per language code a JSON file { "English text": "translation" } — for its views, blocks, pages and messages (English is the text itself). Zeff\'s own texts win where both have one.'),
  language: z
    .object({
      code: z.string().regex(/^[a-z]{2}$/),
      name: z.string().min(1).max(40).describe("Its name in English (German)."),
      native: z.string().min(1).max(40).describe("Its name in itself (Deutsch)."),
      locale: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/).describe("Dates and numbers: de-DE."),
    })
    .optional()
    .describe("A language pack: the language its locales file for this code makes Zeff speak (Settings → Language offers it while the plugin is installed)."),
});

export const manifestSchema = z
  .object({
    $schema: z.string().optional(),
    id: slug.describe("Also the plugin folder's name."),
    name: z.string().min(1).max(60),
    version: z.string().max(30).default("0.0.0"),
    description: z.string().max(600).default("").describe("One to three sentences (up to 600 characters)."),
    author: z.string().max(100).optional(),
    homepage: z.url().optional(),
    // What the marketplace (Plugins → Browse, the repository's catalog.json) shows and searches — informational, nothing runs from it.
    keywords: z.array(z.string().trim().min(1).max(40)).max(20).default([]).describe("Words the marketplace's search finds it by (up to 20)."),
    category: z.enum(PLUGIN_CATEGORIES).optional().describe("Where the marketplace files it: app, connector, communication, ai, time, finance, knowledge, language, developer or system."),
    icon: z.string().trim().min(1).max(200).optional().describe("An emoji, or the path of a small image in the folder (png, svg, jpg, webp; up to 32 kB) — the marketplace's card."),
    screenshots: z.array(relPath).max(8).default([]).describe("Images in the folder shown in the marketplace's details (up to 8)."),
    exports: z
      .object({
        lambdas: z.array(z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/)).max(100).default([]).describe("Its lambdas other plugins may use (by name: a flow's lambda.invoke, a view's <data lambda=…>, another lambda's zeff.call)."),
        flows: z.array(z.string().min(1).max(80)).max(100).default([]).describe("Its flows other plugins may call (a flow's call node)."),
        blocks: z.array(blockName).max(100).default([]).describe("Its blocks other plugins may draw (<block name=…>)."),
      })
      .optional()
      .describe("The building blocks it offers to other plugins (docs/rsi.md, \"The building-block layer\"): what is listed here is its contract — a change that breaks one is a new major version."),
    uses: z
      .record(z.string().regex(/^[a-z][a-z0-9-]{1,39}$/), z.string().max(40))
      .default({})
      .describe('The building-block plugins it is built on, each with the versions it works with: { "kit-core": "^1.0.0" }. Not installed, or none that fits: it is not installed; an update of one that it doesn\'t fit waits until it is adapted.'),
    tests: relPath.optional().describe("A JSON file of its tests: [{ name, part: { kind: \"lambda\"|\"flow\", name }, event | input, tape?, expect }] — run on install and on every change of what it uses (src/rsi/tests.ts)."),
    requires: z
      .object({ plugins: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,39}$/)).max(20).default([]).describe("The ids of other plugins it needs (the marketplace says so).") })
      .optional()
      .describe("What it needs besides this Zeff's extension API (apiVersion)."),
    repository: z
      .object({
        url: z.string().regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/, "a GitHub repository: https://github.com/owner/repo"),
        path: z.string().max(200).regex(/^[\w./-]*$/).optional().describe("The plugin's folder in the repository (empty: its top)."),
        branch: z.string().max(100).regex(/^[\w./-]+$/).optional(),
      })
      .optional()
      .describe("Where newer versions of it are: a GitHub repository (one repository may hold many plugins, each in a folder with its own zeff-plugin.json and version). Plugins → Sources checks it and updates on a click."),
    apiVersion: z.number().int().min(1).max(API_VERSION).describe(`The extension API version it was written for (this Zeff speaks up to ${API_VERSION}).`),
    permissions: z.array(permissionId).max(30).default([]).describe("What it may do (granted by you): exec, network, prompt, and the permissions plugins bring (work.read, todos.write, workspace.write …)."),
    contributes: contributes.default({ workerRules: [], workCommands: [], workerMcpServers: {}, workPanels: [], apps: [], hooks: {}, workspacePackages: [], functions: [], flowActions: [], lookups: [], sources: [], fieldTypes: [], chats: [], schedules: [], locales: {}, formulaFunctions: [], metrics: [], personFormulas: [], docGenerators: [], knowledgeDocs: [], aiTasks: [], stores: [], appViews: [], rowBadges: [], seriesProviders: [], tabMenus: [], widgets: [], pageNav: [], reviewSources: [], reviewLinks: [], setupSteps: [], todayCards: [], ticketPanels: [], headerItems: [], bars: [], rowActions: [], offers: [], probes: [], tools: [], settings: [], services: [], oauth: [], prompts: [], rules: [], slotItems: [] }),
  })
  .superRefine((m, ctx) => {
    if (Object.hasOwn(m.uses, m.id)) ctx.addIssue({ code: "custom", path: ["uses", m.id], message: "a plugin can't be built on itself" });
    const has = (p: Permission) => m.permissions.includes(p);
    const need = (p: Permission, path: (string | number)[], what: string) => {
      if (!has(p)) ctx.addIssue({ code: "custom", path, message: `${what} needs the "${p}" permission` });
    };
    if (m.contributes.workerRules.length) need("prompt", ["contributes", "workerRules"], "workerRules");
    if (Object.keys(m.contributes.hooks).length) need("exec", ["contributes", "hooks"], "hooks");
    for (const [name, s] of Object.entries(m.contributes.workerMcpServers)) {
      if ("command" in s) need("exec", ["contributes", "workerMcpServers", name], `The stdio MCP server "${name}"`);
      else need("network", ["contributes", "workerMcpServers", name], `The http MCP server "${name}"`);
    }
    const dup = (list: { id: string }[], key: string) => {
      const seen = new Set<string>();
      list.forEach((x, i) => {
        if (seen.has(x.id)) ctx.addIssue({ code: "custom", path: ["contributes", key, i, "id"], message: `"${x.id}" is used twice` });
        seen.add(x.id);
      });
    };
    dup(m.contributes.workCommands, "workCommands");
    dup(m.contributes.workPanels, "workPanels");
    m.contributes.functions.forEach((f, i) => {
      if (f.volume && !f.image) ctx.addIssue({ code: "custom", path: ["contributes", "functions", i, "volume"], message: "a volume needs an image of the function's own (image)" });
    });
    m.contributes.flowActions.forEach((a, i) => {
      if (!m.contributes.functions.some((f) => f.name === a.function)) ctx.addIssue({ code: "custom", path: ["contributes", "flowActions", i, "function"], message: `no function "${a.function}" in contributes.functions` });
      if (a.view === "auto" && a.writes) ctx.addIssue({ code: "custom", path: ["contributes", "flowActions", i, "view"], message: 'an action that writes takes a click (view: "click")' });
    });
    const hasFn = (n: string) => m.contributes.functions.some((f) => f.name === n);
    m.contributes.lookups.forEach((l, i) => {
      for (const k of ["search", "details"] as const) if (!hasFn(l[k])) ctx.addIssue({ code: "custom", path: ["contributes", "lookups", i, k], message: `no function "${l[k]}" in contributes.functions` });
    });
    m.contributes.widgets.forEach((w, i) => {
      if (!w.function === !w.lambda) ctx.addIssue({ code: "custom", path: ["contributes", "widgets", i], message: "a widget names a function or a lambda (one of them)" });
      else if (w.lambda && !m.contributes.lambdas) ctx.addIssue({ code: "custom", path: ["contributes", "widgets", i, "lambda"], message: "a widget's lambda needs contributes.lambdas" });
    });
    m.contributes.tools.forEach((x, i) => {
      if (!x.function === !x.lambda) ctx.addIssue({ code: "custom", path: ["contributes", "tools", i], message: "a tool names a function or a lambda (one of them)" });
      else if (x.function && !hasFn(x.function)) ctx.addIssue({ code: "custom", path: ["contributes", "tools", i, "function"], message: `no function "${x.function}" in contributes.functions` });
      else if (x.lambda && !m.contributes.lambdas) ctx.addIssue({ code: "custom", path: ["contributes", "tools", i, "lambda"], message: "a tool's lambda needs contributes.lambdas (the folder of its lambdas)" });
    });
    m.contributes.sources.forEach((s, i) => {
      if (s.read && !hasFn(s.read)) ctx.addIssue({ code: "custom", path: ["contributes", "sources", i, "read"], message: `no function "${s.read}" in contributes.functions` });
    });
    m.contributes.fieldTypes.forEach((f, i) => {
      if (f.pattern) {
        try {
          new RegExp(f.pattern);
        } catch {
          ctx.addIssue({ code: "custom", path: ["contributes", "fieldTypes", i, "pattern"], message: "not a valid regular expression" });
        }
      }
      if (f.kind === "choice" && !f.options.length) ctx.addIssue({ code: "custom", path: ["contributes", "fieldTypes", i, "options"], message: "a choice needs options" });
    });
    m.contributes.chats.forEach((c, i) => {
      if (c.context && !hasFn(c.context)) ctx.addIssue({ code: "custom", path: ["contributes", "chats", i, "context"], message: `no function "${c.context}" in contributes.functions` });
      if (c.autopilot?.function && !hasFn(c.autopilot.function)) ctx.addIssue({ code: "custom", path: ["contributes", "chats", i, "autopilot", "function"], message: `no function "${c.autopilot.function}" in contributes.functions` });
      (c.conversation?.watch ?? []).forEach((w, j) => {
        if (!hasFn(w.function)) ctx.addIssue({ code: "custom", path: ["contributes", "chats", i, "conversation", "watch", j, "function"], message: `no function "${w.function}" in contributes.functions` });
      });
    });
    m.contributes.schedules.forEach((s, i) => {
      if (!hasFn(s.function)) ctx.addIssue({ code: "custom", path: ["contributes", "schedules", i, "function"], message: `no function "${s.function}" in contributes.functions` });
    });
    dup(m.contributes.schedules, "schedules");
    dup(m.contributes.chats, "chats");
    dup(m.contributes.fieldTypes, "fieldTypes");
    dup(m.contributes.lookups, "lookups");
    dup(m.contributes.sources, "sources");
    {
      const seenFn = new Set<string>();
      m.contributes.functions.forEach((f, i) => {
        if (seenFn.has(f.name)) ctx.addIssue({ code: "custom", path: ["contributes", "functions", i, "name"], message: `"${f.name}" is used twice` });
        seenFn.add(f.name);
      });
    }
    dup(m.contributes.setupSteps, "setupSteps");
    dup(m.contributes.todayCards, "todayCards");
    dup(m.contributes.ticketPanels, "ticketPanels");
    dup(m.contributes.headerItems, "headerItems");
    dup(m.contributes.bars, "bars");
    dup(m.contributes.rowActions, "rowActions");
    dup(m.contributes.probes, "probes");
    dup(m.contributes.offers, "offers");
    dup(m.contributes.slotItems, "slotItems");
    for (const key of ["setupSteps", "todayCards", "ticketPanels", "headerItems", "rowActions", "slotItems"] as const)
      if (m.contributes[key].length && !m.contributes.workspacePackages.length) ctx.addIssue({ code: "custom", path: ["contributes", key], message: `${key} are blocks of its packages, but it has no workspacePackages` });
    m.contributes.apps.forEach((a, i) => {
      if (!a.panel === !a.page) ctx.addIssue({ code: "custom", path: ["contributes", "apps", i], message: "an app opens a panel or a page — one of the two" });
      else if (a.panel && !m.contributes.workPanels.some((p) => p.id === a.panel)) ctx.addIssue({ code: "custom", path: ["contributes", "apps", i, "panel"], message: `no panel "${a.panel}" in workPanels` });
      else if (a.page && !m.contributes.workspacePackages.length) ctx.addIssue({ code: "custom", path: ["contributes", "apps", i, "page"], message: "a page of its packages, but it has no workspacePackages" });
    });
  });

export type Manifest = z.output<typeof manifestSchema>;
export type McpServerDecl = Manifest["contributes"]["workerMcpServers"][string];

/** A manifest as text (JSON) → the manifest, or what's wrong with it, in plain sentences. */
export function parseManifest(text: string): { ok: true; manifest: Manifest } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return { ok: false, error: `zeff-plugin.json isn't valid JSON: ${(e as Error).message}` };
  }
  const r = manifestSchema.safeParse(raw);
  if (r.success) return { ok: true, manifest: r.data };
  return {
    ok: false,
    error: r.error.issues
      .slice(0, 6)
      .map((i) => `${i.path.length ? i.path.join(".") : "(manifest)"}: ${i.message}`)
      .join("; "),
  };
}
