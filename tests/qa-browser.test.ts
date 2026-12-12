import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setupTempData } from "./helpers";

setupTempData();
// The registrations the server brings at start (instrumentation imports plugins/contributions): a test brings them itself — the CMS sign-in forms live in the TYPO3 plugin.
before(async () => void (await import("@/plugins/contributions")));

// A TYPO3-like backend behind its basic auth ("ba"/"bp") and a website behind another ("fa"/"fp") — different hosts (127.0.0.1, localhost).
const FORM = (error = "") => `<!doctype html><title>TYPO3 Login</title><form id="typo3-login-form" method="post" action="/typo3/login">
  <input type="hidden" name="login_status"><input type="hidden" name="loginRefresh"><input type="hidden" id="t3-field-userident" name="userident">${error ? `<div id="t3-login-error">${error}</div>` : ""}
  <input type="text" id="t3-username" name="username"><input type="password" id="t3-password" name="p_field"><button type="submit" id="t3-login-submit">Login</button></form>
  <script>setTimeout(() => document.getElementById("typo3-login-form").addEventListener("submit", () => { document.getElementById("t3-field-userident").value = document.getElementById("t3-password").value; }), 2500);</script>`;
const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}`;
let back: http.Server;
let front: http.Server;
let backUrl = "";
let frontUrl = "";
let signIns = 0;
before(async () => {
  back = http.createServer((req, res) => {
    if (req.headers.authorization !== basic("ba", "bp")) return void res.writeHead(401, { "WWW-Authenticate": "Basic" }).end("401");
    const signed = /be_typo_user=ok/.test(req.headers.cookie ?? "");
    if (req.url === "/typo3/login" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const f = new URLSearchParams(body);
        signIns++;
        // (as TYPO3: the sign-in only with the cookie its login page set and a referrer — else refused, whatever the password)
        const real = /be_req=tok/.test(req.headers.cookie ?? "") && !!req.headers.referer;
        // (and, as TYPO3, the password from the hidden "userident" its script fills on submit — the visible field doesn't count)
        if (real && f.get("username") === "editor" && f.get("userident") === "right") res.writeHead(302, { "set-cookie": "be_typo_user=ok; Path=/", location: "/typo3/main" }).end();
        else res.writeHead(200, { "content-type": "text/html" }).end(FORM("Your login attempt did not succeed"));
      });
      return;
    }
    if (req.url?.startsWith("/typo3")) return void res.writeHead(200, { "content-type": "text/html", ...(signed ? {} : { "set-cookie": "be_req=tok; Path=/" }) }).end(signed ? "<!doctype html><title>Backend - TYPO3</title><h1>Dashboard</h1>" : FORM());
    res.writeHead(404).end();
  });
  front = http.createServer((req, res) => {
    if (req.headers.authorization !== basic("fa", "fp")) return void res.writeHead(401, { "WWW-Authenticate": "Basic" }).end("401");
    res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Website</title>");
  });
  await new Promise<void>((r) => back.listen(0, "127.0.0.1", () => r()));
  await new Promise<void>((r) => front.listen(0, "127.0.0.1", () => r()));
  backUrl = `http://127.0.0.1:${(back.address() as AddressInfo).port}`;
  frontUrl = `http://localhost:${(front.address() as AddressInfo).port}`;
});
after(async () => {
  const wb = await import("@/lib/web/warm-browser");
  for (const w of wb.warmBrowsers()) await wb.closeWarm(w.key);
  back.close();
  front.close();
});

test("the QA browser: Zeff signs it in; an agent connecting to it is signed in — no password, both basic auths sent; signed in once, kept", async () => {
  const { readyQaBrowser } = await import("../src/plugins/workspace/qa-browser");
  const access = { repoId: 1, envId: "test", url: frontUrl, user: "fa", password: "fp", backend: { url: `${backUrl}/typo3/`, user: "ba", password: "bp" } };
  const cms = { url: `${backUrl}/typo3/`, user: "editor", password: "right", kind: "TYPO3" };
  const qa = await readyQaBrowser(access, cms);
  assert.equal(qa.ok, true, qa.note);
  assert.ok(qa.cdp?.startsWith("http://127.0.0.1:"));
  // (the agent: its own Playwright, over CDP — never a password)
  const { chromium } = await import("playwright-core");
  const agent = await chromium.connectOverCDP(qa.cdp!);
  const tab = await agent.contexts()[0].newPage();
  await tab.goto(`${backUrl}/typo3/main`);
  assert.equal(await tab.title(), "Backend - TYPO3", "in the backend, signed in");
  await tab.goto(frontUrl);
  assert.equal(await tab.title(), "Website", "the website's own basic auth sent");
  await tab.close();
  await agent.close();
  // (the next task: still signed in — not signed in again)
  const n = signIns;
  const again = await readyQaBrowser(access, cms);
  assert.equal(again.ok, true, again.note);
  assert.equal(again.cdp, qa.cdp, "the same browser");
  assert.equal(signIns, n, "no new sign-in");
});

test("the QA browser with a wrong CMS login: refused — the card asks before an agent starts", async () => {
  const { readyQaBrowser } = await import("../src/plugins/workspace/qa-browser");
  const qa = await readyQaBrowser({ repoId: 2, envId: "test", url: frontUrl, user: "fa", password: "fp", backend: { url: `${backUrl}/typo3/`, user: "ba", password: "bp" } }, { url: `${backUrl}/typo3/`, user: "editor", password: "wrong", kind: "TYPO3" });
  assert.equal(qa.ok, false);
  assert.equal(qa.cmsRefused, true);
  assert.match(qa.note, /did not succeed/);
});
