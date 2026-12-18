import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import type { AddressInfo } from "node:net";
import { setupTempData } from "./helpers";

setupTempData();

// A TYPO3-like backend: signed in by the cookie "be_typo_user=ok"; its page has TYPO3.settings.ajaxUrls (with tokens), record_process
// takes the DataHandler's form ("data[pages][NEW1][title]=…") and answers as TYPO3 does ({hasErrors, messages}).
const posted: URLSearchParams[] = [];
const pages: { uid: number; title: string; pid?: number; doktype?: number }[] = [
  { uid: 743, title: "Abnahme Kunde", pid: 0, doktype: 1 },
  { uid: 778, title: "Presse", pid: 743, doktype: 1 },
  { uid: 791, title: "Pressemitteilungen", pid: 778, doktype: 254 },
  { uid: 831, title: "Pressemitteilung", pid: 778, doktype: 1 },
];
let backendLoads = 0;
let back: http.Server;
let url = "";
before(async () => {
  back = http.createServer((req, res) => {
    const signed = /be_typo_user=ok/.test(req.headers.cookie ?? "");
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/typo3/") {
      if (signed) backendLoads++;
      if (!signed) return void res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><form id="typo3-login-form"><input id="t3-username"><input type="password" id="t3-password"></form>');
      return void res
        .writeHead(200, { "content-type": "text/html" })
        .end('<!doctype html><title>TYPO3</title><script>window.TYPO3={settings:{ajaxUrls:{record_process:"/typo3/ajax/record/process?token=rp",page_tree_filter:"/typo3/ajax/page/tree/filterData?token=pf",page_tree_data:"/typo3/ajax/page/tree/data?token=pd"}}};</script><h1>Backend</h1>');
    }
    if (!signed) return void res.writeHead(403).end("no");
    if (u.pathname === "/typo3/ajax/record/process" && req.method === "POST") {
      if (u.searchParams.get("token") !== "rp") return void res.writeHead(403).end("token");
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const f = new URLSearchParams(body);
        posted.push(f);
        if (f.get("data[pages][NEW1][pid]") === "0") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ hasErrors: true, messages: [{ title: "Error", message: "No permission to create a page on root" }] }));
        const title = f.get("data[pages][NEW1][title]");
        if (title) pages.push({ uid: 900 + pages.length, title });
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ hasErrors: false, messages: [] }));
      });
      return;
    }
    if (u.pathname === "/typo3/ajax/page/tree/filterData") {
      const q = (u.searchParams.get("q") ?? "").toLowerCase();
      // (as TYPO3 answers: the pages found with their ancestors, in tree order, each with its depth; a number finds the page by its uid too)
      const depthOf = (p: (typeof pages)[number]): number => (p.pid ? 1 + depthOf(pages.find((x) => x.uid === p.pid)!) : 0);
      const chain = (p: (typeof pages)[number]): (typeof pages)[number][] => (p.pid ? [...chain(pages.find((x) => x.uid === p.pid)!), p] : [p]);
      const hits = pages.filter((p) => p.title.toLowerCase().includes(q) || String(p.uid) === q);
      const seen = new Set<number>();
      const out = hits.flatMap(chain).filter((p) => !seen.has(p.uid) && seen.add(p.uid));
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out.map((p) => ({ identifier: String(p.uid), recordId: p.uid, name: p.title, depth: depthOf(p), doktype: p.doktype }))));
    }
    if (u.pathname === "/typo3/ajax/page/tree/data") {
      const parent = Number(u.searchParams.get("parent") ?? 0);
      return void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(pages.filter((p) => (p.pid ?? 0) === parent).map((p) => ({ identifier: String(p.uid), parentIdentifier: String(parent), name: p.title, doktype: p.doktype }))));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => back.listen(0, "127.0.0.1", () => r()));
  url = `http://127.0.0.1:${(back.address() as AddressInfo).port}`;
});
after(async () => {
  const wb = await import("@/lib/web/warm-browser");
  for (const w of wb.warmBrowsers()) await wb.closeWarm(w.key);
  back.close();
});

/** A warm browser signed in (its cookie set) — as the QA browser is. */
async function signedBrowser(key: string, cookie = true): Promise<string> {
  const wb = await import("@/lib/web/warm-browser");
  const w = await wb.warmBrowser(key);
  if (cookie) await w.context.addCookies([{ name: "be_typo_user", value: "ok", url }]);
  return w.cdp;
}

function run(cdp: string, args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = execFile(process.execPath, ["src/plugins/typo3/typo3-data.cjs", ...args], { env: { ...process.env, ZEFF_BROWSER_CDP: cdp, ZEFF_CMS_URL: `${url}/typo3/login` }, timeout: 90_000 }, (e, out, err) =>
      resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: String(out), err: String(err) }),
    );
    if (stdin !== undefined) {
      p.stdin?.write(stdin);
      p.stdin?.end();
    }
  });
}

test("typo3-data: test content made through TYPO3's record saving in the signed-in QA browser — the new page's uid said; its tab closed", async () => {
  const cdp = await signedBrowser("typo3-a");
  const found = await run(cdp, ["pages", "Abnahme"]);
  assert.equal(found.code, 0, found.err);
  assert.match(found.out, /^743\tAbnahme Kunde$/m);

  const data = { data: { pages: { NEW1: { pid: 743, title: "QA SHOP-567 2026-12-07" } }, tt_content: { NEW2: { pid: "NEW1", CType: "tabs_accordion", header: "Fall 1" } } } };
  const w = await run(cdp, ["write", "-"], JSON.stringify(data));
  assert.equal(w.code, 0, w.err);
  const f = posted.at(-1)!;
  assert.equal(f.get("data[pages][NEW1][pid]"), "743");
  assert.equal(f.get("data[tt_content][NEW2][pid]"), "NEW1");
  assert.equal(f.get("data[tt_content][NEW2][CType]"), "tabs_accordion");
  assert.match(w.out, /NEW1 → page 9\d\d/);

  const h = await run(cdp, ["hide-page", "901"]);
  assert.equal(h.code, 0, h.err);
  assert.equal(posted.at(-1)!.get("data[pages][901][hidden]"), "1");

  const d = await run(cdp, ["delete", "tt_content", "55"]);
  assert.equal(d.code, 0, d.err);
  assert.equal(posted.at(-1)!.get("cmd[tt_content][55][delete]"), "1");

  // (only its own tabs — the QA browser's home tab stays, nothing else open)
  const wb = await import("@/lib/web/warm-browser");
  const warm = await wb.warmBrowser("typo3-a");
  assert.equal(warm.context.pages().length, 1);
});

test("typo3-data: TYPO3's refusal said with its message; not signed in — exit 3 and the line for the card", async () => {
  const cdp = await signedBrowser("typo3-b");
  const r = await run(cdp, ["write", "-"], JSON.stringify({ data: { pages: { NEW1: { pid: 0, title: "x" } } } }));
  assert.equal(r.code, 1);
  assert.match(r.err, /TYPO3 refused: Error: No permission/);

  const lost = await run(cdp, ["write", "-"], JSON.stringify({ data: { tt_content: { NEW1: { pid: 1, bodytext: "Für B?rgerinnen, siehe index.php?id=5" } } } }));
  assert.equal(lost.code, 2);
  assert.match(lost.err, /umlauts lost.*B\?rgerinnen/);
  const fine = await run(cdp, ["write", "-"], JSON.stringify({ data: { tt_content: { NEW1: { pid: 1, bodytext: "Für Bürger: index.php?id=5&type=1" } } } }));
  assert.equal(fine.code, 0, fine.err);

  const out = await signedBrowser("typo3-c", false);
  const n = await run(out, ["pages", "Abnahme"]);
  assert.equal(n.code, 3);
  assert.match(n.err, /Zugang falsch: backend http:\/\/127\.0\.0\.1:\d+\/typo3\//);
});

test("the TYPO3 plugin: its kit and sign-in only for a TYPO3 backend — a Next.js project gets none", async () => {
  await import("@/plugins/contributions");
  const { testKitsFor } = await import("@/plugins/workspace/test-kits");
  const { signInFormOf } = await import("@/lib/sign-in-forms");
  const typo3 = testKitsFor({ cms: { url: "https://red.example.org/typo3/login", user: "ed", kind: null }, cdp: "http://127.0.0.1:1" }, []);
  assert.equal(typo3.length, 1);
  assert.match(typo3[0].lines({ cms: { url: "", user: "" }, cdp: "" }).join("\n"), /typo3-data\.cjs" write/);
  // a plugin's MCP server for TYPO3 given to the workers: its tools told instead — the helper only when it doesn't answer
  const ctx = { cms: { url: "https://red.example.org/typo3/login", user: "ed", kind: null }, cdp: "x" };
  const viaMcp = testKitsFor(ctx, ["ext-figma-figma", "ext-typo3-mcp-typo3"]);
  assert.equal(viaMcp.length, 1);
  const told = viaMcp[0].lines(ctx).join("\n");
  assert.match(told, /mit den Werkzeugen des TYPO3-MCP \(ext-typo3-mcp-typo3\)/);
  assert.match(told, /typo3_write/);
  assert.match(told, /`mcp__ext-typo3-mcp-typo3__typo3_write`/);
  assert.match(told, /nicht mit eigenem Playwright-Code/);
  assert.match(told, /Nur wenn der Server nicht antwortet: .*typo3-data\.cjs/, "the helper only as the fallback");
  assert.doesNotMatch(told, /typo3-data\.cjs" write daten\.json/);
  assert.match(viaMcp[0].makeContent!(ctx), /typo3_write`? des TYPO3-MCP/);
  assert.match(typo3[0].makeContent!(ctx), /typo3_|TYPO3-Hilfsprogramms/);
  // the browser's MCP on too: the backend through the browser, as an editor — site settings, scheduler, index queue too; the TYPO3 MCP only to
  // look things up; every run repeatable without making anything twice
  const viaBrowser = testKitsFor(ctx, ["ext-typo3-mcp-typo3", "ext-browser-mcp-browser"]);
  assert.equal(viaBrowser.length, 1);
  const inBackend = viaBrowser[0].lines(ctx).join("\n");
  assert.match(inBackend, /im Backend, mit dem QA-Browser \(ext-browser-mcp-browser\)/);
  assert.match(inBackend, /Site Settings/);
  assert.match(inBackend, /Scheduler/);
  assert.match(inBackend, /`mcp__ext-typo3-mcp-typo3__typo3_find_pages`/, "the TYPO3 MCP's reading tools named");
  assert.doesNotMatch(inBackend, /`mcp__ext-typo3-mcp-typo3__typo3_write`/, "not its writing ones");
  assert.match(inBackend, /idempotent/);
  assert.match(inBackend, /Erst nachsehen, dann anlegen/);
  assert.match(viaBrowser[0].makeContent!(ctx), /über den QA-Browser .*angleichen statt neu anlegen/);
  // the browser's only: no TYPO3 MCP to name
  assert.doesNotMatch(testKitsFor(ctx, ["ext-browser-mcp-browser"])[0].lines(ctx).join("\n"), /typo3_find_pages/);
  assert.equal(testKitsFor({ cms: { url: "https://cms.example.org/admin", user: "ed", kind: "TYPO3 GSB 11" }, cdp: "x" }).length, 1, "named TYPO3 by the environment");
  assert.equal(testKitsFor({ cms: { url: "https://app.example.org/api/auth/signin", user: "ed", kind: "Next.js" }, cdp: "x" }).length, 0);
  assert.equal(signInFormOf("TYPO3")?.passwordAlso, "#t3-field-userident");
  assert.equal(signInFormOf("Next.js"), null);
});

test("typo3-data serve: one session for many commands (the backend loaded once) — pages by uid at once, a subtree at once, several titles at once", async () => {
  const cdp = await signedBrowser("typo3-d");
  const { spawn } = await import("node:child_process");
  const readline = await import("node:readline");
  const p = spawn(process.execPath, ["src/plugins/typo3/typo3-data.cjs", "serve"], { env: { ...process.env, ZEFF_BROWSER_CDP: cdp, ZEFF_CMS_URL: `${url}/typo3/login` } });
  const answers = new Map<number, { code: number; text: string }>();
  readline.createInterface({ input: p.stdout! }).on("line", (l) => {
    const m = JSON.parse(l) as { id: number; code: number; text: string };
    answers.set(m.id, m);
  });
  const ask = async (id: number, cmd: string, args: string[]) => {
    p.stdin!.write(`${JSON.stringify({ id, cmd, args })}\n`);
    for (let n = 0; n < 600 && !answers.has(id); n++) await new Promise((r) => setTimeout(r, 50));
    return answers.get(id)!;
  };
  const loads = backendLoads;
  const info = await ask(1, "page-info", ["778,3024,791"]);
  assert.equal(info.code, 0, info.text);
  assert.match(info.text, /^778\tpage\tPresse\tAbnahme Kunde › Presse$/m);
  assert.match(info.text, /^3024\tNOT THERE$/m);
  assert.match(info.text, /^791\tfolder\tPressemitteilungen\tAbnahme Kunde › Presse › Pressemitteilungen$/m);
  const tree = await ask(2, "tree", ["743", "3"]);
  assert.equal(tree.code, 0, tree.text);
  assert.match(tree.text, /^778\tpage\tPresse$/m);
  assert.match(tree.text, /^ {2}791\tfolder\tPressemitteilungen$/m);
  assert.match(tree.text, /^ {2}831\tpage\tPressemitteilung$/m);
  const found = await ask(3, "pages", ["Presse | Nirgends"]);
  assert.match(found.text, /“Presse”:\n778\tPresse/);
  assert.match(found.text, /No page with “Nirgends”/);
  const bad = await ask(4, "nonsense", []);
  assert.equal(bad.code, 2);
  assert.equal(backendLoads - loads, 1, "the backend loaded once for all four");
  p.stdin!.end();
  await new Promise((r) => p.on("exit", r));
  // (its tab closed at the end — the QA browser's home tab stays)
  const wb = await import("@/lib/web/warm-browser");
  assert.equal((await wb.warmBrowser("typo3-d")).context.pages().length, 1);
});
