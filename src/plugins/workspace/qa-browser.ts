import { t } from "@/lib/i18n/server";
import { toolNamesLine, workerServerKey } from "@/lib/ext/work";

/** The QA browser's MCP server for the workers, when a plugin that is on gives one ("browser"). */
const browserServer = () => workerServerKey("browser");

/**
 * The QA browser of a project's test system: a hidden Chrome kept running (lib/web/warm-browser.ts) that Zeff signs in itself — the HTTP basic
 * auths in front of the website and the backend sent with every request, the CMS backend signed in with its fields (lib/sign-in-forms.ts),
 * as "Test login" does. An agent of a test step takes it over (ZEFF_BROWSER_CDP): signed in already, it never signs in or holds a password.
 * Server only.
 */

export type QaAccess = {
  repoId: number;
  envId: string;
  url: string;
  user: string | null;
  password: string | null;
  backend?: { url: string; user: string | null; password: string | null } | null;
};
export type QaCms = { url: string; user: string; password: string | null; kind?: string | null } | null;
export type QaBrowser = { ok: boolean; cdp: string | null; note: string; /** The CMS refused its login (or none is kept): the card asks for it. */ cmsRefused?: boolean };

const keyOf = (a: QaAccess, account: string) => `qa-${account}-${a.repoId}-${a.envId}`.toLowerCase();

/** (tests: their own browser) */
let deps: { launchChannel?: string } | null = null;
export function useQaDeps(d: { launchChannel?: string } | null): void {
  deps = d;
}

/**
 * The QA browser ready for a task: running, the basic auths set, the CMS signed in (looked at — signed in again when its session ran out).
 * Its tabs from the last task closed.
 */
export async function readyQaBrowser(a: QaAccess, cms: QaCms, /** The browser's key — a QA worker's place (qa-workers.ts placeKey); none: the environment's own. */ browserKey?: string): Promise<QaBrowser> {
  // (one at a time per browser: two at once would close each other's tabs and cut each other's sign-in off — on globalThis, the bundles share it)
  const { currentAccountId } = await import("@/db/accounts");
  const chains = ((globalThis as { __zeffQaReady?: Map<string, Promise<unknown>> }).__zeffQaReady ??= new Map());
  const key = browserKey ?? keyOf(a, currentAccountId());
  const before = chains.get(key) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(() => readyOnce(a, cms, key));
  chains.set(key, mine);
  try {
    return await mine;
  } finally {
    if (chains.get(key) === mine) chains.delete(key);
  }
}

async function readyOnce(a: QaAccess, cms: QaCms, key: string): Promise<QaBrowser> {
  const wb = await import("@/lib/web/warm-browser");
  // (the kinds of backend the plugins bring: their sign-in fields)  if (deps) wb.useWarmDeps(deps.launchChannel ? { channel: deps.launchChannel } : {});
  let warm;
  try {
    warm = await wb.warmBrowser(key);
  } catch (e) {
    return { ok: false, cdp: null, note: t("The QA browser couldn't start: {why}", { why: e instanceof Error ? e.message.split("\n")[0] : String(e) }) };
  }
  wb.setWarmAuth(key, a.url, a.user, a.password);
  if (a.backend?.url) wb.setWarmAuth(key, a.backend.url, a.backend.user, a.backend.password);
  await wb.tidyWarm(key);
  if (!cms) return { ok: true, cdp: warm.cdp, note: t("QA browser ready (no CMS login kept).") };
  if (!cms.password) return { ok: false, cdp: warm.cdp, cmsRefused: true, note: t("No password kept for the CMS login “{user}”.", { user: cms.user }) };
  const { signInOnPage } = await import("./login-check");
  const login = { user: cms.user, password: cms.password };
  let r = await signInOnPage(warm.home, cms.url, login, cms.kind ?? null, { signedInIfNoForm: true });
  // (not turned down but not got either — a navigation cut off, a timeout: tried again in a fresh tab, not asked for as a wrong login)
  for (let i = 0; !r.ok && !r.refused && i < 2; i++) {
    const tab = await warm.context.newPage();
    try {
      r = await signInOnPage(tab, cms.url, login, cms.kind ?? null, { signedInIfNoForm: true });
    } finally {
      await tab.close().catch(() => undefined);
    }
  }
  if (r.ok) return { ok: true, cdp: warm.cdp, note: r.note };
  return r.refused ? { ok: false, cdp: warm.cdp, cmsRefused: true, note: r.note } : { ok: false, cdp: warm.cdp, note: t("The CMS's sign-in page couldn't be got: {why}", { why: r.note }) };
}

/**
 * What an agent is told about the QA browser it takes over. A plugin's MCP server for it ("browser", e.g. the Browser MCP plugin) given to
 * the workers: its tools instead of Playwright scripts the agent writes (`browser`: its name for the worker; undefined: none).
 */
export function qaBrowserLines(cdp: string, cms: QaCms, browser: string | undefined = browserServer()): string[] {
  const signedIn = cms ? ["Melde dich NICHT selbst an und gib nirgends Basic Auth an — beides ist schon da. Landest du doch auf der Anmeldemaske, schreib „Zugang falsch: backend <Adresse>“ (siehe unten) — Zeff meldet den Browser neu an und schickt dir eine Nachricht, dann machst du weiter."] : [];
  if (browser)
    return [
      `### Der QA-Browser — schon angemeldet, mit den Werkzeugen von ${browser}`,
      `Zeff hält für dich einen Chrome offen, der ${cms ? `im CMS-Backend (${cms.url}) als „${cms.user}“ angemeldet ist und ` : ""}die HTTP Basic Auth von Website und Backend selbst mitschickt. Du bedienst ihn mit den Werkzeugen von ${browser} — schreib KEINE eigenen Playwright- oder Browser-Skripte:`,
      "- `browser_open` (Adresse oder Pfad auf dem Testsystem) — öffnen; gibt Status, Titel, Überschriften",
      "- `browser_text`, `browser_find` — den Text lesen, nach etwas suchen",
      "- `browser_click`, `browser_fill`, `browser_select`, `browser_press` — bedienen (Selector oder sichtbarer Text)",
      "- `browser_options`, `browser_links` — welche Auswahlen und Links es gibt",
      "- `browser_screenshot` — Screenshots (siehe unten); `browser_eval` nur für das, was die anderen nicht können",
      toolNamesLine(browser, ["browser_open", "browser_text", "browser_find", "browser_click", "browser_fill", "browser_select", "browser_press", "browser_options", "browser_links", "browser_screenshot", "browser_eval"]),
      "Der Tab bleibt zwischen den Aufrufen offen: ein Klick wirkt auf die zuletzt geöffnete Seite.",
      ...signedIn,
      "E2E-Tests der Codebase starten ihre eigenen Browser — für sie gelten die Basic-Auth-Variablen (ZEFF_TEST_* / ZEFF_BACKEND_*).",
    ];
  return [
    "### Der QA-Browser — schon angemeldet",
    `Zeff hält für dich einen Chrome offen, der ${cms ? `im CMS-Backend (${cms.url}) als „${cms.user}“ angemeldet ist und ` : ""}die HTTP Basic Auth von Website und Backend selbst mitschickt. Nimm IHN — nicht einen eigenen Browser:`,
    "```js",
    "const { chromium } = require('playwright'); // oder 'playwright-core'",
    "const browser = await chromium.connectOverCDP(process.env.ZEFF_BROWSER_CDP);",
    "const page = await browser.contexts()[0].newPage(); // dein eigener Tab — angemeldet, mit Basic Auth",
    "// … prüfen, Screenshots …",
    "await page.close(); // nur deinen Tab schließen — NIE browser.close() oder den Kontext",
    "```",
    `(ZEFF_BROWSER_CDP ist in deinen Befehlen gesetzt: ${cdp})`,
    "Öffne Seiten mit `waitUntil: 'domcontentloaded'` (nicht 'load' — manche Seiten laden nie fertig) und leg Dateien in deinen Arbeitsordner, nicht nach /tmp (Bash und Node meinen unter Windows verschiedene Ordner damit).",
    ...signedIn,
    "E2E-Tests der Codebase starten ihre eigenen Browser — für sie gelten die Basic-Auth-Variablen (ZEFF_TEST_* / ZEFF_BACKEND_*).",
  ];
}
