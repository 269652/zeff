import fs from "node:fs";
import path from "node:path";
import { BASE_DIR } from "@/db/accounts";
import { ValidationError } from "@/lib/errors";
import { setLanguage, t } from "@/lib/i18n/server";
import { slugify } from "@/lib/slug";
import { configPrefRows, getPref, isConfigPref, setPref } from "@/lib/prefs";
import { setSyncInterval, syncIntervals } from "@/lib/sync/intervals";
import { addSource } from "@/lib/ext/sources";
import { PLUGINS, isPluginId } from "@/plugins/catalog";
import { chosenPlugins, setInstalled } from "@/plugins/state";

/**
 * Setup templates: what the setup assistant starts from. "Work" or "private" picks the standard one for that answer; a
 * company (or a dev) adds its own as a JSON file — the plugins to install and take away, the configuration preferences and
 * sync intervals that are the company's defaults, the language, and the wizard steps that aren't needed any more (so the
 * setup is short: the company has already decided). They are looked up in `setup-templates/` beside the code (shipped with
 * a fork), in `<data>/setup-templates/` (made here, or imported) and in `ZEFF_SETUP_TEMPLATES` (a shared folder).
 * A template never carries secrets — sign-ins stay each person's own.
 */

export type SetupKind = "work" | "private";
export const asSetupKind = (x: unknown): SetupKind | null => (x === "work" || x === "private" ? x : null);

/** The wizard steps a template may leave out (the first, the data run and the end always stay). */
export const SKIPPABLE_STEPS = ["start", "plugins", "configure", "sync", "logins"] as const;
export type SkippableStep = (typeof SKIPPABLE_STEPS)[number];

type TemplateSource = "built-in" | "shipped" | "data" | "shared";

export type SetupTemplate = {
  zeffSetupTemplate: 1;
  /** The standard for an answer has the answer as its id ("work", "private"); a file with that id replaces it. */
  id: string;
  name: string;
  description?: string;
  /** Which answer it is offered for; "any" for both. */
  kind: SetupKind | "any";
  /** Shown above the steps — what the company wants new people to know. */
  welcome?: string;
  plugins?: { install?: string[]; remove?: string[] };
  /** Plugin repositories added as sources (Plugins → Browse lists them) — a company's own collection. */
  pluginSources?: { url: string; branch?: string }[];
  /** Git repositories mounted into `integrations/<name>/` (code compiled into Zeff; only from a template shipped with it, see integrations.ts). */
  integrations?: { name: string; url: string; branch?: string }[];
  /** Preferences that are configuration — `plugin:*`, `menu`, `layout`, `auswerten`. */
  prefs?: Record<string, unknown>;
  /** How often a sync runs, in minutes (by its key; 0: only by hand). */
  syncEvery?: Record<string, number>;
  language?: string;
  skipSteps?: SkippableStep[];
  /** Where it came from — filled in when it is read. */
  source?: TemplateSource;
};

/** What the wizard keeps of the template it started from. */
export type ChosenTemplate = { id: string; name: string; welcome?: string; skipSteps: SkippableStep[] };

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DATA_DIR = path.join(BASE_DIR, "setup-templates");

/**
 * What each answer installs when no template says otherwise. Work: Microsoft 365, Teams, Jira with its board overview, GitLab,
 * the time sheet, Copilot as the AI — no Claude CLI, no chats, no Keep. Private: Gmail and Google Calendar, people, letters
 * and money, documents — no work plugins (GitLab included). Chats and Keep stay the person's own choice there.
 */
export const BUILTIN_TEMPLATES: SetupTemplate[] = [
  {
    zeffSetupTemplate: 1,
    id: "work",
    name: "Work",
    kind: "work",
    description: "Outlook, Teams, Jira, GitLab, time tracking — Copilot reads it for you.",
    plugins: {
      install: ["outlook-mail", "outlook-calendar", "teams", "jira", "jira-lage", "gitlab", "zeiterfassung", "llm", "auto-actions", "copilot-cli"],
      remove: ["gmail", "imap-mail", "whatsapp", "signal", "keep", "claude-cli", "cases", "finances", "revolut"],
    },
    source: "built-in",
  },
  {
    zeffSetupTemplate: 1,
    id: "private",
    name: "Private",
    kind: "private",
    description: "Gmail, calendar, people & birthdays, letters, cases and money, documents.",
    plugins: {
      install: ["gmail", "google-calendar", "people", "cases", "finances", "documents", "llm", "auto-actions"],
      remove: ["outlook-mail", "outlook-calendar", "teams", "jira", "jira-lage", "gitlab", "zeiterfassung", "work-elevated"],
    },
    source: "built-in",
  },
];

/** JSON read, or what `orElse` makes of text that isn't. */
function readJson(s: string, orElse: (s: string) => unknown): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return orElse(s);
  }
}
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
const text = (x: unknown) => (typeof x === "string" ? x : undefined);

/** Check and tidy whatever was read from a file or pasted: what's wrong is said, nothing half-valid goes on. */
export function parseTemplate(raw: unknown): SetupTemplate {
  const v = typeof raw === "string" ? readJson(raw, () => { throw new ValidationError(t("That isn't JSON.")); }) : raw;
  if (!isRecord(v) || v.zeffSetupTemplate !== 1) throw new ValidationError(t("Not a Zeff setup template."));
  if (typeof v.id !== "string" || !ID.test(v.id)) throw new ValidationError(t("A template needs an id of lower-case letters, digits, “.”, “_” or “-”."));
  if (typeof v.name !== "string" || !v.name.trim()) throw new ValidationError(t("A template needs a name."));
  const plugins = isRecord(v.plugins) ? v.plugins : {};
  const entries = (x: unknown) => Object.entries(isRecord(x) ? x : {});
  return {
    zeffSetupTemplate: 1,
    id: v.id,
    name: v.name.trim(),
    description: text(v.description),
    kind: asSetupKind(v.kind) ?? "any",
    welcome: text(v.welcome),
    plugins: { install: strings(plugins.install), remove: strings(plugins.remove) },
    pluginSources: (Array.isArray(v.pluginSources) ? v.pluginSources : []).filter(isRecord).filter((x) => typeof x.url === "string").map((x) => ({ url: String(x.url), ...(typeof x.branch === "string" ? { branch: x.branch } : {}) })),
    integrations: (Array.isArray(v.integrations) ? v.integrations : []).filter(isRecord).filter((x) => typeof x.name === "string" && typeof x.url === "string").map((x) => ({ name: String(x.name), url: String(x.url), ...(typeof x.branch === "string" ? { branch: x.branch } : {}) })),
    prefs: Object.fromEntries(entries(v.prefs).filter(([k]) => isConfigPref(k))),
    syncEvery: Object.fromEntries(entries(v.syncEvery).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]) && e[1] >= 0)),
    language: text(v.language),
    skipSteps: strings(v.skipSteps).filter((s): s is SkippableStep => (SKIPPABLE_STEPS as readonly string[]).includes(s)),
  };
}

/** Where templates are looked up, in order — a later one with the same id wins (a company's over the built-in). */
export function templateDirs(): { dir: string; source: TemplateSource }[] {
  const shared = process.env.ZEFF_SETUP_TEMPLATES?.trim();
  return [
    { dir: path.join(/*turbopackIgnore: true*/ process.cwd(), "setup-templates"), source: "shipped" },
    { dir: DATA_DIR, source: "data" },
    ...(shared ? [{ dir: shared, source: "shared" as const }] : []),
  ];
}

const jsonFiles = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
};

/** All templates there are (a file that isn't a valid template is skipped, not fatal). */
export function listTemplates(): SetupTemplate[] {
  const byId = new Map(BUILTIN_TEMPLATES.map((x) => [x.id, x]));
  for (const { dir, source } of templateDirs()) {
    for (const f of jsonFiles(dir)) {
      try {
        const tpl = parseTemplate(fs.readFileSync(path.join(dir, f), "utf8"));
        byId.set(tpl.id, { ...tpl, source });
      } catch {
        // not a template
      }
    }
  }
  return [...byId.values()];
}

export const templateById = (id: string) => listTemplates().find((x) => x.id === id);
/** The plugins a template names that this Zeff doesn't know (a typo, or a plugin of a newer version) — left out when it is applied. */
export const unknownPlugins = (tpl: SetupTemplate): string[] => [...(tpl.plugins?.remove ?? []), ...(tpl.plugins?.install ?? [])].filter((id) => !isPluginId(id));
/** The standard for an answer: the built-in one, unless a company's file of the same id replaces it. */
export const standardTemplate = (kind: SetupKind): SetupTemplate => templateById(kind) ?? BUILTIN_TEMPLATES.find((x) => x.id === kind)!;
/** The templates offered for an answer besides its standard: its own and those for both, by name. */
export const templatesFor = (kind: SetupKind) =>
  listTemplates()
    .filter((x) => x.id !== kind && (x.kind === kind || x.kind === "any"))
    .sort((a, b) => a.name.localeCompare(b.name));

/** A template kept in the data folder (imported, or made from an account). Where it is. */
export function saveTemplate(tpl: SetupTemplate): string {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = path.join(DATA_DIR, `${tpl.id}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...tpl, source: undefined }, null, 2) + "\n");
  return file;
}

export type AppliedTemplate = { installed: string[]; removed: string[]; unknown: string[]; prefs: number; sync: number; sources: string[] };

/**
 * A template applied to the account this runs for: its plugins in and out (what it builds on comes along), its preferences
 * and sync intervals set — a later step or the Plugins page changes any of it. The answer and the template are kept
 * (`setup:kind`, `setup:template`), the wizard goes by them.
 */
export function applyTemplate(tpl: SetupTemplate, kind: SetupKind): AppliedTemplate {
  const install = tpl.plugins?.install ?? [];
  const remove = tpl.plugins?.remove ?? [];
  const out: AppliedTemplate = { installed: [], removed: [], unknown: unknownPlugins(tpl), prefs: 0, sync: 0, sources: [] };
  // Out first, then in: a plugin named in both stays in.
  for (const id of remove.filter((id) => isPluginId(id) && !install.includes(id))) {
    setInstalled(id, false);
    out.removed.push(id);
  }
  for (const id of install.filter(isPluginId)) out.installed.push(...setInstalled(id, true));
  for (const [k, v] of Object.entries(tpl.prefs ?? {}).filter(([k]) => isConfigPref(k))) {
    setPref(k, v);
    out.prefs++;
  }
  for (const [key, minutes] of Object.entries(tpl.syncEvery ?? {})) {
    setSyncInterval(key, minutes);
    out.sync++;
  }
  // The company's plugin repositories (one that is a source already is fine).
  for (const src of tpl.pluginSources ?? []) {
    try {
      addSource(src.url, src.branch);
      out.sources.push(src.url);
    } catch {
      // (already a source, or not an address)
    }
  }
  setPref("setup:kind", kind);
  setPref("setup:template", { id: tpl.id, name: tpl.name, welcome: tpl.welcome, skipSteps: tpl.skipSteps ?? [] } satisfies ChosenTemplate);
  if (tpl.language) setLanguage(tpl.language);
  return out;
}

/** What was chosen in the setup so far (null: not asked yet). */
export const setupKind = (): SetupKind | null => asSetupKind(getPref<unknown>("setup:kind", null));
export const setupTemplateChosen = () => getPref<ChosenTemplate | null>("setup:template", null);

/** This account as a template: its plugins, its configuration preferences, its sync intervals — for the next person at the company. */
export function templateFromAccount(v: { name: string; kind: SetupKind | "any"; description?: string }): SetupTemplate {
  // The plugins a person chooses (not a plugin's parts, not the accounts switch).
  const all = PLUGINS.filter((p) => !p.partOf && p.id !== "accounts").map((p) => p.id);
  const on = chosenPlugins();
  return parseTemplate({
    zeffSetupTemplate: 1,
    id: slugify(v.name, { max: 60 }), // "Müller & Söhne GmbH" → "muller-sohne-gmbh"
    name: v.name,
    kind: v.kind,
    description: v.description || undefined,
    plugins: { install: all.filter((id) => on.has(id)), remove: all.filter((id) => !on.has(id)) },
    prefs: Object.fromEntries(configPrefRows().map((p) => [p.key, readJson(p.value, (s) => s)])),
    syncEvery: Object.fromEntries(syncIntervals().map((e) => [e.key, e.everyMinutes])),
  });
}
