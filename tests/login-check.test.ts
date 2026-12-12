import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setupTempData } from "./helpers";

setupTempData();
// (loaded in before(), after setupTempData: what they import opens the database — imported at the top, the real one in data/)
let checkLoginAt: typeof import("../src/plugins/workspace/login-check").checkLoginAt;
let checkLoginInput: typeof import("../src/plugins/workspace/login-check").checkLoginInput;
let launchChrome: typeof import("../src/lib/web/browser").launchChrome;
// (the tests' browser without a window)
const hidden = { launch: () => launchChrome() };

// A TYPO3-like backend: a basic auth in front ("ba" / "bp"), its sign-in form (TYPO3's field ids), the backend behind it for "editor" / "right".
// (fields that can't be seen before the real ones — a search box hidden in the header, TYPO3's hidden "userident", a honeypot)
const FORM = (error = "") => `<!doctype html><title>TYPO3 Login</title><input type="text" name="search" style="display:none">
<form method="post" action="/typo3/login"><input type="hidden" name="userident"><input type="text" name="login_honeypot" style="display:none"><input type="password" name="old_pw" style="display:none">
  ${error ? `<div id="t3-login-error" class="alert alert-danger">${error}</div>` : ""}
  <input type="text" id="t3-username" name="username"><input type="password" id="t3-password" name="p_field">
  <button type="submit" id="t3-login-submit">Login</button></form>`;
let server: http.Server;
let base = "";
before(async () => {
  ({ checkLoginAt, checkLoginInput } = await import("../src/plugins/workspace/login-check"));
  ({ launchChrome } = await import("../src/lib/web/browser"));
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Basic ${Buffer.from("ba:bp").toString("base64")}`) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="test"' }).end("no");
      return;
    }
    if (req.url === "/typo3/" && req.method === "GET") return void res.writeHead(200, { "content-type": "text/html" }).end(FORM());
    if (req.url === "/typo3/login" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const f = new URLSearchParams(body);
        if (f.get("username") === "editor" && f.get("p_field") === "right") res.writeHead(302, { location: "/typo3/main" }).end();
        else res.writeHead(200, { "content-type": "text/html" }).end(FORM("Your login attempt did not succeed"));
      });
      return;
    }
    if (req.url === "/typo3/main") return void res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Backend · TYPO3</title><h1>Dashboard</h1>");
    res.writeHead(404).end("nope");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("a login that works: reached through the basic auth, signed in", async () => {
  const r = await checkLoginAt(`${base}/typo3/`, { user: "ba", password: "bp" }, { user: "editor", password: "right" }, hidden);
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  assert.equal(r.steps.length, 2);
  assert.match(r.steps[1].note, /Backend/);
});

test("a wrong password: the sign-in refused, with what the backend said — and never the password", async () => {
  const r = await checkLoginAt(`${base}/typo3/`, { user: "ba", password: "bp" }, { user: "editor", password: "wrong-pw-123" }, hidden);
  assert.equal(r.ok, false);
  assert.equal(r.steps[0].ok, true);
  assert.equal(r.steps[1].ok, false);
  assert.match(r.steps[1].note, /did not succeed/);
  assert.doesNotMatch(JSON.stringify(r), /wrong-pw-123|bp"/);
});

test("a wrong basic auth: stopped at the address (401), no browser started", async () => {
  const r = await checkLoginAt(`${base}/typo3/`, { user: "ba", password: "nope" }, { user: "editor", password: "right" }, { launch: () => Promise.reject(new Error("no browser here")) });
  assert.equal(r.ok, false);
  assert.equal(r.steps.length, 1);
  assert.match(r.steps[0].note, /401/);
});

test("phases: the address alone (no browser), then the sign-in alone", async () => {
  const noBrowser = { launch: () => Promise.reject(new Error("no browser here")) };
  const a = await checkLoginAt(`${base}/typo3/`, { user: "ba", password: "bp" }, { user: "editor", password: "right" }, { ...noBrowser, phase: "reach" });
  assert.equal(a.ok, true);
  assert.equal(a.steps.length, 1);
  const b = await checkLoginAt(`${base}/typo3/`, { user: "ba", password: "bp" }, { user: "editor", password: "right" }, { ...hidden, phase: "signin" });
  assert.equal(b.ok, true, JSON.stringify(b.steps));
  assert.equal(b.steps.length, 1);
});

test("one form for both: the basic auth typed with the CMS login is kept as the backend's (its own host), tried before it is kept", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "both", path: dir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  // (the website on another host with its own basic auth — the backend at the test server, no basic auth for it kept yet)
  const env = envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url: "https://www.test.example", user: "front" }, "f1");
  const noBrowser = { launch: () => Promise.reject(new Error("no browser here")), phase: "reach" as const };
  const before = await checkLoginInput(repo.id, env.id, { url: `${base}/typo3/`, user: "editor", password: "right" }, noBrowser);
  assert.equal(before.ok, false, "the website's basic auth doesn't open the backend");
  const typed = await checkLoginInput(repo.id, env.id, { url: `${base}/typo3/`, user: "editor", password: "right", basicUser: "ba", basicPassword: "bp" }, noBrowser);
  assert.equal(typed.ok, true, "the one typed in the form is tried");
  const v = envs.saveBasicAuthFor(repo.id, env.id, `${base}/typo3/`, "ba", "bp");
  assert.equal(v.backend, `${base}/typo3/`, "the address became the backend's");
  assert.equal(v.backendUser, "ba");
  assert.equal(v.user, "front", "the website's stays");
  const kept = await checkLoginInput(repo.id, env.id, { url: `${base}/typo3/`, user: "editor", password: "right", basicUser: "ba" }, noBrowser);
  assert.equal(kept.ok, true, "no password typed: the kept one");
  const front = envs.saveBasicAuthFor(repo.id, env.id, "https://www.test.example/", "front2");
  assert.equal(front.user, "front2", "on the website's host: the website's");
  assert.equal(front.hasPassword, true, "its password kept");
});

test("the knowledge's logins: links in brackets are none; a found one taken into the form tried by its token — as the basic auth and as the login", async () => {
  const { loginsByPattern, findLogins, useLoginDeps } = await import("@/plugins/knowledge/env-logins");
  const lines = ["Doku (https://example.org/x) und (mailto:a@b.de)", "Backend: (ba:bp)", "Redaktion (editor:right)"];
  const pairs = loginsByPattern([{ title: "Company wiki", url: "https://wiki/x", lines }], "127.0.0.1");
  assert.deepEqual(
    pairs.map((p) => p.user),
    ["ba", "editor"],
    "no https, no mailto",
  );
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "tokens", path: dir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  const env = envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url: "https://www.test.example", user: "front" }, "f1");
  useLoginDeps({ sources: async () => ({ pages: [{ title: "Company wiki", url: "https://wiki/x", lines }], accesses: [] }) });
  const s = await findLogins(`${base}/typo3/`, repo.id, { mode: "form" });
  assert.equal(JSON.stringify(s).includes("right"), false, "the page never sees a password");
  const ba = s.found.find((f) => f.user === "ba")!;
  const ed = s.found.find((f) => f.user === "editor")!;
  const r = await checkLoginInput(repo.id, env.id, { url: `${base}/typo3/`, user: "editor", passwordToken: ed.token, basicUser: "ba", basicToken: ba.token }, { phase: "reach" });
  assert.equal(r.ok, true, "the basic auth from its token opens the backend");
  const b = await checkLoginInput(repo.id, env.id, { url: `${base}/typo3/`, user: "editor", passwordToken: ed.token, basicUser: "ba", basicToken: ba.token }, { ...hidden, phase: "signin" });
  assert.equal(b.ok, true, JSON.stringify(b.steps));
  useLoginDeps();
});

test("a CMS login entered on the card again: the same entry changed, not one more beside it — the newest is the one that counts", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const { getSecret } = await import("@/lib/secrets/store");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "again", path: dir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  const env = envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url: "https://www.test.example", user: "front" }, "f1");
  envs.saveEnvironmentLogin(repo.id, env.id, { kind: "backend", url: "https://red.test.example/typo3/", user: "redakteur" }, "alt");
  envs.saveEnvironmentLogin(repo.id, env.id, { kind: "backend", url: "https://red.test.example/typo3/", user: "redakteur" }, "neu");
  let logins = envs.environmentLogins(repo.id, env.id);
  assert.deepEqual(logins.map((l) => [l.user, l.password]), [["redakteur", "neu"]], "one entry, the new password");
  assert.equal(getSecret(envs.loginSecretName(repo.id, env.id, logins[0].id)), "neu", "kept in the Secrets store");
  // (another user entered later: that one counts for the agent)
  envs.saveEnvironmentLogin(repo.id, env.id, { kind: "backend", user: "chef" }, "c1");
  logins = envs.environmentLogins(repo.id, env.id);
  assert.equal(envs.newestLogin(logins, "backend")?.user, "chef");
  // (the older entry changed again: now it counts)
  envs.saveEnvironmentLogin(repo.id, env.id, { kind: "backend", user: "Redakteur" }, "neu2");
  logins = envs.environmentLogins(repo.id, env.id);
  assert.equal(logins.length, 2);
  assert.deepEqual([envs.newestLogin(logins, "backend")?.user, envs.newestLogin(logins, "backend")?.password], ["Redakteur", "neu2"]);
});

test("the backend's basic auth and the CMS login “backend” are two secrets: keeping one never overwrites the other", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { saveRepo } = await import("@/lib/repos");
  const envs = await import("@/lib/repo-environments");
  const { setSecret, getSecret } = await import("@/lib/secrets/store");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "two", path: dir, gitlabProject: null, boards: [], tickets: [], instructions: "", delivery: "mr" });
  const env = envs.saveEnvironment(repo.id, { kind: "test", label: "Test", url: "https://www.test.example", user: "front", backend: "https://red.test.example/typo3/", backendUser: "ba" }, "f1", "basic-pw");
  const v = envs.saveEnvironmentLogin(repo.id, env.id, { kind: "backend", url: "https://red.test.example/typo3/", user: "editor" }, "cms-pw");
  assert.equal(v.logins[0].id, "backend");
  envs.saveBasicAuthFor(repo.id, env.id, "https://red.test.example/typo3/", "ba", "basic-pw2");
  const a = envs.environmentAccess(repo.id, "test")!;
  assert.equal(a.backend?.password, "basic-pw2", "the basic auth");
  assert.equal(envs.environmentLogins(repo.id, env.id)[0].password, "cms-pw", "the CMS login — untouched");
  envs.saveEnvironmentLogin(repo.id, env.id, { kind: "backend", user: "editor" }, "cms-pw2");
  assert.equal(envs.environmentAccess(repo.id, "test")!.backend?.password, "basic-pw2", "and the other way round");
  // (a login kept under the old name moves over — not the one whose old name was the basic auth's)
  const old = `REPO_ENV_${repo.id}_TEST_APP_PASSWORD`;
  envs.saveEnvironmentLogin(repo.id, env.id, { id: "app", kind: "app", user: "u" });
  setSecret(old, "app-pw");
  assert.equal(envs.environmentLogins(repo.id, env.id).find((l) => l.id === "app")?.password, "app-pw");
  assert.equal(getSecret(old), "", "the old name gone");
});

test("a wrong address: 404", async () => {
  const r = await checkLoginAt(`${base}/typo3-old/`, { user: "ba", password: "bp" }, { user: "editor", password: "right" }, hidden);
  assert.equal(r.ok, false);
  assert.match(r.steps[0].note, /404/);
});
