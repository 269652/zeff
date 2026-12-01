import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { accountsInstalled, currentAccountId, setAccountsInstalled } from "@/db/accounts";
import { emitChange } from "@/lib/events";
import { stepExtensionOk } from "./extension-state";
import { safeMode } from "@/lib/kernel/safe-mode";
import { PLUGINS, STEP_NEEDS, isPluginId, pluginById, pluginOfProvider, pluginsOfStep, pluginsOfService, type PluginId } from "./catalog";

/**
 * Built-ins whose port (zeff-plugins) only drives what the kernel does for them — a connector, whose driver is the kernel's: while the
 * port is on, the built-in counts as there for everything that asks (its settings, its actions, Google's write access …), but its own
 * sync steps don't run (the port brings its sync as a flow). Ports that replace a built-in's screens and data aren't here.
 */
export const PROVIDED_BY: Partial<Record<PluginId, { port: string; /** Its own sync steps — the port's flow replaces them (the steps it shares with others, like finding todos in mail, stay). */ steps: string[] }>> = {
  "google-calendar": { port: "google-calendar-ext", steps: ["gcalendar"] },
  "local-ai": { port: "local-ai-ext", steps: [] },
  teams: { port: "teams-ext", steps: ["teams"] },
  whatsapp: { port: "whatsapp-ext", steps: ["whatsapp"] },
  signal: { port: "signal-ext", steps: ["signal"] },
  // (the mail plugins share one step: the port's flow reads its own mailboxes, the step the others' — mail/sync.ts mailStepSources)
  "outlook-mail": { port: "outlook-mail-ext", steps: [] },
  gmail: { port: "gmail-ext", steps: [] },
  "imap-mail": { port: "imap-mail-ext", steps: [] },
  // (the port reads statements — the kernel's service bank.statement; paying by RevTag stays the kernel's todo action)
  revolut: { port: "revolut-ext", steps: [] },
  gitlab: { port: "gitlab-ext", steps: ["gitlab"] },
  jira: { port: "jira-ext", steps: ["jira"] },
  // (the Board-Lage run is the port's flow; the boards' databases, Meine Lage, the ticket picker and the assign button stay the kernel's — they read the same tables)
  "jira-lage": { port: "jira-lage-ext", steps: ["boardlage"] },
  keep: { port: "keep-ext", steps: ["keep"] },
  // (the review of the todos for actions: the port's flow takes the step; the briefing runs the flow — lib/runs/run.ts)
  "auto-actions": { port: "auto-actions-ext", steps: ["autoactions"] },
  // (structured questions: the port's lambda plans and phrases — questions/ask.ts askStructured asks it; the query layer is the kernel's: data.views, data.query)
  questions: { port: "questions-ext", steps: [] },
  // (what you should know: the port's flows summarize — know/server-actions.ts and the People matching step run them; the brief itself is the kernel's: brief.get)
  know: { port: "know-ext", steps: [] },
  // (open loops: the port's lambdas work them out — loops/query.ts reads their answer; your word and the closings are its flows)
  loops: { port: "loops-ext", steps: [] },
  // (Documents: the port's flows go through the documents for todos, match them to the todos, read in your local folders and read what waits — plugins/documents/port.ts; the screen, uploads, the settings page and the knowledge server's abstracts stay the built-in's)
  documents: { port: "documents-ext", steps: ["localdocs", "doctodos", "docrelations"] },
  // (Calendar: the port's page, flows and AI steps — the model, the readers, the settings page and the plugin API stay the kernel's; its steps calendartodos and calendarrelations run the port's flows — lib/calendar/todos.ts calendarTodosVia, sync/registry.ts)
  calendar: { port: "calendar-ext", steps: [] },
  // (Knowledge: the port's lambdas and flows are the chat, the matching of knowledge to todos, the sync and adding; the connection to the knowledge server, the export it reads, the todo panel and the repos' systems stay the kernel's)
  knowledge: { port: "knowledge-ext", steps: [] },
  // (the Explorer: the port's screen is a view of the Workspace, its writes are flows; the disk, the viewer's file route, the watchers and the imports stay the kernel's — fs.* actions, /api/explorer/file)
  explorer: { port: "explorer-ext", steps: [] },
  // (Code: the port's page is the screen — /work, /repos and the Code section of the Settings open it; the workers, runs, the work host, the logs and the live sessions are the kernel's: the work.session-* actions)
  work: { port: "work-ext", steps: [] },
  // (Time tracking: the port's page is the screen — the report, the jobs and projects, the end of day, the analysis and the settings of the old addresses open it; the bookings, jobs, projects, the schedule, the report rules and the kernel's time.* reads and writes stay Zeff's)
  zeiterfassung: { port: "zeiterfassung-ext", steps: [] },
};

/**
 * Built-ins whose port replaces them (their screens and data) — what builds on them is there with the port too: Finances and Revolut
 * on Cases (the cases' tables are the port's stores now; lib/cases/there.ts says who keeps them). The built-in itself isn't there.
 */
export const DEPENDED_ON_THROUGH: Partial<Record<PluginId, string>> = {
  cases: "cases-ext",
};

/**
 * Sync steps of built-ins that stay on (their screens and the people, entities and timeline they keep stay the kernel's) while a port brings the step itself as a flow
 * (the AI steps of People: the port's flow `people.normalize` stands in for the step `peoplenorm`). The built-in's code for the step stays until the port has been used a while.
 */
export const STEPS_TAKEN_BY_PORT: Record<string, string> = { peoplenorm: "people-ext" };

/** The built-ins whose port is on (DEPENDED_ON_THROUGH), per account — set by chosen(). */
const portOnBy = new Map<string, Set<PluginId>>();

/** The built-ins there only through their port (PROVIDED_BY), per account — set by chosen(). */
const providedOnlyBy = new Map<string, Set<PluginId>>();
const providedOnly = () => providedOnlyBy.get(currentAccountId()) ?? new Set<PluginId>();

/** Each plugin as you set it (the plugins table), else its default — not yet looking at what it builds on. */
function chosen(): Map<PluginId, boolean> {
  const rows = getDb().select().from(schema.plugins).all();
  const set = new Map(rows.filter((r) => isPluginId(r.id)).map((r) => [r.id as PluginId, r.installed]));
  // Accounts: for all of them alike (else, in another account, there'd be no way back).
  const out = new Map(PLUGINS.map((p) => [p.id, p.id === "accounts" ? accountsInstalled() : (set.get(p.id) ?? p.defaultInstalled)]));
  // A built-in off whose port is on (registry.ts: an external plugin's row is "x:<id>"; never in safe mode): there through it.
  const only = new Set<PluginId>();
  providedOnlyBy.set(currentAccountId(), only);
  for (const [id, { port }] of Object.entries(PROVIDED_BY) as [PluginId, { port: string }][]) {
    if (out.get(id) || !rows.some((r) => r.id === `x:${port}` && r.installed) || safeMode()) continue;
    out.set(id, true);
    only.add(id);
  }
  const ports = new Set<PluginId>();
  portOnBy.set(currentAccountId(), ports);
  for (const [id, port] of Object.entries(DEPENDED_ON_THROUGH) as [PluginId, string][]) if (rows.some((r) => r.id === `x:${port}` && r.installed) && !safeMode()) ports.add(id);
  return out;
}

/** A sync step a port's flow does in its place (STEPS_TAKEN_BY_PORT): the built-in's own doesn't run. */
export function stepTakenByPort(key: string): boolean {
  const port = STEPS_TAKEN_BY_PORT[key];
  if (!port || safeMode()) return false;
  const row = getDb().select({ installed: schema.plugins.installed }).from(schema.plugins).where(eq(schema.plugins.id, `x:${port}`)).get();
  return row?.installed ?? false;
}

/** A built-in there only through its port (PROVIDED_BY): its own sync steps don't run — the port's flow does. */
export const onlyThroughPort = (id: PluginId): boolean => (installedPlugins(), providedOnly().has(id));

/**
 * What's installed, per account, for a moment: a page asks isInstalled() a dozen times and more —
 * once is enough. Dropped on every install/uninstall here, so a change still shows at once.
 */
const memo = globalThis as unknown as { __zeffInstalled?: Map<string, { at: number; set: Set<PluginId> }> };
const installedMemo = (memo.__zeffInstalled ??= new Map());
const MEMO_MS = 2000;
const forgetInstalled = () => installedMemo.clear();

/**
 * Which plugins are there: installed (as you set them, else their default) and so is everything
 * they build on (Work on Todos, Todos on Jira).
 */
export function installedPlugins(): Set<PluginId> {
  const account = currentAccountId();
  const hit = installedMemo.get(account);
  if (hit && Date.now() - hit.at < MEMO_MS) return new Set(hit.set);
  const set = readInstalled();
  installedMemo.set(account, { at: Date.now(), set });
  return new Set(set);
}

function readInstalled(): Set<PluginId> {
  const on = chosen();
  // `path`: the plugins on the way here — a cycle guard per path (a plugin two of its dependencies share is there for both).
  const there = (id: PluginId, path = new Set<PluginId>()): boolean => {
    if (!on.get(id) || path.has(id)) return false;
    const next = new Set(path).add(id);
    // (a dependency whose port is on counts as there for what builds on it — DEPENDED_ON_THROUGH)
    const ports = portOnBy.get(currentAccountId()) ?? new Set<PluginId>();
    return (pluginById(id).dependsOn ?? []).every((d) => there(d, next) || ports.has(d));
  };
  return new Set(PLUGINS.filter((p) => there(p.id)).map((p) => p.id));
}

/** As you set it, whatever it builds on (the Plugins page shows both). */
export const chosenPlugins = () => new Set([...chosen()].filter(([, v]) => v).map(([k]) => k));

/** Installed. */
export const isInstalled = (id: PluginId) => installedPlugins().has(id);

/** The installed plugins that build on this one, directly or not (they go with it). */
export function dependents(id: PluginId): PluginId[] {
  const set = chosen();
  const out: PluginId[] = [];
  const walk = (x: PluginId) => {
    for (const p of PLUGINS) {
      if (!p.dependsOn?.includes(x) || !set.get(p.id) || out.includes(p.id)) continue;
      out.push(p.id);
      walk(p.id);
    }
  };
  walk(id);
  return out;
}

/**
 * Install or uninstall one — installing also installs what it builds on. Its data stays (mails,
 * messages, todos, pulled entries) — only what it does goes.
 */
export function setInstalled(id: PluginId, installed: boolean): PluginId[] {
  const changedAt = new Date().toISOString();
  const ids: PluginId[] = [id];
  if (installed) {
    const need = (x: PluginId) => {
      for (const d of pluginById(x).dependsOn ?? []) {
        if (ids.includes(d)) continue;
        ids.push(d);
        need(d);
      }
    };
    need(id);
  }
  forgetInstalled();
  if (id === "accounts") {
    setAccountsInstalled(installed);
    emitChange("attention");
    return ids;
  }
  for (const x of ids) getDb().insert(schema.plugins).values({ id: x, installed, changedAt }).onConflictDoUpdate({ target: schema.plugins.id, set: { installed, changedAt } }).run();
  forgetInstalled();
  emitChange("attention");
  return ids;
}

/**
 * Plugins that went, as you had set them (the plugins table): Kanban and Notes are the Workspace's now — their choice goes to it
 * where the Workspace has none of its own; Keep write is gone. Their rows go. Once per account (lib/once-done). How many rows went.
 */
export const RETIRED_PLUGINS_ONCE = "plugins.retiredIds@2";
const RETIRED: Record<string, PluginId | null> = { kanban: "workspace", notes: "workspace", "keep-write": null, news: null };
export function rewriteRetiredPlugins(): number {
  const rows = getDb().select().from(schema.plugins).all();
  const has = new Set(rows.map((r) => r.id));
  let n = 0;
  for (const r of rows) {
    if (!(r.id in RETIRED)) continue;
    const to = RETIRED[r.id];
    if (to && !has.has(to)) {
      getDb().insert(schema.plugins).values({ id: to, installed: r.installed, changedAt: r.changedAt }).run();
      has.add(to);
    }
    getDb().delete(schema.plugins).where(eq(schema.plugins.id, r.id)).run();
    n++;
  }
  forgetInstalled();
  return n;
}

/** A sync step / page / service / AI provider of an installed plugin (or Zeff's own) — usable. */
export const stepAvailable = (key: string) => {
  const ps = pluginsOfStep(key);
  const on = installedPlugins();
  return (
    (!ps.length || ps.some((p) => on.has(p) && !(providedOnly().has(p) && PROVIDED_BY[p]!.steps.includes(key)))) &&
    !stepTakenByPort(key) &&
    (STEP_NEEDS[key] ?? []).every((n) => (Array.isArray(n) ? n.some((x) => on.has(x)) : on.has(n))) &&
    // A step an extension brings: only while it's on (its plugins there).
    stepExtensionOk(key) &&
    // A step the port of a built-in took over (PROVIDED_BY) — an extension's step too, which no plugin names (Documents' review and matching).
    ![...providedOnly()].some((p) => PROVIDED_BY[p]!.steps.includes(key))
  );
};
export const serviceAvailable = (service: string) => {
  const ps = pluginsOfService(service);
  return !ps.length || ps.some((p) => isInstalled(p));
};
export const providerAvailable = (provider: string) => {
  const p = pluginOfProvider(provider);
  return !p || isInstalled(p);
};
