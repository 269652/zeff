#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- a plain node script */
// A screenshot of one page, for a QA worker's test run (job-shots.ts tells it to use this):
//   node scripts/job-shot.cjs <url> <out.png> [--width 390] [--height 900] [--wait 2000] [--full]
//                             [--el <selector>] [--click <selector>]… [--key <key>]…
// With ZEFF_BROWSER_CDP set (a test step's QA browser): a tab of that browser — the basic auths sent, the CMS signed in —, closed after;
// else a Chrome without a window. --el: only that element; --click: clicked first, in order (a tab, an accordion's summary …); --key: a
// key pressed after the clicks (ArrowRight, Tab …). Self-signed certificates of local sites (DDEV) are accepted.
const path = require("node:path");
const { chromium } = require(path.join(__dirname, "..", "node_modules", "playwright-core"));

const [url, out, ...rest] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node job-shot.cjs <url> <out.png> [--width 390] [--height 900] [--wait 2000] [--full] [--el <selector>] [--click <selector>]… [--key <key>]…");
  process.exit(2);
}
const opt = (name, def) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? Number(rest[i + 1]) : def;
};
const all = (name) => rest.flatMap((x, i) => (x === `--${name}` && rest[i + 1] !== undefined ? [rest[i + 1]] : []));
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const CDP = process.env.ZEFF_BROWSER_CDP;

(async () => {
  const viewport = { width: opt("width", 1440), height: opt("height", 900) };
  // (the QA browser: its own context, signed in — only a tab of it; else a browser of our own)
  const browser = CDP ? await chromium.connectOverCDP(CDP) : await chromium.launch({ executablePath: CHROME, headless: true, args: ["--ignore-certificate-errors"] });
  const page = CDP ? await browser.contexts()[0].newPage() : await (await browser.newContext({ viewport, ignoreHTTPSErrors: true, locale: "de-DE" })).newPage();
  try {
    if (CDP) await page.setViewportSize(viewport);
    const res = await page.goto(url, { waitUntil: "load", timeout: 90000 });
    await page.waitForTimeout(opt("wait", 1500));
    for (const sel of all("click")) {
      await page.locator(sel).first().click({ timeout: 10000 });
      await page.waitForTimeout(400);
    }
    for (const key of all("key")) {
      await page.keyboard.press(key);
      await page.waitForTimeout(200);
    }
    const el = all("el")[0];
    if (el) await page.locator(el).first().screenshot({ path: out, animations: "disabled" });
    else await page.screenshot({ path: out, fullPage: rest.includes("--full"), animations: "disabled" });
    console.log(`${res ? res.status() : "?"} ${url} → ${out}`);
  } finally {
    // (the QA browser stays — only our tab goes)
    if (CDP) await page.close().catch(() => undefined);
    else await browser.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error(String(e && e.message ? e.message : e));
  process.exit(1);
});
