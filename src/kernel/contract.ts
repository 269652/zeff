import { API_VERSION } from "@/lib/ext/manifest";

/**
 * The kernel contract (docs/kernel-contract.md, plan: docs/zeff-kernel.md): what Zeff's kernel promises to everything built on it —
 * plugins, packages, views, flows, widgets, functions. A part that uses only what is listed here keeps working across kernel
 * updates of the same contract version.
 *
 * The lists are a snapshot of what the code offers. tests/kernel-contract.test.ts compares them with the code, so a change to the
 * contract is never an accident:
 * - something new in the code → add it here (the contract grows; same version);
 * - something gone or changed in meaning → a deprecation first, then API_VERSION + 1 (lib/ext/manifest.ts) and this list.
 *
 * The version is the extension API version external plugins already declare (`apiVersion` in zeff-plugin.json): one number for the
 * one contract. Data only.
 */
export const CONTRACT_VERSION = API_VERSION;
/**
 * Services: places in the kernel that one plugin fills (`contributes.services`), each with a fixed shape — what the rest of Zeff calls
 * stays the same whichever plugin answers (a built-in, or a port of it). Its answer is checked against the shape.
 */
export const KERNEL_SERVICES = {
  "web.search": { input: "{ query: text, count?: 1–10, site?: domain, language?: de|en|… }", output: "{ hits: [{ title, url, snippet }] }" },
  "bank.statement": { input: "{ csv: text, name?: the file's name }", output: "{ account, bookings: [{ date: YYYY-MM-DD, amount (out < 0), currency?, text, counterparty?, iban?, reference? }] } — throws when it is no statement" },
} as const;
export type KernelService = keyof typeof KERNEL_SERVICES;

/** The oldest contract version this kernel still speaks: a package or plugin made for an older one is refused (none yet: 1). */
export const OLDEST_CONTRACT = 1;

export const KERNEL_CONTRACT = {
  /**
   * Extension points (lib/plugin-kit/extension-point.ts) — where a plugin plugs in — and how an external plugin reaches each:
   * - `stored`: from its manifest (the key `manifest`), no TypeScript;
   * - `kernel`: stays TypeScript on purpose — it is the kernel's (a sandbox, the API itself); `via` says what a plugin uses instead;
   * - `owner`: a point of one built-in plugin's own domain — it gets its stored form when that plugin is rebuilt as a package;
   * - `covered`: what a plugin needs from it, it already gets another way (`by`: a manifest key, or `view:<element>`) — the point
   *   is how built-in TypeScript does the same;
   * - `todo`: still TypeScript only — the next stored forms to build.
   */
  extensionPoints: {
    "api.methods": { form: "kernel", via: "functions" },
    // The daily series are the kernel's (lib/series): built-ins add theirs here; a plugin reads them (series.read) from its lambdas.
    // The launcher's desktop notifications are the kernel's own surface (what the built-ins bring); a plugin reaches you
    // proactively through its hooks (and its clock work through schedules).
    "core.notificationItems": { form: "kernel", via: "hooks" },
    // The built-ins' per-account clock work (a backup due, automations due); a plugin's is its manifest's schedules.
    "core.scheduledTasks": { form: "covered", by: "schedules" },
    // The built-ins' periodic syncs (each plugin's sync-job.ts); a plugin's sync is its package's flow marked as one — a step of the Sync
    // menu, its schedule its interval.
    "core.syncJobs": { form: "covered", by: "workspacePackages" },
    // How a CMS's sign-in form is filled (TYPO3's today): the CMS plugin's own domain — a stored form when it is rebuilt as a package.
    "core.signInForms": { form: "owner", owner: "typo3" },
    "correlations.series": { form: "kernel", via: "lambdas" },
    "documents.texts": { form: "owner", owner: "documents" },
    // Documents a plugin provides to a todo's plan (the newest its sync stored: the payslips, say).
    "documents.generators": { form: "stored", manifest: "docGenerators" },
    // Readers of new documents (Finances' claim check): each makes todos of what a letter asks for — the Documents plugin's own round.
    "documents.reviewers": { form: "owner", owner: "documents" },
    // A plugin's lists are its package's databases — every Workspace database is a collection already.
    "items.collections": { form: "covered", by: "workspacePackages" },
    "notebook.kernelLanguages": { form: "kernel", via: "functions" },
    // A plugin asks for your word through the review queue (reviewSources); proposals are how built-ins fill it.
    "proposals.sources": { form: "covered", by: "reviewSources" },
    "questions.views": { form: "owner", owner: "questions" },
    // The places of the time report other plugins fill (cards, marks, approvals, a jobs column, closing steps) — as data: plugins/zeiterfassung/time-slots.ts.
    "zeiterfassung.slots": { form: "owner", owner: "zeiterfassung" },
    // The buttons other plugins put beside the Todos screen's tabs (an integration's exports): read by todos.actions, drawn by the Todos plugin.
    "todos.actions": { form: "owner", owner: "todos" },
    // A reference's hover card by its kind (<ref kind id>, refs.card): the kernel's reads of what Zeff keeps (tickets, people, todos, pages, MRs); a plugin draws its own with <hover><hovercard>.
    "refs.cards": { form: "covered", by: "view:hover" },
    "review.links": { form: "stored", manifest: "reviewLinks" },
    "review.sources": { form: "stored", manifest: "reviewSources" },
    "shell.tabMenus": { form: "stored", manifest: "tabMenus" },
    // An app view's sidebar: the view's own <nav> (the fallback when no TypeScript provider is there).
    "workspace.appNav": { form: "covered", by: "view:nav" },
    // A switch or a small form another built-in puts into a database's view bar ("In Meine Lage" on a Jira board): a plugin's own view
    // carries its switches and dialogs itself.
    "workspace.dbToggles": { form: "covered", by: "view:toggle" },
    "workspace.dbForms": { form: "covered", by: "view:dialog" },
    "workspace.fieldTypes": { form: "stored", manifest: "fieldTypes" },
    "workspace.flowActions": { form: "stored", manifest: "flowActions" },
    "workspace.formulaFunctions": { form: "stored", manifest: "formulaFunctions" },
    "workspace.lambdas": { form: "stored", manifest: "lambdas" },
    "workspace.lookups": { form: "stored", manifest: "lookups" },
    "workspace.metrics": { form: "stored", manifest: "metrics" },
    "workspace.packages": { form: "stored", manifest: "workspacePackages" },
    // What a plugin shows on its pages: the pages of its package, with their views, blocks and widgets.
    "workspace.pageApps": { form: "covered", by: "workspacePackages" },
    "workspace.pageNav": { form: "stored", manifest: "pageNav" },
    "workspace.appViews": { form: "stored", manifest: "appViews" },
    "workspace.rowBadges": { form: "stored", manifest: "rowBadges" },
    "workspace.sources": { form: "stored", manifest: "sources" },
    // A plugin's templates are its packages (offered under New → templates).
    "workspace.templates": { form: "covered", by: "workspacePackages" },
    // The test steps a system brings to a pipeline's test kit (TYPO3's today): that plugin's own domain.
    "workspace.testKits": { form: "owner", owner: "typo3" },
    "workspace.widgets": { form: "stored", manifest: "widgets" },
    // The worker programs' MCP servers (Claude Code, Copilot CLI …: how each lists, adds, signs in) — Work's MCP popover; a plugin's own
    // server for the workers is its manifest's workerMcpServers.
    "work.mcpHosts": { form: "owner", owner: "work" },
    // What is written on a ticket where it lives (its tracker's plugin): the links a worker follows, the new requests on an agent job.
    "work.ticketTexts": { form: "owner", owner: "work" },
  },

  /** What a plugin's manifest may bring (`contributes` in zeff-plugin.json, lib/ext/manifest.ts). */
  manifestContributes: ["aiTasks", "apps", "appViews", "chats", "compute", "docGenerators", "fieldTypes", "flowActions", "formulaFunctions", "functions", "headerItems", "hooks", "knowledgeDocs", "lambdas", "language", "locales", "lookups", "metrics", "oauth", "pageNav", "personFormulas", "probes", "prompts", "reviewLinks", "reviewSources", "rowBadges", "schedules", "seriesProviders", "services", "settings", "setupSteps", "sources", "stores", "tabMenus", "todayCards", "tools", "widgets", "workCommands", "workPanels", "workerMcpServers", "workerRules", "workspacePackages"],

  /** What a server function or a Notebook cell may ask Zeff for (`zeff.*` in Python and Node.js; notebook/zeff-access.ts). */
  functionCalls: ["add_row", "ai", "api", "call", "database", "databases", "delete_row", "meta", "metric", "metrics", "output", "outputs", "publish", "table", "tables", "update_row"],

  /** What a widget may ask Zeff for (`zeff.*` in a widget; lib/widgets/bridge.ts). */
  widgetCalls: ["ai", "bus.last", "chat.begin", "chat.send", "chat.state", "db.add", "db.list", "db.rows", "db.schema", "db.update", "emit", "flow.list", "flow.run", "fn.call", "meta.read", "meta.run", "open", "page.get", "page.set", "publish", "state.get", "state.set", "toast", "values.get", "values.list"],

  /** How code reads and changes Zeff's structure (`zeff.meta`, `meta.read` / `meta.run`; workspace/meta.ts). */
  metaOps: ["block.delete", "block.save", "blocks.list", "database.alter", "database.create", "flow.delete", "flow.save", "flows.list", "page.archive", "page.create", "page.delete", "page.read", "page.update", "plugin.delete", "plugin.save", "plugins.list", "schema", "tree"],

  /** The steps a flow is made of (workspace/flows/types.ts). The actions a step runs come through `workspace.flowActions`. */
  flowNodes: ["action", "set", "if", "switch", "foreach", "parallel", "try", "script", "ask", "approve", "wait", "call", "return", "fail", "fn", "apply", "while", "tx"],

  /** The elements of the view language (workspace/view-template.ts). */
  viewElements: [
    "a", "actioncard", "ask", "avatar", "b", "badge", "bar", "board", "box", "bubble", "button", "calendar", "callout", "caption", "card", "cardaction", "cards", "cardtools", "case", "changes",
    "chart", "chat", "check", "checklist", "checkrow", "chip", "clamp", "code", "codewidget", "col", "column", "copy", "copytext", "cover", "data", "datatable", "datepick", "def",
    "dialog", "diff", "divider", "dock", "dossier", "dot", "drag", "drop", "edit", "empty", "entry", "facets", "field", "fill", "fold", "form", "frame", "gallery", "gauge", "girocode",
    "graph", "grid", "groups", "grow", "header", "heading", "heatmap", "hover", "hoverbar", "hovercard", "hr", "i", "iconbtn", "img", "ink", "input", "inset", "item", "know", "kv",
    "let", "line", "list", "listrow", "loading", "logo", "lookup", "markdown", "media", "menu", "mono", "muted", "nav", "noprint", "on", "optgroup", "option", "otherwise", "pair",
    "pane", "panes", "part", "pill", "pivot", "popover", "printonly", "progress", "qr", "quickadd", "quote", "rating", "ref", "reftext", "row", "rows", "rowtimeline", "sbody", "scell",
    "schedule", "scroller", "search", "searchfield", "section", "segmented", "select", "selected", "setting", "settings", "sfoot", "shead", "sheet", "sidebar", "sidebarframe", "slider",
    "slot", "small", "sources", "sparkline", "speak", "spinner", "split", "splitbutton", "srow", "state", "step", "steps", "stick", "stories", "strike", "subview", "suggested",
    "switch", "tab", "table", "tabs", "tabset", "terminal", "text", "theme", "tick", "tile", "timeline", "todomark", "toggle", "token", "toolbar", "transitions", "truncate",
    "upload", "use", "visible", "vrule", "widget", "workflow", "pipeline",
  ],

  /** What a flow can ask for (`permissions`, a package's `requested`; workspace/flows/types.ts FlowPermissions — told in flows/reference.ts). */
  flowPermissions: ["ai", "api", "assistant", "commands", "create", "docker", "driver", "fs", "hints", "maxSteps", "meta", "money", "oauth", "pref", "programs", "proposals", "runTimeoutMs", "secret", "send", "sql", "sqlMaxRows", "sqlWrite", "store", "sync", "todos", "web", "write"],

  /** What a flow's event trigger can wait for (workspace/flows/types.ts EVENTS). */
  flowEvents: ["form.submitted", "ledger.changed", "page.added", "page.changed", "page.removed", "row.added", "row.changed", "row.removed", "signal", "transition"],

  /** The filters after | in a view's values and collections (workspace/view-template.ts viewFilterNames). */
  viewFilters: ["abs", "addDays", "addMinutes", "at", "avg", "bar", "between", "bold", "capitalize", "ceil", "check", "chip", "chunk", "clamp", "clock", "code", "compact", "concat", "contains", "count", "countBy", "date", "default", "diffDays", "distinct", "drop", "duration", "endsWith", "entries", "euro", "field", "first", "flatten", "floor", "formatDate", "fromEntries", "fromjson", "get", "groupby", "has", "host", "hours", "img", "includes", "indexBy", "indexOfText", "initials", "join", "json", "keep", "keys", "last", "len", "limit", "lines", "link", "lower", "map", "max", "merge", "min", "month", "muted", "number", "offset", "omit", "only", "padEnd", "padStart", "parse", "percent", "pick", "pluck", "push", "put", "range", "reduce", "relative", "replace", "reverse", "round", "search", "setKey", "since", "slice", "small", "sort", "split", "splitRaw", "startOfDay", "startsWith", "stripHtml", "sum", "take", "text", "tojson", "trim", "truncate", "typeOf", "unique", "uniqueBy", "until", "upper", "urlencode", "values", "week", "weekday", "where", "zip"],
  /** The filters after | in a flow's expressions (workspace/flows/expr.ts FLOW_FILTERS). */
  flowFilters: ["abs", "addDays", "addMinutes", "avg", "capitalize", "ceil", "chunk", "clamp", "compact", "concat", "contains", "count", "countBy", "date", "default", "diffDays", "drop", "endsWith", "entries", "first", "flatten", "floor", "formatDate", "fromEntries", "get", "groupBy", "has", "includes", "indexBy", "indexOfText", "join", "json", "keys", "last", "lines", "lower", "max", "merge", "min", "number", "omit", "padEnd", "padStart", "parse", "pick", "pluck", "range", "regexAll", "regexMatch", "regexReplace", "regexTest", "repeat", "replace", "reverse", "round", "setKey", "slice", "sort", "split", "splitRaw", "startOfDay", "startsWith", "stripHtml", "sum", "take", "text", "trim", "truncate", "typeOf", "unique", "uniqueBy", "upper", "urlencode", "values", "weekday", "where", "zip"],
  /** The functions of formulas (views, formula fields; workspace/formula.ts). Plugins add more through `workspace.formulaFunctions`. */
  formulaFunctions: [
    "abs", "and", "ceil", "concat", "contains", "count", "counta", "date", "dateAdd", "dateBetween", "dateSubtract", "day", "empty", "floor",
    "formatDate", "if", "iferror", "ifs", "join", "kennzahl", "length", "lower", "max", "mean", "min", "month", "now", "or", "pow", "product",
    "prop", "replace", "round", "slice", "sqrt", "sum", "text", "toNumber", "today", "trim", "upper", "weekday", "year",
  ],
} as const;

export type ContractSurface = Exclude<keyof typeof KERNEL_CONTRACT, "extensionPoints">;

type PointForm = { form: "stored"; manifest: string } | { form: "kernel"; via: string } | { form: "owner"; owner: string } | { form: "covered"; by: string } | { form: "todo" };

/** Every extension point with how a plugin reaches it. */
export const extensionPointForms = (): [string, PointForm][] => Object.entries(KERNEL_CONTRACT.extensionPoints) as [string, PointForm][];

/** The extension points still TypeScript only, though a plugin should reach them — the stored forms left to build. */
export const pointsWithoutStoredForm = (): string[] =>
  extensionPointForms()
    .filter(([, p]) => p.form === "todo")
    .map(([name]) => name);
