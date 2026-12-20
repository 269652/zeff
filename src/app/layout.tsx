import { AgentInstructionsProvider } from "@/components/AgentInstructions";
import { LiveRefresh } from "@/components/LiveRefresh";
import { HashHighlight } from "@/components/HashHighlight";
import { AttentionBar } from "@/components/AttentionBar";
import { listAttention } from "@/lib/attention";
import { activityNewsIds } from "@/lib/todos/activity";
import { getWorkSettings } from "@/lib/work/store";
import { getTodoBadge, openTodoCounts } from "@/lib/todos/badge-store";
import { openProblemCount } from "@/lib/problems";
import { commsMode } from "@/lib/keep-awake";
import type { Metadata } from "next";
import { connection } from "next/server";
import { headers } from "next/headers";
import { prefixOf, PREFIX_ATTR, PREFIX_HEADER } from "@/lib/account-routes";
import { accountNavScript } from "@/lib/account-nav-script";
import { InlineScript } from "@/components/InlineScript";
import { focusScript } from "@/lib/focus-script";

import { modsForPage } from "@/lib/mods/page";
import localFont from "next/font/local";
import { SiteHeader, type MenuGroup, type MenuLink } from "@/components/SiteHeader";
import { BadgeLookProvider } from "@/components/BadgeLookProvider";
import { getBadgeLook } from "@/lib/badges/look-store";
import { PLUGINS, type PluginId } from "@/plugins/catalog";
import { settingsAreas, settingsSections } from "@/lib/settings-areas";
import { catalogText } from "@/plugins/catalog-text";
import { installedPlugins } from "@/plugins/state";
import { allApps, getMenuPrefs } from "@/plugins/tabs";
import { inOrder } from "@/lib/layout-shared";
import { tabsWithMenu } from "@/plugins/tab-menus";
import { currentAccount, isDemoAccount, listAccounts } from "@/db/accounts";

/** Settings in the menu: its overview, then the areas the Settings hub lists — named alike (lib/settings-areas.ts). */
const settingsGroup = (on: Set<PluginId>): MenuGroup => {
  const items: MenuLink[] = [
    { href: "/settings", label: t("Overview"), hint: t("Every settings area in one place") },
    ...settingsAreas(on)
      .filter((g) => g.menu)
      .flatMap((g) => g.areas.map((a) => ({ href: a.href, label: a.label, hint: a.what }))),
  ];
  return { id: "settings", name: t("Settings"), items };
};
/** The settings pages' sections, for the search (each with its page's name). */
const searchSections = (on: Set<PluginId>) => settingsSections(on).map((a) => ({ href: a.href, label: a.label, hint: a.what }));
/** The installed plugins' menu entries: each plugin's pages and its settings page, under its name (its apps are under "Apps"). */
const pluginGroups = (on: Set<PluginId>, settings: MenuGroup, apps: ReturnType<typeof allApps>, order: string[]): MenuGroup[] => {
  const settingsHrefs = new Set(settings.items.map((i) => i.href));
  const appHrefs = new Set(apps.map((a) => a.href));
  // Zeiterfassung's pages (Jobs, Projects …) first, then connectors and time-sheet systems, the applications' pages (Repos) after.
  const rank = { connector: 1, timesheet: 2, ai: 3, app: 4, system: 5, language: 6 } as const;
  const seen = new Set<string>();
  // Language bundles aren't menu entries: the language is chosen in Settings.
  const groups = PLUGINS.filter((p) => on.has(p.id) && p.category !== "language")
    .sort((a, b) => (a.id === "zeiterfassung" ? 0 : rank[a.category]) - (b.id === "zeiterfassung" ? 0 : rank[b.category]))
    .map((p) => {
      const nav = (p.nav ?? []).filter((n) => !appHrefs.has(n.href)).map((n) => ({ ...n, label: catalogText(t, n.label), hint: catalogText(t, n.hint) }));
      // (the settings pages are under Settings — settingsGroup)
      const items = inOrder(nav.filter((n) => !seen.has(n.href) && !settingsHrefs.has(n.href)), (n) => n.href, order);
      for (const n of items) seen.add(n.href);
      return { id: p.id, name: catalogText(t, p.name), items };
    })
    .filter((g) => g.items.length);
  // In the order you put them in (Menu → Anpassen).
  return inOrder(groups, (g) => `group:${g.id}`, order);
};
/** The header's tabs — those whose plugin gives a dropdown (Kanban's boards) as split buttons. */
const headerTabs = (apps: ReturnType<typeof allApps>) => {
  const withMenu = tabsWithMenu();
  // (A tab whose screens are now a Workspace page — Todos, Code — stays lit on that page, as it was on its old address.)
  const appPage: Record<string, number | null> = { "/todos": todosApp(), "/work": workCodePage(), "/": reportPageKnown(), "/month": reportPageKnown() };
  return apps.filter((a) => a.place === "header").map((tab) => {
    const page = appPage[tab.href];
    const also = page ? [...(tab.also ?? []), `/workspace/${page}`] : tab.also;
    return { href: tab.href, label: tab.label, short: tab.short, also, menu: withMenu.has(tab.href) };
  });
};
/** The pages the setup assistant leads to: its steps, the plugins' settings, sign-ins, syncs, accounts. */
const setupPages = () => ["/setup", "/settings/connections", "/plugins", "/accounts", "/preferences", ...PLUGINS.flatMap((p) => (p.settings ? [p.settings.href.split(/[?#]/)[0]] : []))];
/** The account you're in and the others — only with the Accounts plugin. */
const headerAccount = (on: Set<PluginId>) => {
  if (!on.has("accounts")) return undefined;
  const chip = (a: { id: string; name: string; color: string; host?: string; slug?: string }) => ({ id: a.id, name: a.name, color: a.color, prefix: prefixOf(a), ...(a.host ? { host: a.host } : {}) });
  return { current: chip(currentAccount()), list: listAccounts().map(chip) };
};
import { Toaster } from "@/components/Toaster";
import { StalePageGuard } from "@/components/StalePageGuard";
import { UsageBeacon } from "@/components/UsageBeacon";
import { PageHints } from "@/components/PageHints";
import { recordingOn } from "@/lib/usage";
import { FlowAsks } from "@/plugins/workspace/ui/flow-asks";
import { LockWatcher } from "@/components/LockWatcher";
import { lockEnabled } from "@/lib/lock/shared";
import { SetupGate } from "@/components/SetupGate";
import { DemoBar } from "@/components/DemoBar";
import { SafeModeBar } from "@/components/SafeModeBar";
import { getAppSettings } from "@/lib/ai";
import { MainArea } from "@/components/MainArea";
import { PluginFlagsProvider } from "@/components/PluginFlags";
import { googleGrants } from "@/lib/google/grants";
import { getTodoDisplayOff } from "@/lib/todo-display-store";
import { PeopleProvider } from "@/plugins/people/PersonMention";
import { I18nProvider } from "@/components/I18nProvider";
import { shownHeaderItems } from "@/os/header-items";
import { shownBars } from "@/os/bars";
import { AppBars } from "@/components/AppBars";
import { applyLanguage, t } from "@/lib/i18n/server";
import "./globals.css";
import { todosApp } from "@/plugins/workspace/todos-app";
import { workCodePage } from "@/plugins/work/to-plugin";
import { reportPageKnown } from "@/plugins/zeiterfassung/to-plugin";

// The fonts are files of the repository (Geist, SIL Open Font License): Zeff builds and runs without a connection.
const geistSans = localFont({ src: "./fonts/Geist-latin.woff2", variable: "--font-geist-sans", weight: "100 900", fallback: ["system-ui", "Arial"] });
const geistMono = localFont({ src: "./fonts/GeistMono-latin.woff2", variable: "--font-geist-mono", weight: "100 900", fallback: ["ui-monospace", "Consolas"] });

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: { default: "Zeff", template: "%s · Zeff" },
    description: t("Zeff — hourly time reports for jobs, with an MCP server for agents."),
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Every page is the account of its route or host (src/db/accounts.ts, the proxy's header): rendered per request, never prerendered
  // or kept for one account and served to the other.
  await connection();
  // Not set up yet (a new Zeff, a new account): a bare header, and the way into the setup assistant.
  const setupPending = !getAppSettings().setupDoneAt;
  // The account's language (Settings): the page's, and the browser's for its own components.
  const lang = applyLanguage();
  const on = installedPlugins();
  // These independent reads otherwise form a small request-time waterfall.
  const [attention, requestHeaders, pluginStrings, peopleIndex, personHrefs] = await Promise.all([
    setupPending ? Promise.resolve([]) : Promise.all([listAttention(), import("@/os/notifications").then((m) => m.osAttention())]).then(([own, os]) => [...own, ...os]),
    headers(),
    import("@/lib/i18n/plugin-strings"),
    on.has("people") ? import("@/plugins/people/store").then((m) => m.peopleIndex()) : Promise.resolve([]),
    on.has("people") && on.has("workspace") ? import("@/plugins/workspace/people-database").then((m) => m.personHrefs()) : Promise.resolve({}),
  ]);
  // The account's route ("/privat", "" for the first account — the proxy's header): the browser keeps it (account-nav-script).
  const prefix = requestHeaders.get(PREFIX_HEADER) ?? "";
  // The mods that are on (docs/mods.md): loaded on the server (again when one changed), and what the page brings of them.
  const mods = modsForPage();
  // The plugins' own texts in this language (contributes.locales): a script of their own, cached for good (its address has their version).
  const stringsVersion = lang === "en" ? "" : pluginStrings.pluginStringsVersion(lang);
  const menu = getMenuPrefs();
  const apps = allApps(on, menu);
  const settings = settingsGroup(on);
  const sections = searchSections(on);
  return (
    <html
      lang={lang}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      {...(prefix ? { [PREFIX_ATTR]: prefix } : {})}
      // (data-focus is set by the head's script before the body is drawn — focus-script.ts — not by React)
      suppressHydrationWarning
    >
      <head>
        {/* Full screen (?focus=1, or kept in this browser) before the first paint: no Workspace sidebar drawn and taken away after. */}
        <InlineScript html={focusScript()} />
        {prefix && <InlineScript html={accountNavScript(prefix)} />}
        {/* eslint-disable-next-line @next/next/no-sync-scripts -- the texts must be there before React draws the page (else it shows English first) */}
        {stringsVersion && <script src={`/api/i18n/${lang}?v=${stringsVersion}`} />}
        {/* The mods that are on (lib/mods): their browser parts, before React starts — and their styles. */}
        {mods.script && <InlineScript html={mods.script} />}
        {mods.css && <style data-zeff-mods="" dangerouslySetInnerHTML={{ __html: mods.css }} />}
      </head>
      {/* An app shell: the window is the page — the body never scrolls; the content does, in itself. */}
      <body className="flex h-screen h-dvh flex-col overflow-hidden" suppressHydrationWarning>
        <I18nProvider lang={lang}>
          {/* The small marks' look (Settings → Badges): the header's dots, the Todos page's unseen activity. */}
          <BadgeLookProvider look={getBadgeLook()}>
          {/* The first stop of the keyboard: past the header to the page itself (WCAG 2.4.1). */}
          <a href="#main" className="skip-link">
            {t("Skip to the content")}
          </a>
          <SiteHeader
            openTodos={openTodoCounts()}
            activityIds={activityNewsIds()}
            todoBadge={getTodoBadge()}
            waiting={attention.flatMap((a) => (a.kind === "question" && a.href?.startsWith("/work") ? [{ href: "/work", title: a.title }] : []))}
            apps={apps.map((a) => ({ href: a.href, label: a.label, hint: a.hint, place: a.place }))}
            pluginGroups={pluginGroups(on, settings, apps, menu.order)}
            settingsGroup={settings}
            settingsSections={sections}
            hidden={menu.hidden}
            order={menu.order}
            tabs={headerTabs(apps)}
            account={headerAccount(on)}
            bare={setupPending}
            backupMenu={on.has("backup")}
            problems={setupPending ? 0 : openProblemCount()}
            notifications={attention}
            commsMode={setupPending ? undefined : { on: commsMode().on }}
            headerItems={setupPending ? [] : await shownHeaderItems()}
          />
          {isDemoAccount() && <DemoBar />}
          <SafeModeBar />
          {!setupPending && <AttentionBar items={attention} />}
          {!setupPending && <AppBars bars={await shownBars()} />}
          <MainArea>
            <PluginFlagsProvider installed={[...on]} off={getTodoDisplayOff()} grants={setupPending ? [] : googleGrants()}>
              <AgentInstructionsProvider templates={getWorkSettings().agentInstructions}>
                <SetupGate pending={setupPending} allowed={setupPages()} account={on.has("accounts") ? currentAccount().name : undefined}>
                  {/* People named in texts (todos) as links with hover cards — with the People plugin. */}
                  <PeopleProvider index={peopleIndex} hrefs={personHrefs}>
                    {children}
                  </PeopleProvider>
                </SetupGate>
              </AgentInstructionsProvider>
            </PluginFlagsProvider>
          </MainArea>
          <LiveRefresh />
          <LockWatcher enabled={lockEnabled()} />
          <HashHighlight />
          <Toaster />
          <StalePageGuard />
          {/* Which page is open, and for how long (lib/usage — names and counts only; Privacy has the switch): not there when it is off. */}
          {!setupPending && recordingOn() && <UsageBeacon />}
          {/* What flows left for you on this page (lib/hints): a short note in the corner until you close it. */}
          {!setupPending && on.has("workspace") && <PageHints />}
          {/* What flows ask you (a check-in, an approval): a card on every page. */}
          {!setupPending && on.has("workspace") && <FlowAsks />}
          {/* A newer version of a plugin in its repository: the note with Update / Later (and the merge when both sides changed). */}
          </BadgeLookProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
