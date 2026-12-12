#!/usr/bin/env node
/**
 * Screenshots of the docs (docs/extensions/img) made anew from made-up data (docs-demo-seed.mts): a disposable test server
 * cut off from this computer's own data, each page photographed in headless Chrome, the server stopped. A page that shows anything of
 * this computer or a real company is not written.
 *
 *   node e2e/docs-shots.mjs [--only jira-overview,news-overview] [--out <folder>] [--keep]
 *   node e2e/docs-shots.mjs --reuse <url> <data folder> …        again, against a server kept with --keep
 *   node e2e/docs-shots.mjs --todos                               the README's todo list (docs/screenshots/todos.png)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { startTestServer, stopTestServer } from "../scripts/test-server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const REPO = path.resolve(import.meta.dirname, "..");
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const TODOS = process.argv.includes("--todos");
const OUT = path.resolve(arg("--out") ?? path.join(REPO, "docs", TODOS ? "screenshots" : path.join("extensions", "img")));
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

/** name → where (`d` is what the seed wrote), and what to do before the picture. */
const SHOTS = {
  "jira-overview": { url: () => "/jira", wait: 9000 },
  "jira-lage-overview": { url: (d) => `/workspace/${d.jiraBoard}` },
  "gitlab-overview": { url: () => "/gitlab" },
  "teams-overview": { url: () => "/mail?folder=Teams" , tab: "Teams" },
  "signal-overview": { url: () => "/mail", tab: "Signal" },
  "news-overview": { url: (d) => `/workspace/${d.news}`, wait: 6000 },
  "documents-overview": { url: () => "/documents" },
  "timeline-overview": { url: () => "/timeline" },
  "correlations-overview": { url: () => "/correlations" },
  "cases-overview": { url: (d) => `/workspace/${d.cases}`, wait: 5000 },
  "revolut-import": { url: (d) => `/workspace/${d.cases}`, wait: 5000 },
  "finances-overview": { url: (d) => `/workspace/${d.finances}`, wait: 5000 },
  "time-tracking-week": { url: () => "/" },
  "time-tracking-month": { url: () => "/month" },
  "time-tracking-jobs": { url: () => "/jobs" },
  "time-tracking-analysis": { url: () => "/analysis" },
  "time-tracking-feierabend": { url: () => "/feierabend" },
  "outlook-calendar": { url: () => "/calendar" },
  "work-overview": { url: () => "/work" },
  "work-repos": { url: () => "/repos" },
  "todos-tickets": { url: () => "/todos?part=tickets", wait: 7000 },
  "keep-overview": { url: () => "/workspace/settings" },
  // (last: a second account changes every page after it)
  "accounts-overview": {
    url: () => "/accounts",
    before: async (page) => {
      await page.getByRole("button", { name: "Install" }).click();
      await page.getByRole("textbox").last().fill("Work");
      await page.getByRole("button", { name: /Create|Add/ }).last().click();
      await page.waitForTimeout(6000);
      await page.goto(new URL("/accounts", page.url()).href);
    },
  },
};

/** The README's: the todo list with one todo's context open, as a list. */
const TODO_SHOTS = {
  todos: {
    url: () => "/todos",
    store: { "zeff-context-view": "list" },
    before: async (page) => {
      await page.getByRole("button", { name: /Context \(\d/ }).first().click();
      await page.waitForTimeout(1500);
      await page.mouse.move(5, 890);
    },
  },
};

/**
 * Nothing of this computer or of a real company may be in a picture. Your own words to look for — names, employers, customers —
 * go in DOCS_SHOTS_PRIVATE (a regular expression), never into this file.
 */
const PRIVATE = new RegExp([os.userInfo().username, "[A-Z]:\\\\Users", process.env.DOCS_SHOTS_PRIVATE].filter(Boolean).join("|"), "i");

const only = arg("--only")?.split(",");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-docs-home-"));
// The server sees no AI sessions, plugins or packages of this computer, and no Jira. (The home folder stays: Turbopack builds from it.)
const clean = {
  CLAUDE_CONFIG_DIR: path.join(home, "claude"),
  CODEX_HOME: path.join(home, "codex"),
  ZEFF_PLUGINS_DIR: path.join(home, "plugins"),
  ZEFF_PACKAGES_FILE: path.join(home, "packages.json"),
  ZEFF_JIRA_OFF: "1",
  JIRA_MCP_COMMAND: "jira-mcp-demo",
  JIRA_BASE_URL: "https://jira.example.com",
};
const mine = Object.fromEntries(Object.keys(clean).map((k) => [k, process.env[k]]));
Object.assign(process.env, clean);
const reuse = process.argv.indexOf("--reuse");
const server = reuse > 0 ? { url: process.argv[reuse + 1], dataDir: process.argv[reuse + 2] } : await startTestServer({ seeds: [TODOS ? "e2e/todos-demo-seed.mts" : "e2e/docs-demo-seed.mts"], ttlMs: 40 * 60_000 });
for (const [k, v] of Object.entries(mine)) v === undefined ? delete process.env[k] : (process.env[k] = v);

let browser;
const problems = [];
try {
  const data = JSON.parse(fs.readFileSync(path.join(server.dataDir, "docs-demo.json"), "utf8"));
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-GB", colorScheme: "light" });
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, shot] of Object.entries(TODOS ? TODO_SHOTS : SHOTS)) {
    if (only && !only.includes(name)) continue;
    // (a tab of its own each time, and again when the page reloads itself: the dev server compiles late and refreshes)
    for (let attempt = 1; attempt <= 3; attempt++) {
      const page = await context.newPage();
      page.setDefaultTimeout(4 * 60_000);
      if (shot.store) await page.addInitScript((kept) => Object.entries(kept).forEach(([k, v]) => localStorage.setItem(k, v)), shot.store);
      try {
        const res = await page.goto(`${server.url}${shot.url(data)}`, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
        if (shot.tab) await page.getByText(new RegExp(`^${shot.tab}( ?\\d+)?$`)).first().click({ timeout: 15_000 });
        // (views ask their data after the page is there: wait until no spinner says "Loading" — twice, a view can start another)
        const loaded = () => page.waitForFunction(() => !/\bloading\b/i.test(document.body.innerText), null, { timeout: 3 * 60_000 }).catch(() => {});
        await loaded();
        await page.waitForTimeout(shot.wait ?? 3000);
        await loaded();
        if (shot.before) await shot.before(page);
        await page.addStyleTag({ content: "nextjs-portal { display: none !important }" });
        // (the test server's own data folder reads like an installed Zeff's)
        await page.evaluate((dir) => {
          const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue.includes(dir)) n.nodeValue = n.nodeValue.replaceAll(dir, "C:\\Zeff\\data");
        }, server.dataDir);
        const text = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll("input,textarea")].map((e) => `${e.value} ${e.placeholder}`)].join(" "));
        const hit = text.match(PRIVATE);
        if (hit) {
          problems.push(`${name}: not written, the page shows "${text.slice(Math.max(0, hit.index - 60), hit.index + 60).replace(/\s+/g, " ")}"`);
          break;
        }
        await page.screenshot({ path: path.join(OUT, `${name}.png`) });
        console.log(`wrote ${name} (${res?.status()}) ${new URL(page.url()).pathname}`);
        break;
      } catch (e) {
        if (attempt === 3) problems.push(`${name}: ${e.message.split("\n")[0]}`);
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser?.close();
  if (reuse > 0) console.log("server left as it was");
  else if (process.argv.includes("--keep")) console.log(`server stays: ${server.url} (data ${server.dataDir})`);
  else {
    await stopTestServer(server.pid);
    fs.rmSync(home, { recursive: true, force: true });
  }
}
if (problems.length) console.log(`problems:\n${problems.join("\n")}`);
