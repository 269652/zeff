import assert from "node:assert/strict";
import { fork } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The GitLab plugin's driver (zeff-plugins: plugins/gitlab-ext, lambdas/gitlab.driver) run as Zeff runs it (driver-runner.mjs) against a
 * Chrome stand-in: its tools go through the open GitLab tab over that tab's own socket — no waiting while another GitLab run (a sync) holds
 * the GitLab lock, Chrome not attached as a whole. GitLab's API is answered inside the tab.
 */
const PLUGINS = process.env.ZEFF_PLUGINS_REPO ?? path.join(process.cwd(), "..", "zeff-plugins");
const DRIVER = path.join(PLUGINS, "plugins", "gitlab-ext", "lambdas", "gitlab.driver");
const have = fs.existsSync(path.join(DRIVER, "index.mjs")) && /evaluateInTab/.test(fs.readFileSync(path.join(DRIVER, "driver.mjs"), "utf8"));

/** A Chrome with one GitLab tab, whose fetch answers like GitLab's API (`api(method, path, body)`); what was asked is kept. */
async function fakeChrome(tabUrl: string, api: (method: string, p: string, body?: any) => { status: number; body: unknown }, { closed = false } = {}) {
  const require = createRequire(import.meta.url);
  const { wsServer } = require("playwright-core/lib/utilsBundle");
  const server = http.createServer();
  const wss = new wsServer({ server });
  const port: number = await new Promise((res) => server.listen(0, "127.0.0.1", () => res((server.address() as any).port)));
  const asked: string[] = [];
  const ws = `ws://127.0.0.1:${port}/devtools/page/T1`;
  server.on("request", (req, res) => {
    asked.push(`http ${req.url}`);
    // (closed: no GitLab tab open — until one is opened by /json/new)
    if (req.url === "/json/list") return res.end(JSON.stringify(closed ? [] : [{ id: "T1", type: "page", url: tabUrl, webSocketDebuggerUrl: ws }]));
    if (req.method === "PUT" && req.url?.startsWith("/json/new?")) {
      closed = false;
      return res.end(JSON.stringify({ id: "T1", type: "page", url: tabUrl, webSocketDebuggerUrl: ws }));
    }
    res.statusCode = 404;
    res.end();
  });
  const fetch = async (p: string, init: any = {}) => {
    const method = init.method ?? "GET";
    asked.push(`${method} ${p}`);
    const r = api(method, p, init.body ? JSON.parse(init.body) : undefined);
    return { ok: r.status < 400, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
  };
  const document = { readyState: "complete", querySelector: () => ({ getAttribute: () => "csrf-1" }) };
  wss.on("connection", (sock: any) =>
    sock.on("message", async (data: any) => {
      const msg = JSON.parse(String(data));
      if (msg.method !== "Runtime.evaluate") return;
      try {
        const value = await vm.runInNewContext(msg.params.expression, { location: { href: tabUrl }, fetch, document, encodeURIComponent, JSON });
        sock.send(JSON.stringify({ id: msg.id, result: { result: { type: "object", value } } }));
      } catch (e: any) {
        sock.send(JSON.stringify({ id: msg.id, result: { result: {}, exceptionDetails: { text: "Uncaught", exception: { description: String(e?.message ?? e) } } } }));
      }
    }),
  );
  return { cdp: `http://127.0.0.1:${port}`, port, asked, close: () => new Promise<void>((res) => {
      for (const c of wss.clients) c.terminate();
      wss.close();
      server.closeAllConnections();
      server.close(() => res());
    }) };
}

/** One driver tool run the way Zeff runs a driver lambda (its own process, driver-runner.mjs) — its answer, and how its process ended. */
function runTool(cdp: string, tool: string, args: unknown): Promise<{ ok: boolean; result?: any; error?: string; ms: number; exit: number | null }> {
  const runner = path.join(process.cwd(), "src", "plugins", "workspace", "lambdas", "driver-runner.mjs");
  const child = fork(runner, [], { cwd: DRIVER, execArgv: [], env: { ...process.env, GITLAB_CDP_ENDPOINT: cdp, CHRONO_CDP_ENDPOINT: cdp }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (child.kill(), reject(new Error("the driver didn't answer in 60 s"))), 60000);
    let done: any = null;
    child.on("message", (m: any) => m.type === "done" && (done = m));
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (done) resolve({ ...done, exit: code });
      else reject(new Error(`the driver ended (${code}) without an answer`));
    });
    child.on("error", reject);
    child.send({ type: "job", dir: DRIVER, name: "gitlab.driver", event: { tool, args }, secrets: {}, timeoutMs: 60000, language: "en", cdp, commands: {}, chromeHelper: pathToFileURL(path.join(process.cwd(), "scripts", "chrome-cdp.mjs")).href });
  });
}

test("Open MR goes through the open GitLab tab at once — even while a sync holds the GitLab lock; a sign-in asked for is said", { skip: !have && "no zeff-plugins with the in-tab GitLab driver beside this checkout" }, async () => {
  const base = "https://git.example.com";
  const chrome = await fakeChrome(`${base}/group/app/-/merge_requests`, (method, p, body) => {
    if (method === "POST" && p.endsWith("/merge_requests")) return { status: 201, body: { web_url: `${base}/group/app/-/merge_requests/7`, iid: 7, title: body.title } };
    if (p.includes("/merge_requests?state=opened")) return { status: 200, body: [] };
    if (p.includes("/repository/branches/")) return { status: 200, body: { name: "x" } };
    if (/\/projects\/group%2Fapp$/.test(p)) return { status: 200, body: { path_with_namespace: "group/app" } };
    return { status: 404, body: {} };
  });
  // A sync running meanwhile: it holds the GitLab lock (as the long way takes it) — this Chrome's own lock file, not the real one's.
  const lock = path.join(os.tmpdir(), `zeff-gitlab-${chrome.port}-mcp.lock`);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, tool: "gitlab_items", at: Date.now() }));
  try {
    const args = { baseUrl: base, project: "group/app", sourceBranch: "feature/x", targetBranch: "main", title: "Feature X", description: "what it does" };
    const t0 = Date.now();
    const r = await runTool(chrome.cdp, "gitlab_open_mr", args);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.result, { url: `${base}/group/app/-/merge_requests/7`, iid: 7 });
    assert.equal(r.exit, 0, "its process ends cleanly (not Node's assertion on Windows: a connection left open beside the tab's socket)");
    assert.ok(Date.now() - t0 < 15000, `answered without waiting for the lock (${Date.now() - t0} ms)`);
    assert.ok(chrome.asked.includes("POST /api/v4/projects/group%2Fapp/merge_requests"), "the merge request created through the API, in the tab");
    assert.ok(!chrome.asked.some((a) => a.startsWith("http /json/version")), "Chrome not attached as a whole (Playwright asks /json/version)");

    // The tab's session expired: GitLab answers 401 — the person is told to sign in, nothing created.
    const expired = await fakeChrome(`${base}/`, () => ({ status: 401, body: {} }));
    try {
      const r2 = await runTool(expired.cdp, "gitlab_mr", { baseUrl: base, project: "group/app", iid: 7 });
      assert.equal(r2.ok, false);
      assert.match(String(r2.error), /Sign in to git\.example\.com/);
    } finally {
      await expired.close();
    }
  } finally {
    fs.rmSync(lock, { force: true });
    await chrome.close();
  }
});

test("Switch to the API makes the token in a second — no GitLab tab open: Chrome opens one by itself, nothing attached, no lock waited for", { skip: !have && "no zeff-plugins with the in-tab GitLab driver beside this checkout" }, async () => {
  const base = "https://git.example.com";
  const chrome = await fakeChrome(`${base}/`, (method, p) => {
    if (p === "/api/v4/user") return { status: 200, body: { username: "someone" } };
    if (method === "POST" && p === "/-/user_settings/personal_access_tokens") return { status: 200, body: { new_token: "glpat-test" } };
    return { status: 404, body: {} };
  }, { closed: true });
  const lock = path.join(os.tmpdir(), `zeff-gitlab-${chrome.port}-mcp.lock`);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, tool: "gitlab_items", at: Date.now() }));
  try {
    const t0 = Date.now();
    const r = await runTool(chrome.cdp, "gitlab_create_token", { baseUrl: base, scopes: ["api"], days: 30 });
    assert.equal(r.ok, true, r.error);
    assert.equal((typeof r.result === "string" ? JSON.parse(r.result) : r.result).token, "glpat-test");
    assert.ok(Date.now() - t0 < 10000, `answered at once (${Date.now() - t0} ms)`);
    assert.ok(chrome.asked.some((a) => a.startsWith("http /json/new?")), "a GitLab tab opened by Chrome itself");
    assert.ok(!chrome.asked.some((a) => a.startsWith("http /json/version")), "Chrome not attached as a whole");
  } finally {
    fs.rmSync(lock, { force: true });
    await chrome.close();
  }
});
