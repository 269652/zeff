#!/usr/bin/env node
/**
 * docs/screenshots/ticket-workbench.png made anew: a disposable test server with the demo ticket (ticket-demo-seed.mts),
 * its page photographed in headless Chrome, the server stopped.
 *
 *   node e2e/ticket-demo.mjs [--keep]
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { startTestServer, stopTestServer } from "../scripts/test-server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const REPO = path.resolve(import.meta.dirname, "..");
const OUT = path.join(REPO, "docs", "screenshots", "ticket-workbench.png");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

// The "Claude CLI" of this server: only `claude mcp list`, so the tool lights have something true to say about the demo.
process.env.CLAUDE_CLI = path.join(import.meta.dirname, "ticket-demo-cli.mjs");

const server = await startTestServer({ seeds: ["e2e/ticket-demo-seed.mts"], ttlMs: 20 * 60_000, realAi: true });
let browser;
try {
  const { job, jobsDb } = JSON.parse(fs.readFileSync(path.join(server.dataDir, "ticket-demo.json"), "utf8"));
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const context = await browser.newContext({ viewport: { width: 1380, height: 900 }, deviceScaleFactor: 1.5, locale: "de-DE", colorScheme: "light" });
  const page = await context.newPage();
  page.setDefaultTimeout(8 * 60_000);
  await page.goto(`${server.url}/workspace/${jobsDb}?row=${job}`, { waitUntil: "domcontentloaded" });
  const bench = page.locator("[data-workbench]");
  await bench.waitFor();
  await page.getByRole("button", { name: /Check again|Erneut prüfen/ }).click();
  await page.getByText(/Tools ready|Werkzeuge bereit/).waitFor();
  await page.waitForTimeout(2500);
  // (from the page's title down, as one sees it — the app's bars left out)
  await page.addStyleTag({ content: "nextjs-portal { display: none !important }" });
  // (the row's panel scrolled to its top: its title, then the workbench — the panel's own bar left out)
  await bench.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) p.scrollTop = 0;
  });
  await page.waitForTimeout(500);
  const box = await bench.boundingBox();
  const titles = await page.getByText("Tab-Akkordeon Liste").or(page.locator('input[value="Tab-Akkordeon Liste"], textarea:text-is("Tab-Akkordeon Liste")')).all();
  const above = (await Promise.all(titles.map((t) => t.boundingBox()))).filter((r) => r && r.y < box.y && r.x >= box.x - 40);
  const x = Math.max(0, box.x - 20);
  const y = Math.max(0, (above.length ? Math.max(...above.map((r) => r.y)) : box.y) - 20);
  await page.screenshot({ path: OUT, clip: { x, y, width: Math.min(box.width + 40, 1380 - x), height: Math.min(660, 900 - y) } });
  console.log(`wrote ${OUT}`);
} finally {
  await browser?.close();
  if (process.argv.includes("--keep")) console.log(`server stays: ${server.url}`);
  else await stopTestServer(server.pid);
}
