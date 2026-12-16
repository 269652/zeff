import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { setupTempData } from "./helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

setupTempData();
// Never the automation Chrome of this computer: every driver here asks a stand-in (or nothing answers).
process.env.GITLAB_CDP_ENDPOINT = process.env.CHRONO_CDP_ENDPOINT = "http://127.0.0.1:1";

/**
 * GitLab's setup step: “Make Zeff a GitLab token” — the GitLab plugin's driver (zeff-plugins: plugins/gitlab-ext, gitlab_create_token)
 * makes a personal access token through GitLab's own form in the signed-in GitLab tab, Zeff keeps it as GitLab's connection and reaches
 * GitLab through its API from then on. Run as Zeff runs it, against a Chrome and a GitLab of the test's own.
 */
const PLUGINS = process.env.ZEFF_PLUGINS_REPO ?? path.join(process.cwd(), "..", "zeff-plugins");
const DRIVER = path.join(PLUGINS, "plugins", "gitlab-ext", "lambdas", "gitlab.driver");
const have = fs.existsSync(path.join(DRIVER, "driver.mjs")) && /gitlab_create_token/.test(fs.readFileSync(path.join(DRIVER, "driver.mjs"), "utf8"));
const TOKEN = "glpat-made-in-the-test";
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/** A GitLab: its API takes only the token its form made (accepted=false: none); its form allows api and the repositories, at most 200 days. */
async function fakeGitlab(opts: { accepted?: boolean } = {}) {
  const posted: { form: string; scopes: string[]; expires: string; name: string; csrf: string }[] = [];
  const server = http.createServer((req, res) => {
    const json = (code: number, v: unknown) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(v)));
    if (req.url === "/api/v4/user" && opts.accepted !== false && req.headers.authorization === `Bearer ${TOKEN}`) return json(200, { id: 7, username: "me", name: "Me Myself" });
    return json(401, { message: "401 Unauthorized" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  /** What the signed-in tab's fetch reaches: GitLab's pages and API as the session. */
  const inTab = async (p: string, init: any = {}) => {
    const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (p === "/api/v4/user") return answer(200, { username: "me" });
    if (p === "/-/user_settings/personal_access_tokens" && init.method === "POST") {
      // (a newer GitLab: its form sends JSON and a urlencoded body is read as nothing)
      if (init.headers?.["content-type"] !== "application/json") return answer(422, { errors: ["Name can't be blank", "Scopes can't be blank"] });
      const f = JSON.parse(String(init.body)).personal_access_token ?? {};
      const one = { form: p, scopes: (f.scopes ?? []) as string[], expires: String(f.expires_at), name: String(f.name), csrf: String(init.headers?.["x-csrf-token"]) };
      posted.push(one);
      if (one.scopes.includes("read_user")) return answer(422, { errors: ["Scopes can only contain available scopes"] });
      if (one.expires > day(200)) return answer(422, { errors: ["Expiration date must be before " + day(200)] });
      return answer(200, { new_token: TOKEN, active_access_tokens: [], total: 1 });
    }
    return answer(404, {});
  };
  return { base, posted, inTab, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

/** A Chrome whose one tab is signed in to `tabUrl` and evaluates what it is sent there. */
async function fakeChrome(tabUrl: string, fetchInTab: (p: string, init?: any) => Promise<unknown>) {
  const { wsServer } = createRequire(import.meta.url)("playwright-core/lib/utilsBundle");
  const server = http.createServer();
  const wss = new wsServer({ server });
  const port: number = await new Promise((res) => server.listen(0, "127.0.0.1", () => res((server.address() as AddressInfo).port)));
  const ws = `ws://127.0.0.1:${port}/devtools/page/T1`;
  server.on("request", (req, res) => res.end(JSON.stringify(req.url === "/json/list" ? [{ id: "T1", type: "page", url: tabUrl, webSocketDebuggerUrl: ws }] : [])));
  const document = { querySelector: () => ({ getAttribute: () => "csrf-from-the-page" }) };
  wss.on("connection", (sock: any) =>
    sock.on("message", async (data: any) => {
      const msg = JSON.parse(String(data));
      try {
        const value = await vm.runInNewContext(msg.params.expression, { location: { href: tabUrl }, fetch: fetchInTab, document, URLSearchParams });
        sock.send(JSON.stringify({ id: msg.id, result: { result: { value } } }));
      } catch (e: any) {
        sock.send(JSON.stringify({ id: msg.id, result: { result: {}, exceptionDetails: { text: String(e?.message ?? e) } } }));
      }
    }),
  );
  return {
    cdp: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((res) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.closeAllConnections();
        server.close(() => res());
      }),
  };
}

/** The plugin's GitLab driver kept as this account's lambda gitlab.driver — what runDriver runs (else Zeff's own built-in). */
async function withPluginDriver(): Promise<void> {
  const files = Object.fromEntries(fs.readdirSync(DRIVER).filter((f) => f !== "lambda.json").map((f) => [f, fs.readFileSync(path.join(DRIVER, f), "utf8")]));
  const { saveLambda } = await import("@/plugins/workspace/lambdas/store");
  saveLambda({ manifest: JSON.parse(fs.readFileSync(path.join(DRIVER, "lambda.json"), "utf8")), files });
}

test("an older GitLab driver (Zeff's built-in, no gitlab_create_token): the step says to update the plugin — nothing changes", async () => {
  const { updateGitlabSettings } = await import("@/lib/gitlab/store");
  const { getConnector } = await import("@/lib/connectors/store");
  updateGitlabSettings({ baseUrl: "http://127.0.0.1:1" });
  const { makeGitlabToken } = await import("@/plugins/gitlab/setup");
  await assert.rejects(makeGitlabToken(), /update it \(Plugins\)/);
  assert.equal(getConnector("gitlab").driver, "cdp");
  assert.equal(getConnector("gitlab").token, "");
});

test("“Make Zeff a GitLab token”: made through GitLab's form in the signed-in tab, kept as GitLab's connection — the API from now on; never shown", { skip: !have && "no zeff-plugins with gitlab_create_token beside this checkout" }, async () => {
  const gl = await fakeGitlab();
  const chrome = await fakeChrome(`${gl.base}/dashboard`, gl.inTab);
  process.env.GITLAB_CDP_ENDPOINT = process.env.CHRONO_CDP_ENDPOINT = chrome.cdp;
  try {
    await withPluginDriver();
    const { updateGitlabSettings } = await import("@/lib/gitlab/store");
    const { getConnector, driverOf } = await import("@/lib/connectors/store");
    updateGitlabSettings({ baseUrl: gl.base });

    const { GITLAB_FLOW_ACTIONS } = await import("@/plugins/gitlab/flow-actions");
    const action = GITLAB_FLOW_ACTIONS.find((a) => a.name === "gitlab.make-token")!;
    assert.equal(action.view, "click", "a button of a view does it");
    const out = (await action.run({}, { dryRun: false, may: () => {} } as never)) as Record<string, unknown>;
    assert.ok(!JSON.stringify(out).includes(TOKEN), "the token is never in what the step answers");
    assert.deepEqual({ user: out.user, scopes: out.scopes, expires: out.expires }, { user: "me", scopes: ["api", "read_repository", "write_repository"], expires: day(180) });

    // GitLab refused read_user (fewer scopes), then a year (shorter): what it took last made the token.
    assert.deepEqual(gl.posted.map((p) => `${p.scopes.join(" ")} ${p.expires}`), [`api read_user read_repository write_repository ${day(364)}`, `api read_repository write_repository ${day(364)}`, `api read_repository write_repository ${day(180)}`]);
    assert.ok(gl.posted.every((p) => p.csrf === "csrf-from-the-page" && /^Zeff · .+ · \d{4}-\d\d-\d\d$/.test(p.name)));

    const c = getConnector("gitlab");
    assert.equal(c.token, TOKEN, "kept as GitLab's connection");
    assert.equal(c.authKind, "token");
    assert.equal(c.account, "me");
    assert.equal(driverOf("gitlab"), "api", "GitLab through its API from now on");
  } finally {
    await chrome.close();
    await gl.close();
  }
});

test("a token GitLab doesn't take leaves GitLab's connection as it was", { skip: !have && "no zeff-plugins with gitlab_create_token beside this checkout" }, async () => {
  const gl = await fakeGitlab({ accepted: false });
  const chrome = await fakeChrome(`${gl.base}/`, gl.inTab);
  process.env.GITLAB_CDP_ENDPOINT = process.env.CHRONO_CDP_ENDPOINT = chrome.cdp;
  try {
    await withPluginDriver();
    const { updateGitlabSettings } = await import("@/lib/gitlab/store");
    const { getConnector, updateConnector } = await import("@/lib/connectors/store");
    updateGitlabSettings({ baseUrl: gl.base });
    updateConnector("gitlab", { driver: "cdp", authKind: "token", token: "", account: "" });
    const { makeGitlabToken } = await import("@/plugins/gitlab/setup");
    await assert.rejects(makeGitlabToken(), (e: Error) => /doesn't take it/.test(e.message) && !e.message.includes(TOKEN));
    const c = getConnector("gitlab");
    assert.deepEqual({ driver: c.driver, token: c.token, account: c.account }, { driver: "cdp", token: "", account: "" });
  } finally {
    await chrome.close();
    await gl.close();
  }
});

// (what the fakes and Zeff's own fetches left closing finishes first: a test process force-ended meanwhile dies on Windows with Node's
// own assertion, UV_HANDLE_CLOSING — the tests had passed)
test.after(() => new Promise<void>((r) => setTimeout(r, 500)));
