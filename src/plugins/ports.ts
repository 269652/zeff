/**
 * The built-in plugins that have a port in the plugins repository (docs/plugins/runtime-conversion.md): which external plugin replaces
 * each and how you switch to it. The Plugins page offers *Switch to the plugin* on the built-in's card when the port is in the plugins
 * folder. A built-in leaves Zeff's code only once its port is 1:1 and you switched. Server only.
 */
export type Port = { builtin: string; plugin: string; switch: () => Promise<unknown> };

/** How often a built-in step synced (the Sync settings) — its port's flow takes it over. */
const stepMinutesOf = (key: string) => async () => (await import("@/lib/sync/intervals")).stepMinutes(key as never);

export const PORTS: Port[] = [
  { builtin: "web-search", plugin: "web-search-ext", switch: async () => (await import("./web-search/to-plugin")).switchWebSearchToPlugin() },
  { builtin: "browser", plugin: "browser-ext", switch: async () => (await import("./browser/to-plugin")).switchBrowserToPlugin() },
  { builtin: "correlations", plugin: "correlations-ext", switch: async () => (await import("./correlations/to-plugin")).switchCorrelationsToPlugin() },
  { builtin: "agenda", plugin: "agenda-ext", switch: async () => (await import("./agenda/to-plugin")).switchAgendaToPlugin() },
  { builtin: "mail-client", plugin: "mail-client-ext", switch: async () => (await import("./mail-client/to-plugin")).switchMailClientToPlugin() },
  { builtin: "teams", plugin: "teams-ext", switch: async () => (await import("./teams/to-plugin")).switchTeamsToPlugin() },
  { builtin: "whatsapp", plugin: "whatsapp-ext", switch: async () => (await import("./connector-port")).switchConnectorToPlugin("whatsapp", { port: "whatsapp-ext", flow: "whatsapp.sync", minutes: stepMinutesOf("whatsapp") }) },
  { builtin: "signal", plugin: "signal-ext", switch: async () => (await import("./connector-port")).switchConnectorToPlugin("signal", { port: "signal-ext", flow: "signal.sync", minutes: stepMinutesOf("signal") }) },
  { builtin: "outlook-mail", plugin: "outlook-mail-ext", switch: async () => (await import("./connector-port")).switchConnectorToPlugin("outlook-mail", { port: "outlook-mail-ext", flow: "outlook-mail.sync", minutes: async () => (await import("@/lib/mail/store")).getMailSettings().syncMinutes }) },
  { builtin: "gmail", plugin: "gmail-ext", switch: async () => (await import("./connector-port")).switchConnectorToPlugin("gmail", { port: "gmail-ext", flow: "gmail.sync", minutes: async () => (await import("@/lib/mail/store")).getMailSettings().syncMinutes }) },
  { builtin: "imap-mail", plugin: "imap-mail-ext", switch: async () => (await import("./connector-port")).switchConnectorToPlugin("imap-mail", { port: "imap-mail-ext", flow: "imap-mail.sync", minutes: async () => (await import("@/lib/mail/store")).getMailSettings().syncMinutes }) },
  { builtin: "local-ai", plugin: "local-ai-ext", switch: async () => (await import("./local-ai/to-plugin")).switchLocalAiToPlugin() },
  { builtin: "google-calendar", plugin: "google-calendar-ext", switch: async () => (await import("./google-calendar/to-plugin")).switchGoogleCalendarToPlugin() },
  { builtin: "gitlab", plugin: "gitlab-ext", switch: async () => (await import("./gitlab/to-plugin")).switchGitlabToPlugin() },
  { builtin: "jira", plugin: "jira-ext", switch: async () => (await import("./jira/to-plugin")).switchJiraToPlugin() },
  { builtin: "jira-lage", plugin: "jira-lage-ext", switch: async () => (await import("./jira-lage/to-plugin")).switchJiraLageToPlugin() },
  { builtin: "keep", plugin: "keep-ext", switch: async () => (await import("./keep/to-plugin")).switchKeepToPlugin() },
  { builtin: "revolut", plugin: "revolut-ext", switch: async () => (await import("./revolut/to-plugin")).switchRevolutToPlugin() },
  { builtin: "google-drive", plugin: "google-drive-ext", switch: async () => (await import("./google-drive/to-plugin")).switchGoogleDriveToPlugin() },
  { builtin: "cases", plugin: "cases-ext", switch: async () => (await import("./cases/to-plugin")).switchCasesToPlugin() },
  { builtin: "questions", plugin: "questions-ext", switch: async () => (await import("./plain-port")).switchPlainToPlugin("questions", "questions-ext") },
  { builtin: "loops", plugin: "loops-ext", switch: async () => (await import("./loops/to-plugin")).switchLoopsToPlugin() },
  { builtin: "know", plugin: "know-ext", switch: async () => (await import("./connector-port")).switchConnectorToPlugin("know", { port: "know-ext", flow: "know.summarize", minutes: async () => 0 }) },
  { builtin: "auto-actions", plugin: "auto-actions-ext", switch: async () => (await import("./connector-port")).switchConnectorToPlugin("auto-actions", { port: "auto-actions-ext", flow: "autoactions.review", minutes: async () => (await import("@/lib/runs/store")).getBoardSettings().autoMinutes }) },
  { builtin: "finances", plugin: "finances-ext", switch: async () => (await import("./finances/to-plugin")).switchFinancesToPlugin() },
  { builtin: "documents", plugin: "documents-ext", switch: async () => (await import("./documents/to-plugin")).switchDocumentsToPlugin() },
  { builtin: "calendar", plugin: "calendar-ext", switch: async () => (await import("./calendar/to-plugin")).switchCalendarToPlugin() },
  { builtin: "knowledge", plugin: "knowledge-ext", switch: async () => (await import("./knowledge/to-plugin")).switchKnowledgeToPlugin() },
  // (People: its AI steps, the overview, the person's page, the widgets and the review sources are the port's; the people model — contacts, claims, links, circles, the graph — stays Zeff's, so the built-in stays on)
  { builtin: "people", plugin: "people-ext", switch: async () => {
      const r = await (await import("./connector-port")).switchConnectorToPlugin("people", { port: "people-ext", flow: "people.normalize", minutes: stepMinutesOf("peoplenorm"), keepBuiltin: true });
      // (and its screens: the overview and the person's page)
      await (await import("./people/to-plugin")).switchPeopleScreensToPlugin();
      return r;
    } },
  // (Code: the port's screens, settings and flows — the workers, runs, the work host, the logs and the live sessions stay the kernel's)
  { builtin: "work", plugin: "work-ext", switch: async () => (await import("./work/to-plugin")).switchWorkToPlugin() },
  // (Todos: the engine — the todos, their actions, the settle hooks — stays Zeff's, so the built-in stays on; the port is its screens: the Todos page, its panel, the recap, the tickets)
  { builtin: "todos", plugin: "todos-ext", switch: async () => (await import("./todos/to-plugin")).switchTodosToPlugin() },
  { builtin: "explorer", plugin: "explorer-ext", switch: async () => (await import("./explorer/to-plugin")).switchExplorerToPlugin() },
  // (Time tracking: the port's page is the report and its tabs; the bookings, jobs, projects, the schedule and the report rules stay the kernel's)
  { builtin: "zeiterfassung", plugin: "zeiterfassung-ext", switch: async () => (await import("./zeiterfassung/to-plugin")).switchZeiterfassungToPlugin() },
];

/** The port of a built-in, when there is one and it is in the plugins folder (installed from its repository). */
export async function portOf(builtin: string): Promise<Port | null> {
  const port = PORTS.find((p) => p.builtin === builtin);
  if (!port) return null;
  const { scanPlugins } = await import("@/lib/ext/registry");
  return scanPlugins().plugins.some((p) => p.id === port.plugin) ? port : null;
}

/** Built-ins whose switch needs you (a sign-in its service has to learn anew — Google Drive's address to come back to): only by your click. */
const BY_CLICK = new Set(["google-drive"]);
export const PORTS_SWITCH_ONCE = "plugins.switchedToPorts@1";

/**
 * Phase 5 (docs/kernel-and-os.md): every built-in of this account that is on, switched to its port — as *Switch to the plugin* on its card
 * does, the settings carried over — where the port is in the plugins folder and not on yet, but one that needs your click. One that fails
 * stays the built-in and is a problem (with why), the others go on. What was switched, what failed.
 */
export async function switchToPorts(): Promise<{ switched: string[]; failed: string[] }> {
  const { isInstalled } = await import("@/plugins/state");
  const reg = await import("@/lib/ext/registry");
  const there = new Set(reg.scanPlugins(true).plugins.map((p) => p.id));
  const switched: string[] = [];
  const failed: string[] = [];
  for (const port of PORTS) {
    if (BY_CLICK.has(port.builtin) || !there.has(port.plugin) || reg.getPlugin(port.plugin)?.enabled) continue;
    let on = false;
    try {
      on = isInstalled(port.builtin as never);
    } catch {
      continue;
    }
    if (!on) continue;
    try {
      await port.switch();
      await (await import("@/lib/ext/packages-sync")).rememberPort(port.plugin).catch(() => false);
      switched.push(port.builtin);
    } catch (e) {
      failed.push(port.builtin);
      const { recordProblem } = await import("@/kernel/problems");
      recordProblem({
        kind: "action",
        ref: `ports.switch:${port.builtin}`,
        title: `Switching ${port.builtin} to its plugin ${port.plugin}`,
        href: "/plugins",
        error: e instanceof Error ? e.message : String(e),
        detail: { stack: e instanceof Error ? e.stack : undefined, via: "the switch at start (plugins/ports.ts switchToPorts)", note: `PORTS "${port.builtin}" → its switch; the built-in stays on — Plugins → its card → Switch to the plugin tries again` },
      });
    }
  }
  return { switched, failed };
}
