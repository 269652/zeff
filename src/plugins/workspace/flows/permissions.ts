import { metaOf } from "@/lib/widgets/bridge";
import type { FlowPermissions } from "./types";

/**
 * What a flow can be allowed — every permission declared ONCE, here: how it is written and cleaned when a flow is stored, what the
 * AI reads about it (flowReference), what a flow is told when it lacks it, and how the Studio's permission tab shows it. A new
 * permission is one entry below (the compiler sees to it that FlowPermissions and this list agree); the tab, the reference, the
 * cleaning and the kernel contract's check follow from it. The order of the entries is the order a flow's permissions are stored
 * in — new ones go at the end, so what is stored stays as it was. Client-safe.
 */

/** How a permission is written. */
export type PermissionShape =
  /** true or nothing. */
  | { kind: "flag"; /** What a flow without it is told it may not do ("use the AI"). */ mayNot: string }
  /** A list of names, each matching `pattern` (lower-cased first with `lower`; only those of `known` — or matching `open` — when it is given; sorted with `sort`; at most `max`). */
  | { kind: "names"; pattern: RegExp; lower?: boolean; known?: readonly string[]; open?: RegExp; sort?: boolean; max?: number }
  /** A whole number from 1 to `max`. */
  | { kind: "number"; max: number }
  /** Cleaned by a function of its own (a list of folders, "all" or ids …). */
  | { kind: "custom"; clean: (v: unknown) => unknown };

/** Where the Studio's permission tab puts it. `own`: the tab has a control of its own for it (web addresses, databases, folders, structure). */
export type PermissionSection = "zeff" | "outside" | "plugins" | "machine" | "advanced" | "own";

export type PermissionSpec = {
  shape: PermissionShape;
  /** What the AI reads when it writes a flow: how it is written — what it allows. */
  note: string;
  /** Its name in the permission tab (English; translated where it is shown). */
  label: string;
  /** One line under it: what it allows. */
  help: string;
  /** For a list: an example of what is written. */
  placeholder?: string;
  section: PermissionSection;
  /** Its place within its section (lower first). */
  order?: number;
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const posInt = (v: unknown): number | undefined => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** How a command is named in permissions.commands: its name, or its family with ".*". */
export const COMMAND_GRANT = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*(\.\*)?$/;
/** A plugin's store (and a sign-in) by its full name: "<plugin>.<store>". */
export const STORE_NAME = /^[a-z][a-z0-9-]{0,39}.[a-z][a-z0-9_]{0,39}$/;
export const DRIVER_NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
/** What a sync flow may keep in Zeff (FlowPermissions.sync — each source its own; "documents": files into the documents, documents.add). */
export const SYNC_SOURCES: readonly string[] = ["gcalendar", "teams", "whatsapp", "signal", "outlook-mail", "gmail", "imap-mail", "gitlab", "jira", "documents"];
/** A program on this computer by its name — no folder, no path: "git", "ffmpeg", "python3", "yt-dlp". */
export const PROGRAM_NAME = /^[A-Za-z0-9][\w.+-]{0,63}$/;
/** A container image ("python:3.12-slim", "ghcr.io/owner/tool:1.2") — or all tags of one ("python:*"). */
export const IMAGE_NAME = /^[a-z0-9][a-z0-9._/:@-]{0,199}(:\*)?$/;

const domains = (v: unknown): string[] | undefined => {
  const web = Array.isArray(v) ? [...new Set(v.map(str).filter((d) => d === "*" || /^(\*\.)?[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)).map((d) => d.toLowerCase()))] : [];
  return web.length ? web : undefined;
};
// (a database by its id — or a package's own by its place in it, "@my-pkg.i3", whatever id it got when installed)
const databases = (v: unknown): FlowPermissions["write"] => {
  if (v === "all") return "all";
  const one = (x: unknown): number | string | undefined => (typeof x === "string" && /^@[a-z0-9][a-z0-9.-]*\.i\d+$/.test(x.trim()) ? x.trim() : posInt(x));
  const ids = Array.isArray(v) ? [...new Set(v.map(one).filter((n): n is number | string => !!n))] : [];
  return ids.length ? ids : undefined;
};
const folders = (v: unknown): FlowPermissions["fs"] => {
  if (!Array.isArray(v) || !v.some((x) => typeof obj(x).root === "string" && str(obj(x).root))) return undefined;
  return v
    .filter((x) => str(obj(x).root))
    .slice(0, 8)
    .map((x) => {
      const o = obj(x);
      return {
        root: str(o.root),
        ...(o.write === true ? { write: true } : {}),
        ...(posInt(o.maxEntries) ? { maxEntries: Math.min(5000, posInt(o.maxEntries)!) } : {}),
        ...(posInt(o.maxBytes) ? { maxBytes: Math.min(10_000_000, posInt(o.maxBytes)!) } : {}),
      };
    });
};
const structure = (v: unknown): string[] | undefined => {
  const m = metaOf(v);
  return m.length ? m : undefined;
};

/** (marks a text for the language packs — i18n/collect finds t("…"); it is translated where it is shown) */
const t = (text: string): string => text;

const flag = (mayNot: string): { kind: "flag"; mayNot: string } => ({ kind: "flag", mayNot });
const SQL_TABLE = /^[a-z_][a-z0-9_]*$/i;

/**
 * Every permission, in the order a flow's permissions are stored. Each field of FlowPermissions has exactly one entry (`satisfies`).
 */
export const PERMISSIONS = {
  web: {
    shape: { kind: "custom", clean: domains },
    note: "['api.example.com' | '*.example.org' | '*'] — the web addresses it may fetch",
    label: t("The web"),
    help: t("The addresses it may fetch: domains (their subdomains too), separated by commas — * for any public address. Your own network stays out of reach."),
    placeholder: "api.themoviedb.org, en.wikipedia.org",
    section: "own",
  },
  write: {
    shape: { kind: "custom", clean: databases },
    note: "[database id | '@pkg.iN'] | 'all' — the databases it may write",
    label: t("Databases it may write"),
    help: t("Each database apart — or all of them."),
    section: "own",
  },
  create: { shape: flag("make databases"), note: "true — may make databases (db.ensure), and write the ones it made", label: t("Make databases"), help: t("db.ensure makes a database when it isn't there — and the flow may write what it made."), section: "zeff", order: 1 },
  ai: { shape: flag("use the AI"), note: "true — may use the AI", label: t("The AI"), help: t("AI nodes (pick out fields, answer, sort) — they cost."), section: "zeff", order: 2 },
  send: { shape: flag("send anything out"), note: "true — may send things out of Zeff (mail, messages)", label: t("Sending out"), help: t("Requests that change something elsewhere (POST, PUT, DELETE), mail, messages."), section: "zeff", order: 3 },
  api: {
    shape: flag("call that plugin method"),
    note: "true — may run every command of Zeff's apps (see commands) and call plugin methods not marked safe for automations",
    label: t("Every command and plugin method"),
    help: t("All commands of Zeff's apps at once — and the plugin methods that aren't marked safe for automations."),
    section: "zeff",
    order: 5,
  },
  commands: {
    shape: { kind: "names", pattern: COMMAND_GRANT, sort: true, max: 300 },
    note: "['time.entry-add' | 'time.*'] — the commands of Zeff's apps it may run, each by its name or a family: the actions the catalog marks “a command” (they change what an app keeps). Ask for exactly the ones the steps name; api allows all",
    label: t("Commands of Zeff's apps"),
    help: t("What changes something an app keeps — a booking of time, a todo's actions, a code session: each by its name, or a family with .* — separated by commas. A step that names one says so when it is missing."),
    placeholder: "time.entry-add, appointments.*",
    section: "zeff",
    order: 4,
  },
  money: { shape: flag("book money"), note: "true — may book money (payments, what a payment settles)", label: t("Money"), help: t("Book payments into the ledger, confirm them, say what they settle."), section: "zeff", order: 7 },
  todos: { shape: flag("change todos"), note: "true — may mark todos done", label: t("Todos"), help: t("Add todos, mark them done, change their text, date and notes."), section: "zeff", order: 6 },
  hints: { shape: flag("leave hints on pages"), note: "true — may leave hints on pages of Zeff (hint.put)", label: t("Hints on pages"), help: t("Leave a short note on a page of Zeff, with at most one link."), section: "zeff", order: 8 },
  assistant: {
    shape: flag("hand requests to the assistant"),
    note: "true — may hand a request to the Workspace assistant (assistant.run), who makes and changes pages, views and flows with all its tools; what it makes that runs code stays switched off, and the run can be undone as one",
    label: t("The Workspace assistant"),
    help: t("Hand a request to the assistant, who makes and changes pages, views and flows with all its tools. What it makes that runs code stays switched off, and the run can be undone as one."),
    section: "zeff",
    order: 10,
  },
  // (any source's name: the step that keeps a source's items checks its own — the kernel names none)
  // (besides the kernel's own sources, a connector plugin's own: its id — ical-ext keeps its calendars as ical-ext)
  sync: { shape: { kind: "names", pattern: DRIVER_NAME, known: SYNC_SOURCES, open: /^[a-z][a-z0-9-]{0,35}-ext$/ }, note: "['gcalendar'] — the sources it may read into Zeff (Zeff's own, or a connector plugin's own: its id, e.g. ical-ext)", label: t("Sources it reads into Zeff"), help: t("The sources a sync may keep in Zeff: their names, separated by commas."), placeholder: "gcalendar", section: "plugins", order: 4 },
  store: { shape: { kind: "names", pattern: STORE_NAME }, note: "['<plugin>.<store>'] — the plugins' stores it may read and write", label: t("Plugins' stores"), help: t("The stores it may read and write: plugin.store, separated by commas."), placeholder: "my-plugin.items", section: "plugins", order: 1 },
  oauth: { shape: { kind: "names", pattern: STORE_NAME }, note: "['<plugin>.<id>'] — the sign-ins it may use", label: t("Sign-ins"), help: t("The sign-ins it may use — a call to the service as you: plugin.id, separated by commas."), placeholder: "google-drive-ext.drive", section: "plugins", order: 2 },
  driver: {
    shape: { kind: "names", pattern: DRIVER_NAME },
    note: "['name'] — the driver functions it may run (a scraper in the automation browser)",
    label: t("Driver functions"),
    help: t("The driver functions it may run (a scraper in the automation browser, a desktop app's reader): their names, separated by commas."),
    placeholder: "my-plugin.driver",
    section: "plugins",
    order: 3,
  },
  meta: {
    shape: { kind: "custom", clean: structure },
    note: "['read', 'pages', 'databases', 'schema:<id>', 'blocks', 'flows', 'plugins', 'delete'] — the parts of Zeff's structure it may read or change (meta.*)",
    label: t("Zeff's structure"),
    help: t("What the meta actions may read or change of how Zeff is built — each kind apart. What a flow makes stays inert: a flow it saves has no permissions, a plugin stays switched off."),
    section: "own",
  },
  sql: { shape: { kind: "names", pattern: SQL_TABLE }, note: "['table'] — the tables core.sql.query may read", label: t("Tables it may read"), help: t("The tables of Zeff's database core.sql.query may read: their names, separated by commas."), placeholder: "news_items", section: "advanced", order: 1 },
  pref: { shape: { kind: "names", pattern: /^[\w.-]+\*?$/ }, note: "['finances.*'] — the preferences it may read and write", label: t("Preferences"), help: t("The preferences it may read and write: a key, or a prefix ending in *, separated by commas."), placeholder: "finances.*", section: "advanced", order: 3 },
  sqlWrite: { shape: { kind: "names", pattern: SQL_TABLE }, note: "['table'] — the tables core.sql.exec may change", label: t("Tables it may change"), help: t("The tables core.sql.exec may insert into, update and delete from."), placeholder: "my_table", section: "advanced", order: 2 },
  fs: {
    shape: { kind: "custom", clean: folders },
    note: "[{ root: '/absolute/folder', write, maxEntries, maxBytes }] — the folders core.fs.* may reach — and the folders a program (cli.run) may work in and a container (docker.run) may mount",
    label: t("Folders on this computer"),
    help: t("The folders it may read — and, ticked, change. Programs it starts work only in these folders, containers mount only these. Zeff's own data folder is never reachable."),
    placeholder: "C:\\Users\\you\\Documents\\Invoices",
    section: "own",
  },
  secret: { shape: { kind: "names", pattern: /^[A-Za-z0-9_]+$/ }, note: "['NAME'] — the secrets core.http may put into a header (never readable by the flow)", label: t("Secrets"), help: t("The secrets a request may put into a header — the flow never reads them: their names, separated by commas."), placeholder: "TMDB_KEY", section: "advanced", order: 4 },
  sqlMaxRows: { shape: { kind: "number", max: 50_000 }, note: "N — the rows a query gives at most (5000; up to 50000)", label: t("Rows a query gives at most"), help: t("5000 unless set."), section: "advanced", order: 10 },
  runTimeoutMs: { shape: { kind: "number", max: 3_600_000 }, note: "N — the most milliseconds one run may take", label: t("Most milliseconds per run"), help: t("No limit unless set."), section: "advanced", order: 11 },
  maxSteps: { shape: { kind: "number", max: 20_000 }, note: "N — the most nodes one run may take (500)", label: t("Most steps per run"), help: t("500 unless set."), section: "own" },
  proposals: {
    shape: flag("propose anything to you"),
    note: "true — may propose things to you (proposal.put): each waits in the review queue (and, with a page, as a hint there) until you accept or dismiss it; one you dismissed is never proposed again",
    label: t("Proposals"),
    help: t("Propose something for you to accept or dismiss — in the review queue, and as a hint on the page it is about. One you dismissed is never proposed again."),
    section: "zeff",
    order: 9,
  },
  programs: {
    shape: { kind: "names", pattern: PROGRAM_NAME, sort: true, max: 50 },
    note: "['git' | 'ffmpeg' | 'python'] — the programs of this computer it may start (cli.run), each by its name; they work only in its folders (fs)",
    label: t("Programs on this computer"),
    help: t("The programs it may start, each by its name (git, ffmpeg, python …), separated by commas. They run without a shell, in its folders only, with a time limit."),
    placeholder: "git, ffmpeg, pandoc",
    section: "machine",
    order: 1,
  },
  docker: {
    shape: { kind: "names", pattern: IMAGE_NAME, lower: true, sort: true, max: 50 },
    note: "['python:3.12-slim' | 'python:*'] — the container images it may run (docker.run): sealed off, without network unless asked, mounting only its folders (fs)",
    label: t("Containers"),
    help: t("The images it may run in Docker (python:3.12-slim, or python:* for every tag), separated by commas. A container sees only the folders granted above and no network unless the step asks for it."),
    placeholder: "python:3.12-slim, alpine:*",
    section: "machine",
    order: 2,
  },
} satisfies Record<keyof FlowPermissions, PermissionSpec>;

export type PermissionKey = keyof typeof PERMISSIONS;
export const PERMISSION_KEYS = Object.keys(PERMISSIONS) as PermissionKey[];
const spec = (k: PermissionKey): PermissionSpec => PERMISSIONS[k] as PermissionSpec;

/** The permissions that are a flag (true or nothing). */
export const FLAG_PERMISSIONS = PERMISSION_KEYS.filter((k) => spec(k).shape.kind === "flag");

/** What a flow without the flag `k` may not do, in words ("use the AI"). */
export const mayNotText = (k: PermissionKey): string => {
  const s = spec(k).shape;
  return s.kind === "flag" ? s.mayNot : `use ${k}`;
};

/** One permission cleaned as it is stored: undefined when nothing of it holds. */
export function cleanPermission(k: PermissionKey, v: unknown): unknown {
  const s = spec(k).shape;
  switch (s.kind) {
    case "flag":
      return v === true ? true : undefined;
    case "number": {
      const n = posInt(v);
      return n ? Math.min(s.max, n) : undefined;
    }
    case "names": {
      if (!Array.isArray(v)) return undefined;
      let list = [...new Set(v.map(str).map((x) => (s.lower ? x.toLowerCase() : x)).filter((x) => s.pattern.test(x) && (!s.known || s.known.includes(x) || !!s.open?.test(x))))];
      if (s.sort) list.sort();
      if (s.max) list = list.slice(0, s.max);
      return list.length ? list : undefined;
    }
    case "custom":
      return s.clean(v);
  }
}

/** A flow's permissions as they are stored: every one cleaned, in the registry's order; what doesn't hold is left out. */
export function normalizePermissions(raw: unknown): FlowPermissions {
  const o = obj(raw);
  const out: Record<string, unknown> = {};
  for (const k of PERMISSION_KEYS) {
    const v = cleanPermission(k, o[k]);
    if (v !== undefined) out[k] = v;
  }
  return out as FlowPermissions;
}

/** What the AI reads about each permission. */
export const PERMISSION_NOTES = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, spec(k).note])) as Record<keyof FlowPermissions, string>;

/** Whether a name was granted in a list of names that may end in "*" ("python:*" covers "python:3.12"; "*" alone covers all). */
export function nameGranted(granted: readonly string[] | undefined, name: string): boolean {
  return (granted ?? []).some((g) => g === name || g === "*" || (g.endsWith("*") && name.startsWith(g.slice(0, -1))));
}
