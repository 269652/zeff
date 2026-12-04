#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- a plain node script */
// A screenshot of one page, for a QA worker's test run (job-shots.ts tells it to use this):
//   node scripts/job-shot.cjs <url> <out.png> [--width 390] [--height 900] [--wait 2000] [--full]
// Chrome without a window; self-signed certificates of local sites (DDEV) are accepted.
const path = require("node:path");
const { chromium } = require(path.join(__dirname, "..", "node_modules", "playwright-core"));

const [url, out, ...rest] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node job-shot.cjs <url> <out.png> [--width 390] [--height 900] [--wait 2000] [--full]");
  process.exit(2);
}
const opt = (name, def) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? Number(rest[i + 1]) : def;
};
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--ignore-certificate-errors"] });
  try {
    const page = await (await browser.newContext({ viewport: { width: opt("width", 1440), height: opt("height", 900) }, ignoreHTTPSErrors: true, locale: "de-DE" })).newPage();
    const res = await page.goto(url, { waitUntil: "load", timeout: 90000 });
    await page.waitForTimeout(opt("wait", 1500));
    await page.screenshot({ path: out, fullPage: rest.includes("--full") });
    console.log(`${res ? res.status() : "?"} ${url} → ${out}`);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(String(e && e.message ? e.message : e));
  process.exit(1);
});
