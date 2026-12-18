import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

/* eslint-disable @typescript-eslint/no-explicit-any */

type Tab = { id: string; type: string; url: string; webSocketDebuggerUrl: string };
const tab = (id: string, url: string, type = "page"): Tab => ({ id, type, url, webSocketDebuggerUrl: `ws://x/${id}` });
const signIn = (u: string) => /\/users\/sign_in/.test(u);

test("a function runs in the open tab of its site — another site's, a sign-in page and a frame are passed by; none open: null", async () => {
  const { evaluateInTab } = await import("../scripts/chrome-cdp.mjs");
  const tabs = [tab("mail", "https://mail.example.com/inbox"), tab("frame", "https://git.example.com/x", "iframe"), tab("login", "https://git.example.com/users/sign_in"), tab("git", "https://git.example.com/group/p")];
  const asked: string[] = [];
  const deps = {
    list: async () => tabs,
    ping: async () => true,
    activate: async () => assert.fail("an awake tab isn't brought to the front"),
    evaluate: async (ws: string, expression: string) => {
      asked.push(ws);
      assert.match(expression, /function add\(\{\s*a,\s*b\s*\}\)/, "the function's own source");
      assert.match(expression, /\{"a":2,"b":3\}/, "its argument as JSON");
      return { value: 5, url: "https://git.example.com/group/p" };
    },
  };
  function add({ a, b }: { a: number; b: number }) {
    return a + b;
  }
  const r = await evaluateInTab("http://127.0.0.1:9222/", { origin: "https://git.example.com", skip: signIn }, add, { a: 2, b: 3 }, deps as never);
  assert.deepEqual(r, { value: 5, url: "https://git.example.com/group/p" });
  assert.deepEqual(asked, ["ws://x/git"]);

  assert.equal(await evaluateInTab("http://127.0.0.1:9222", { origin: "https://other.example.com", skip: signIn }, add, {}, deps as never), null);
  assert.equal(await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com", skip: () => true }, add, {}, deps as never), null);
  assert.equal(await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com" }, add, {}, { ...deps, list: async () => { throw new Error("no Chrome"); } } as never), null, "no Chrome: null, the long way");
});

test("a sleeping tab is brought to the front once and then used; one that stays silent is passed by — no answer from any: null", async () => {
  const { evaluateInTab } = await import("../scripts/chrome-cdp.mjs");
  const awake = new Set<string>();
  const activated: string[] = [];
  const deps = {
    list: async () => [tab("hung", "https://git.example.com/a"), tab("asleep", "https://git.example.com/b")],
    ping: async (ws: string) => awake.has(ws.split("/").pop()!),
    activate: async (t: Tab) => {
      activated.push(t.id);
      if (t.id === "asleep") awake.add(t.id);
    },
    evaluate: async (ws: string) => ({ value: ws, url: "https://git.example.com/b" }),
  };
  const r = await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com" }, () => 1, null, deps as never);
  assert.equal(r?.value, "ws://x/asleep");
  assert.deepEqual(activated, ["hung", "asleep"]);
  awake.clear();
  const none = await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com" }, () => 1, null, { ...deps, activate: async () => {} } as never);
  assert.equal(none, null);
});

/** A Chrome stand-in: /json/list and one tab's socket, which evaluates what it is sent (location: the tab's address). */
async function fakeChrome(url: string, opts: { closeOnEvaluate?: boolean } = {}) {
  const require = createRequire(import.meta.url);
  const { wsServer } = require("playwright-core/lib/utilsBundle");
  const server = http.createServer();
  const wss = new wsServer({ server });
  const port: number = await new Promise((res) => server.listen(0, "127.0.0.1", () => res((server.address() as any).port)));
  const ws = `ws://127.0.0.1:${port}/devtools/page/T1`;
  server.on("request", (req, res) => {
    if (req.url === "/json/list") return res.end(JSON.stringify([{ id: "T1", type: "page", url, webSocketDebuggerUrl: ws }]));
    res.statusCode = 404;
    res.end();
  });
  wss.on("connection", (sock: any) =>
    sock.on("message", async (data: any) => {
      const msg = JSON.parse(String(data));
      if (msg.method !== "Runtime.evaluate") return;
      if (opts.closeOnEvaluate && msg.params.awaitPromise) return sock.close();
      try {
        const value = await vm.runInNewContext(msg.params.expression, { location: { href: url } });
        sock.send(JSON.stringify({ id: msg.id, result: { result: { type: "object", value } } }));
      } catch (e: any) {
        sock.send(JSON.stringify({ id: msg.id, result: { result: { type: "object" }, exceptionDetails: { text: "Uncaught", exception: { description: `Error: ${e.message}\n    at <anonymous>` } } } }));
      }
    }),
  );
  return { cdp: `http://127.0.0.1:${port}`, close: () => new Promise<void>((res) => {
      for (const c of wss.clients) c.terminate();
      wss.close();
      server.closeAllConnections();
      server.close(() => res());
    }) };
}

test("over the tab's own socket: its answer (a large one too) and where the tab is; what it throws is thrown; a tab closed meanwhile is an error", async () => {
  const { evaluateInTab } = await import("../scripts/chrome-cdp.mjs");
  const chrome = await fakeChrome("https://git.example.com/group/p");
  try {
    const at = { origin: "https://git.example.com" };
    const r = await evaluateInTab(chrome.cdp, at, async ({ n }: { n: number }) => ({ big: "x".repeat(n) }), { n: 5_000_000 });
    assert.equal(r?.value.big.length, 5_000_000);
    assert.equal(r?.url, "https://git.example.com/group/p");
    await assert.rejects(
      evaluateInTab(chrome.cdp, at, async () => {
        throw new Error("GitLab answered 403");
      }, null),
      /GitLab answered 403$/,
    );
  } finally {
    await chrome.close();
  }
  const closing = await fakeChrome("https://git.example.com/", { closeOnEvaluate: true });
  try {
    await assert.rejects(evaluateInTab(closing.cdp, { origin: "https://git.example.com" }, () => 1, null), /closed before it answered/);
  } finally {
    await closing.close();
  }
});

test("none of its site open, openUrl given: Chrome opens a tab of its own (nothing attached), the function runs once it has loaded — a sign-in is said, not run into", async () => {
  const { evaluateInTab } = await import("../scripts/chrome-cdp.mjs");
  const opened: string[] = [];
  let loads = 0;
  let landing = "https://git.example.com/";
  const ran: string[] = [];
  const deps = {
    list: async () => [tab("mail", "https://mail.example.com/inbox")],
    ping: async () => true,
    activate: async () => {},
    open: async (url: string) => (opened.push(url), { id: "new", webSocketDebuggerUrl: "ws://x/new" }),
    wait: async () => {},
    evaluate: async (ws: string, expression: string) => {
      assert.equal(ws, "ws://x/new");
      if (/readyState/.test(expression)) return ++loads < 3 ? { state: "loading", url: "about:blank" } : { state: "complete", url: landing };
      ran.push(expression);
      return { value: "made", url: landing };
    },
  };
  const fn = () => "made";
  const r = await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com", skip: signIn, openUrl: "https://git.example.com/" }, fn, null, deps as never);
  assert.deepEqual(r, { value: "made", url: "https://git.example.com/" });
  assert.deepEqual(opened, ["https://git.example.com/"]);
  assert.equal(loads, 3, "asked until it had loaded");
  assert.equal(ran.length, 1);

  // It lands on the sign-in page: said, the function not run there.
  landing = "https://git.example.com/users/sign_in";
  loads = 0;
  ran.length = 0;
  const s = await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com", skip: signIn, openUrl: "https://git.example.com/" }, fn, null, deps as never);
  assert.deepEqual(s, { value: null, url: "https://git.example.com/users/sign_in", refused: true });
  assert.equal(ran.length, 0);

  // A tab of the site waits on its sign-in page already: that one is brought to the front and said — none opened, nothing run.
  opened.length = 0;
  ran.length = 0;
  const fronted: string[] = [];
  const waits = await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com", skip: signIn, openUrl: "https://git.example.com/" }, fn, null, { ...deps, list: async () => [tab("login", "https://git.example.com/users/sign_in")], activate: async (t: Tab) => void fronted.push(t.id) } as never);
  assert.deepEqual(waits, { value: null, url: "https://git.example.com/users/sign_in", refused: true });
  assert.deepEqual(fronted, ["login"]);
  assert.deepEqual(opened, [], "no second sign-in tab");
  assert.equal(ran.length, 0);

  // Without openUrl, an address of another site, no Chrome, or one that never loads: null — the long way, as before.
  assert.equal(await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com", skip: signIn }, fn, null, deps as never), null);
  assert.equal(await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com", openUrl: "https://evil.example.com/" }, fn, null, deps as never), null);
  assert.equal(await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com", openUrl: "https://git.example.com/" }, fn, null, { ...deps, list: async () => { throw new Error("no Chrome"); } } as never), null);
  const never = await evaluateInTab("http://127.0.0.1:9222", { origin: "https://git.example.com", openUrl: "https://git.example.com/", loadMs: 30 }, fn, null, { ...deps, evaluate: async () => ({ state: "loading", url: "about:blank" }), wait: (ms: number) => new Promise((res) => setTimeout(res, ms)) } as never);
  assert.equal(never, null);
});
