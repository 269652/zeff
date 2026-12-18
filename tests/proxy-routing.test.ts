import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * The proxy's routing of an account's prefix (src/proxy.ts): "/test2/todos" is the account test2's /todos — also when Next asks for it
 * itself with the headers of a request routed already (the page a Server Action redirects to, fetched within the action's request:
 * the setup's "To the todos"). Kept as it was, it went nowhere — and the todos opened in another account.
 */
const dir = setupTempData();
fs.writeFileSync(path.join(dir, "accounts.json"), JSON.stringify({ active: "default", installed: true, accounts: [{ id: "default" }, { id: "test2" }] }));

test("a prefixed path is routed by its prefix — also when it comes with the headers of a request routed already; a rewrite's own pass keeps its account", async () => {
  const { NextRequest } = await import("next/server");
  const { proxy } = await import("@/proxy");
  const { ACCOUNT_HEADER } = await import("@/lib/lock/shared");
  const { PREFIX_HEADER } = await import("@/lib/account-routes");
  const rewriteOf = (res: Response) => res.headers.get("x-middleware-rewrite");
  const pathOf = (u: string | null) => (u ? new URL(u).pathname : null);

  // A page load under the prefix: rewritten to the page, the account set.
  const first = proxy(new NextRequest("http://localhost:9333/test2/todos"));
  assert.equal(pathOf(rewriteOf(first)), "/todos");

  // The rewrite's own pass ("/todos", told by the token only this process knows): kept as decided — test2's, not rewritten again.
  const token = (globalThis as { __zeffRoutedToken?: string }).__zeffRoutedToken!;
  assert.ok(token);
  const routed = { "x-zeff-routed": token, [ACCOUNT_HEADER]: "test2", [PREFIX_HEADER]: "/test2" };
  const second = proxy(new NextRequest("http://localhost:9333/todos", { headers: routed }));
  assert.equal(rewriteOf(second), null);
  assert.equal(second.headers.get("x-middleware-request-" + ACCOUNT_HEADER), "test2");

  // Next's own request for a Server Action's redirect ("/test2/todos" with those headers): routed by its prefix all the same.
  const followed = proxy(new NextRequest("http://localhost:9333/test2/todos", { headers: routed }));
  assert.equal(pathOf(rewriteOf(followed)), "/todos");
  assert.equal(followed.headers.get("x-middleware-request-" + ACCOUNT_HEADER), "test2");
});

test("a page load of Home goes to /api/home (a redirect before anything is sent, no stream that redirects later and overrules a click) — not an RSC request, a fetch, nor ?start", async () => {
  const { NextRequest } = await import("next/server");
  const { proxy } = await import("@/proxy");
  const { ACCOUNT_HEADER } = await import("@/lib/lock/shared");
  const rewriteOf = (res: Response) => res.headers.get("x-middleware-rewrite");
  const pathOf = (u: string | null) => (u ? new URL(u).pathname : null);
  const doc = { "sec-fetch-dest": "document" };
  assert.equal(pathOf(rewriteOf(proxy(new NextRequest("http://localhost:9333/", { headers: doc })))), "/api/home");
  assert.equal(new URL(rewriteOf(proxy(new NextRequest("http://localhost:9333/?week=2026-W51", { headers: doc })))!).search, "?week=2026-W51", "its query along");
  const prefixed = proxy(new NextRequest("http://localhost:9333/test2/", { headers: doc }));
  assert.equal(pathOf(rewriteOf(prefixed)), "/api/home");
  assert.equal(prefixed.headers.get("x-middleware-request-" + ACCOUNT_HEADER), "test2", "under its account");
  assert.equal(rewriteOf(proxy(new NextRequest("http://localhost:9333/", { headers: { ...doc, rsc: "1" } }))), null, "the app's own navigation: the page, as before");
  assert.equal(rewriteOf(proxy(new NextRequest("http://localhost:9333/"))), null, "a fetch");
  assert.equal(rewriteOf(proxy(new NextRequest("http://localhost:9333/?start=1", { headers: doc }))), null, "a new Zeff's own Home");
  assert.equal(rewriteOf(proxy(new NextRequest("http://localhost:9333/todos", { headers: doc }))), null, "another page");
});

test("Home before the setup is \"/\" itself (the way into the setup assistant): no target, /api/home sends it to /?start", async () => {
  const { homeTarget, HOME_STAY } = await import("@/app/home-target");
  assert.equal(await homeTarget(), null);
  assert.equal(HOME_STAY, "start");
});
