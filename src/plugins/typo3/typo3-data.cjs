#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- a plain node script */
// Test content in a TYPO3 backend without clicking through its forms — for an agent testing on a test system (the TYPO3 plugin tells it
// to use this). It works in the QA browser Zeff keeps signed in (ZEFF_BROWSER_CDP, the backend at ZEFF_CMS_URL): a tab of its own, TYPO3's
// own record saving (the DataHandler, its backend route "record_process") called from there — as the signed-in editor, with their rights.
//
//   node typo3-data.cjs pages <text>                  pages whose title has <text>: uid and title
//   node typo3-data.cjs children <uid>                a page's subpages: uid, page or folder, title
//   node typo3-data.cjs tree <uid> [depth]            a page's subtree at once (depth 1–4, default 2): uid, kind, title, indented
//   node typo3-data.cjs page-info <uid>[,<uid>…]      pages by uid at once: there or not, kind, title, its path in the tree
//   node typo3-data.cjs record <table> <uid> [--fields a,b]   a record's real fields (only those named, with --fields)
//   node typo3-data.cjs content <pageUid>             a page's content elements (uid, label, hidden) and its address on the website
//   node typo3-data.cjs write <file.json>             {"data": {...}, "cmd": {...}} as TYPO3's DataHandler takes them; new records "NEW1" …
//   node typo3-data.cjs hide-page <uid>               a page hidden (not deleted)
//   node typo3-data.cjs delete <table> <uid>          a record deleted
//   node typo3-data.cjs clear-cache <pageUid>         the page's cache cleared
//   node typo3-data.cjs serve                         one session for many commands: JSON lines {id, cmd, args} in, {id, code, text} out —
//                                                     connected and the backend loaded once (the MCP server keeps it; each call alone took a
//                                                     whole backend load, and a run of lookups timed out)
//   (pages: several texts at once, separated by " | ")
//
// Exit codes: 0 done, 1 failed (said why), 2 wrong call, 3 not signed in (the agent reports "Zugang falsch: backend <address>").
const { chromium } = require("playwright-core");
const fs = require("node:fs");

const [CLI_CMD, ...CLI_ARGS] = process.argv.slice(2);
const CDP = process.env.ZEFF_BROWSER_CDP;
const CMS = process.env.ZEFF_CMS_URL;
const USAGE = "usage: node typo3-data.cjs pages <text>[ | <text>…] | children <uid> | tree <uid> [depth] | page-info <uid>[,<uid>…] | content <pageUid> | record <table> <uid> [--fields a,b] | record <table> new <pid> [CType] | write <file.json> | hide-page <uid> | delete <table> <uid> | clear-cache <pageUid> | serve";

/** Stops with what went wrong (the tab closed first — the QA browser stays). */
class Stop extends Error {
  constructor(msg, code) {
    super(msg);
    this.code = code;
  }
}
const fail = (msg, code = 1) => {
  throw new Stop(msg, code);
};

/** The backend's base: the CMS address up to its "/typo3/". */
function backendBase(url) {
  const u = new URL(url);
  const at = u.pathname.toLowerCase().indexOf("/typo3/");
  u.pathname = at >= 0 ? u.pathname.slice(0, at + "/typo3/".length) : "/typo3/";
  u.search = "";
  u.hash = "";
  return u.toString();
}

/** {data: {pages: {NEW1: {title: "x"}}}} → data[pages][NEW1][title]=x — as a form sends it. */
function formOf(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    // (left out: no "cmd" given is none — an empty "cmd=" TYPO3 13.4 refuses: "Command array must be shaped …")
    if (v === undefined) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v !== null && typeof v === "object") formOf(v, key, out);
    else out.append(key, v === null || v === undefined ? "" : String(v));
  }
  return out;
}

/** A select's options for its line in `record`: the values it takes (a few named, else how many); none offered said so. */
function optionsNote(opts) {
  if (!opts) return "";
  if (!opts.length) return "  (a select offering no values — filled from elsewhere, e.g. a search index's schema: nothing saved here sticks)";
  return opts.length <= 15 ? `  (values: ${opts.join(", ")})` : `  (${opts.length} values)`;
}

/** The leaves of a nested field ({"pi_flexform": {"data": …}}) as the backend form names them: pi_flexform[data][…][vDEF] → value. */
function leavesOf(obj, prefix, out = {}) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = `${prefix}[${k}]`;
    if (v !== null && typeof v === "object") leavesOf(v, key, out);
    else if (v !== undefined) out[key] = v === null ? "" : String(v);
  }
  return out;
}
/** A path with a section's element ids left out — the key you gave a new element is not the id TYPO3 keeps it under. */
const sectionless = (p) => p.replace(/\[el\]\[[^\]]+\](?=\[[^\]]+\]\[el\])/g, "[el][*]");
/** Whether TYPO3 kept a value as sent: a page given as 12 is kept as "pages_12". */
const kept = (sent, has) => sent === has || has === `pages_${sent}` || has.replace(/^[a-z_]+_(\d+)$/, "$1") === sent || has.split(",").includes(sent);

/**
 * The session: the QA browser connected, a tab of its own on the backend, its AJAX routes read — once, for every command after it (in
 * "serve"); only its tab is closed at the end, the QA browser stays signed in. Lost (the tab or the browser gone): made again.
 */
let held = null;
async function session() {
  if (held && !held.page.isClosed()) return held;
  if (!CDP) fail("ZEFF_BROWSER_CDP is not set — there is no QA browser to work in.", 2);
  if (!CMS) fail("ZEFF_CMS_URL is not set — the TYPO3 backend's address is missing.", 2);
  const base = backendBase(CMS);
  const browser = held?.browser?.isConnected() ? held.browser : await chromium.connectOverCDP(CDP);
  const page = await browser.contexts()[0].newPage();
  try {
    // (not "load": a backend asset that never finishes held every call up to its 60 s)
    await page.goto(base, { waitUntil: "domcontentloaded", timeout: 60_000 });
    if (await page.locator("input[type='password']").filter({ visible: true }).count()) fail(`Not signed in — the backend shows its login. Zugang falsch: backend ${base}`, 3);
    const urls = await ajaxUrls(page);
    held = { browser, page, base, urls, uidSearch: undefined };
    return held;
  } catch (e) {
    await page.close().catch(() => undefined);
    throw e;
  }
}
async function closeSession() {
  if (held) await held.page.close().catch(() => undefined);
  held = null;
}
/** A session lost on the way — the tab, the page's scripts or the connection gone: worth one more try in a new one. */
const lostSession = (e) => !(e instanceof Stop) && /Target (page, context or browser )?(has been )?closed|Execution context was destroyed|detached|has been disconnected|WebSocket|ECONNRESET|ECONNREFUSED|Navigation failed because page was closed/i.test(String(e && e.message));

/** One command, its lines said through `say`. */
async function runCommand(cmd, args, say) {
  if (!cmd) fail(USAGE, 2);
  {
    const { page, base, urls } = await session();
    const post = (params) =>
      page.evaluate(
        async ({ url, body }) => {
          const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-requested-with": "XMLHttpRequest" }, body, credentials: "same-origin" });
          const text = await r.text();
          // (an error page: its words, not its markup — TYPO3's exception page says the exception, its message and where)
          let said = text;
          if (/html/i.test(r.headers.get("content-type") || "") || /^\s*</.test(text)) {
            const doc = new DOMParser().parseFromString(text, "text/html");
            doc.querySelectorAll("script, style, head").forEach((x) => x.remove());
            said = (doc.body?.innerText || doc.body?.textContent || text).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
          }
          return { status: r.status, text, said };
        },
        { url: urls.record_process, body: params.toString() },
      );
    const process_ = async (payload) => {
      if (!urls.record_process) fail("This TYPO3 has no route “record_process” — make the content in the backend's forms instead.");
      const r = await post(formOf(payload));
      let json = null;
      try {
        json = JSON.parse(r.text);
      } catch {
        // (not TYPO3's answer — a login page, an error page)
      }
      const signedOut = /type=["']password["']|typo3-login-form/i.test(r.text);
      if (!json)
        fail(
          signedOut
            ? `TYPO3 answered ${r.status} with its login — not signed in. Zugang falsch: backend ${base}`
            : `TYPO3 answered ${r.status} — an error while saving (nothing or only part may be saved: look with \`content\`). What TYPO3 says:\n${r.said.slice(0, 2500)}\n\nThe data sent (as TYPO3 got it):\n${formOf(payload).toString().split("&").map((s) => decodeURIComponent(s.replace(/\+/g, " "))).join("\n").slice(0, 2500)}`,
          signedOut ? 3 : 1,
        );
      const msgs = (json.messages ?? []).map((m) => `${m.title ? `${m.title}: ` : ""}${m.message ?? ""}`.trim()).filter(Boolean);
      if (json.hasErrors) fail(`TYPO3 refused: ${msgs.join(" | ") || "(no message)"}`);
      return msgs;
    };
    const pages = async (text) => {
      if (!urls.page_tree_filter) fail("This TYPO3 has no route “page_tree_filter” — look the page up in the page tree instead.");
      const sep = urls.page_tree_filter.includes("?") ? "&" : "?";
      const r = await page.evaluate(async (u) => {
        const res = await fetch(u, { credentials: "same-origin", headers: { "x-requested-with": "XMLHttpRequest" } });
        return { status: res.status, text: await res.text() };
      }, `${urls.page_tree_filter}${sep}q=${encodeURIComponent(text)}`);
      let list;
      try {
        list = JSON.parse(r.text);
      } catch {
        fail(`The page search answered ${r.status} without a list.`);
      }
      const nodes = Array.isArray(list) ? list : (list.nodes ?? list.items ?? []);
      return nodes
        .map((n) => ({ uid: Number(n.recordId ?? n.identifier ?? n.uid), title: String(n.name ?? n.title ?? ""), depth: n.depth ?? null }))
        .filter((n) => Number.isFinite(n.uid) && n.uid > 0 && n.title.toLowerCase().includes(text.toLowerCase()));
    };

    /** Pages found by their uid in the page tree's search — whether this TYPO3's search takes a uid is checked once (with a page that is there). */
    const searchesUids = async () => {
      if (held.uidSearch !== undefined) return held.uidSearch;
      const top = await children(0).catch(() => []);
      const probe = top.find((p) => p.uid > 0);
      held.uidSearch = probe ? (await filtered(String(probe.uid)).catch(() => [])).some((n) => n.uid === probe.uid) : false;
      return held.uidSearch;
    };
    /** The page tree's search as it answers: its nodes in tree order, each with its depth (ancestors before it). */
    const filtered = async (q) => {
      if (!urls.page_tree_filter) fail("This TYPO3 has no route “page_tree_filter”.");
      const sep = urls.page_tree_filter.includes("?") ? "&" : "?";
      const text = await page.evaluate(async (u) => (await fetch(u, { credentials: "same-origin", headers: { "x-requested-with": "XMLHttpRequest" } })).text(), `${urls.page_tree_filter}${sep}q=${encodeURIComponent(q)}`);
      let list;
      try {
        list = JSON.parse(text);
      } catch {
        fail("The page search answered without a list.");
      }
      const nodes = Array.isArray(list) ? list : (list.nodes ?? list.items ?? []);
      return nodes.map((n) => ({ uid: Number(n.recordId ?? n.identifier ?? n.uid), title: String(n.name ?? n.title ?? ""), depth: Number(n.depth ?? 0), doktype: n.doktype, hidden: !!(n.hidden ?? n.overlayIcon?.includes?.("hidden")) }));
    };
    const kindOf = (d) => (Number(d) === 254 ? "folder" : Number(d) === 1 ? "page" : Number(d) === 4 ? "shortcut" : Number(d) === 199 ? "separator" : d === undefined || d === null ? "?" : `doktype ${d}`);

    /** A page's subpages (uid, kind, title) — from the page tree. */
    const children = async (uid) => {
      if (!urls.page_tree_data) fail("This TYPO3 has no route “page_tree_data”.");
      const sep = urls.page_tree_data.includes("?") ? "&" : "?";
      const r = await page.evaluate(async (u) => (await fetch(u, { credentials: "same-origin" })).text(), `${urls.page_tree_data}${sep}parent=${encodeURIComponent(uid)}&depth=1`);
      let list = [];
      try {
        list = JSON.parse(r);
      } catch {
        fail("The page tree answered without a list.");
      }
      return list.filter((n) => String(n.identifier) !== String(uid) && String(n.parentIdentifier ?? "") === String(uid)).map((n) => ({ uid: Number(n.identifier), doktype: n.doktype, title: n.name }));
    };
    /** A page as the backend's page module shows it: its content elements (uid, label, hidden) and its address on the website. */
    const layout = async (uid) => {
      const tab = await page.context().newPage();
      try {
        // (not "load": the form or page module is what is waited for, below — an asset that never finishes held the call up to 60 s)
        await tab.goto(`${base}module/web/layout?id=${encodeURIComponent(uid)}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        const frame = () => tab.frames().find((f) => /module\/web\/layout\?token=/.test(f.url())) ?? tab.mainFrame();
        await frame().waitForSelector(".module-body, .t3-page-ce, [data-module-name]", { timeout: 15_000 }).catch(() => undefined);
        return await frame().evaluate(() => {
          const kinds = { 254: "folder (not shown on the website)", 1: "page", 4: "shortcut" };
          const view = [...document.querySelectorAll("a")].find((a) => (a.title || "") === "View webpage" || /redirectToFrontend|viewpage/.test(a.getAttribute("data-dispatch-args") || ""));
          let url = null;
          try {
            const args = JSON.parse(view?.getAttribute("data-dispatch-args") || "null");
            const to = args && new URL(args[0], location.href);
            url = to ? (to.searchParams.get("url") ?? to.toString()) : null;
          } catch {
            url = null;
          }
          const folder = /current page is a folder/i.test(document.body.innerText);
          const elements = [...document.querySelectorAll(".t3-page-ce[data-table='tt_content'][data-uid]")].map((e) => ({
            uid: Number(e.dataset.uid),
            label: ((e.querySelector("[id$='-label']") || e).innerText || "").split("\n")[0].replace(/^id=\d+\s*-\s*/, "").trim(),
            hidden: /hidden/.test(e.className) || !!e.querySelector(".t3-page-ce-hidden"),
          }));
          return { folder, kind: folder ? kinds[254] : kinds[1], url, elements };
        });
      } finally {
        await tab.close().catch(() => undefined);
      }
    };

    /**
     * A record as its backend form has it — the truth about its fields, not a guess: each field's real name and value, and its inline
     * children (field → child table → their uids and labels; each one read the same way). `uid` "new": the form of a new one on page `pid`
     * (with `ctype` for tt_content) — the fields such a record has.
     */
    const record = async (table, uid, pid, ctype) => {
      const tab = await page.context().newPage();
      try {
        const q = uid === "new" ? `edit[${table}][${pid}]=new${ctype ? `&defVals[${table}][CType]=${encodeURIComponent(ctype)}` : ""}` : `edit[${table}][${uid}]=edit`;
        await tab.goto(`${base}record/edit?${q}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        const frame = () => tab.frames().find((f) => /record\/edit\?token=/.test(f.url())) ?? tab.mainFrame();
        await frame().waitForSelector("form[name='editform'], .typo3-TCEforms, .alert-danger", { timeout: 20_000 }).catch(() => undefined);
        return await frame().evaluate(({ table, uid }) => {
          const err = document.querySelector(".alert-danger, .callout-danger");
          const fields = {};
          // (a field, or deeper: a FlexForm's — a plugin's settings, pi_flexform[data][<sheet>][lDEF][<setting>][vDEF], its sections' elements too)
          const own = new RegExp(`^data\\[${table}\\]\\[(${uid === "new" ? "NEW[^\\]]*" : uid})\\]\\[([^\\]]+)\\]((?:\\[[^\\]]*\\])*)$`);
          for (const el of document.querySelectorAll("[name^='data[']")) {
            const m = el.getAttribute("name").match(own);
            if (!m || /\[_(TOGGLE|ACTION)\]$/.test(m[3])) continue;
            if ((el.type === "checkbox" || el.type === "radio") && !el.checked) continue;
            fields[m[2] + m[3]] = el.tagName === "SELECT" ? [...el.selectedOptions].map((o) => o.value).join(",") : el.value;
          }
          // (a select's options: the values TYPO3 takes — one it doesn't offer is dropped when saved, without a word)
          const options = {};
          for (const el of document.querySelectorAll("select[name^='data[']")) {
            const m = el.getAttribute("name").match(own);
            if (m) options[m[2] + m[3]] = [...el.options].map((o) => o.value).filter((v) => v !== "");
          }
          const labels = {};
          for (const el of document.querySelectorAll("[data-formengine-input-name]")) {
            const m = el.getAttribute("data-formengine-input-name").match(own);
            const label = el.closest(".form-section, .form-group")?.querySelector("label")?.innerText?.trim();
            if (m && label) labels[m[2] + m[3]] = label.replace(/\s+/g, " ").slice(0, 120);
          }
          // (its inline fields: the containers of its own children — "data-<pid>-<table>-<uid>-<field>-<childTable>-<childUid>_div")
          const inline = {};
          for (const el of document.querySelectorAll(".form-irre-object[id]")) {
            const m = el.id.match(new RegExp(`^data-\\d+-${table}-(${uid === "new" ? "NEW\\w*" : uid})-([a-z0-9_]+)-([a-z0-9_]+)-(\\w+)_div$`, "i"));
            if (!m) continue;
            const [, , field, childTable, childUid] = m;
            (inline[field] ??= { table: childTable, children: [] }).children.push({ uid: childUid, label: (el.querySelector(".form-irre-header-cell, .form-irre-header")?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 80) });
          }
          for (const el of document.querySelectorAll("[id$='_records'], .form-irre-container, typo3-formengine-container-inline")) {
            const m = (el.id || el.getAttribute("identifier") || "").replace(/_records$/, "").match(new RegExp(`^data-\\d+-${table}-(${uid === "new" ? "NEW\\w*" : uid})-([a-z0-9_]+)$`, "i"));
            if (m && !inline[m[2]]) inline[m[2]] = { table: "?", children: [] };
          }
          return { error: err ? err.innerText.trim().slice(0, 300) : null, fields, labels, inline, options };
        }, { table, uid });
      } finally {
        await tab.close().catch(() => undefined);
      }
    };

    if (cmd === "record") {
      if (!args[0] || !args[1] || (args[1] === "new" && !args[2])) fail(USAGE, 2);
      const fi = args.indexOf("--fields");
      const only = fi >= 0 ? String(args[fi + 1] ?? "").split(",").map((x) => x.trim()).filter(Boolean) : null;
      if (fi >= 0) args.splice(fi, 2);
      const r = await record(args[0], args[1], args[2], args[3]);
      if (r.error && !Object.keys(r.fields).length) fail(`The backend shows: ${r.error}`);
      // (only the fields asked for — a field and its FlexForm settings by its name: "pi_flexform" gives all of its settings)
      if (only) {
        const keep = (k) => only.some((o) => k === o || k.startsWith(`${o}[`));
        for (const k of Object.keys(r.fields)) if (!keep(k)) delete r.fields[k];
        for (const k of Object.keys(r.inline)) if (!keep(k)) delete r.inline[k];
      }
      say(`${args[0]} ${args[1] === "new" ? `(new, on page ${args[2]}${args[3] ? `, CType ${args[3]}` : ""})` : args[1]} — its fields (the names to use in write):`);
      for (const [k, v] of Object.entries(r.fields)) if (!(k in r.inline)) say(`  ${k}${r.labels[k] ? `  [${r.labels[k]}]` : ""} = ${JSON.stringify(String(v).slice(0, 160))}${optionsNote(r.options[k])}`);
      for (const [k, v] of Object.entries(r.inline)) {
        say(`  ${k}  → inline children in table ${v.table}${r.labels[k] ? `  [${r.labels[k]}]` : ""}: ${v.children.length ? v.children.map((c) => `${c.uid} “${c.label}”`).join(", ") : "none"}`);
      }
      if (Object.keys(r.fields).some((k) => k.includes("[")))
        say('  (a field with [..]: a plugin\'s FlexForm setting — written nested in its field as the path says, e.g. {"pi_flexform": {"data": {"sQuery": {"lDEF": {"search.query.sortBy": {"vDEF": "…"}}}}}}; a section\'s new element under a key of your own instead of its id)');
      if (Object.keys(r.inline).length) say(`  (a child: node typo3-data.cjs record <its table> <its uid> — new children: NEW keys listed in the parent's field, in order, each with "sorting")`);
    } else if (cmd === "children") {
      if (!args[0]) fail(USAGE, 2);
      const list = await children(args[0]);
      if (!list.length) say(`No subpages under ${args[0]}.`);
      for (const p of list) say(`${p.uid}\t${p.doktype === 254 ? "folder" : p.doktype === 1 ? "page" : `doktype ${p.doktype}`}\t${p.title}`);
    } else if (cmd === "tree") {
      if (!args[0]) fail(USAGE, 2);
      const depth = Math.min(4, Math.max(1, Number(args[1]) || 2));
      let n = 0;
      const walk = async (uid, d) => {
        for (const p of await children(uid)) {
          if (++n > 400) return;
          say(`${"  ".repeat(d)}${p.uid}\t${kindOf(p.doktype)}\t${p.title}`);
          if (d + 1 < depth) await walk(p.uid, d + 1);
        }
      };
      say(`Tree under ${args[0]} (depth ${depth}):`);
      await walk(args[0], 0);
      if (n === 0) say("  No subpages.");
      if (n > 400) say("  … cut at 400 pages — look deeper with a smaller subtree.");
    } else if (cmd === "page-info") {
      const uids = args.join(",").split(/[\s,]+/).map(Number).filter((u) => Number.isInteger(u) && u > 0).slice(0, 60);
      if (!uids.length) fail(USAGE, 2);
      const bySearch = await searchesUids();
      for (const uid of uids) {
        let line = null;
        if (bySearch) {
          const nodes = await filtered(String(uid));
          const at = nodes.findIndex((x) => x.uid === uid);
          if (at >= 0) {
            const hit = nodes[at];
            const path = [];
            let depth = hit.depth;
            for (let i = at - 1; i >= 0 && depth > 0; i--) if (nodes[i].depth < depth) { path.unshift(nodes[i].title); depth = nodes[i].depth; }
            line = `${uid}\t${kindOf(hit.doktype)}\t${hit.title}${hit.hidden ? "  (hidden)" : ""}\t${[...path, hit.title].join(" › ")}`;
          } else line = `${uid}\tNOT THERE`;
        } else {
          const r = await record("pages", String(uid)).catch((e) => ({ error: String(e.message || e), fields: {} }));
          line = !Object.keys(r.fields).length ? `${uid}\tNOT THERE${r.error && !/not found/i.test(r.error) ? ` (${r.error.slice(0, 120)})` : ""}` : `${uid}\t${kindOf(r.fields.doktype)}\t${r.fields.title ?? ""}${r.fields.hidden === "1" ? "  (hidden)" : ""}\tparent ${r.fields.pid ?? "?"}${r.fields.slug ? `\t${r.fields.slug}` : ""}`;
        }
        say(line);
      }
    } else if (cmd === "content") {
      if (!args[0]) fail(USAGE, 2);
      const l = await layout(args[0]);
      say(`Page ${args[0]}: ${l.kind}${l.url ? ` — on the website: ${l.url}` : ""}`);
      if (l.folder) say("  A folder holds no content shown on the website — put test content on a page (doktype 1) below it.");
      if (!l.elements.length) say("  No content elements.");
      for (const e of l.elements) say(`  ${e.uid}\t${e.label}${e.hidden ? "  (hidden)" : ""}`);
    } else if (cmd === "pages") {
      if (!args[0]) fail(USAGE, 2);
      for (const text of args.join(" ").split(/\s+\|\s+/).map((x) => x.trim()).filter(Boolean)) {
        const found = await pages(text);
        if (!found.length) say(`No page with “${text}” in its title.`);
        else if (/\s\|\s/.test(args.join(" "))) say(`“${text}”:`);
        for (const p of found) say(`${p.uid}\t${p.title}`);
      }
    } else if (cmd === "write") {
      if (!args[0]) fail(USAGE, 2);
      const payload = JSON.parse(args[0] === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(args[0], "utf8"));
      if (!payload.data && !payload.cmd) fail('The file has neither "data" nor "cmd".', 2);
      // (umlauts lost on the way — a script piped through PowerShell turns "ü" into "?" or "�", a file read in the wrong encoding into "Ã¼": not saved like that)
      const broken = JSON.stringify(payload).match(/[^"]{0,20}(�|[A-Za-zÄÖÜäöüß]\?[a-zäöüß]{2,}(?![a-zäöüß]*[=&])|Ã[\u0080-¿¤¶¼Ÿ„–œ]|â€[™œ“”\u009d])[^"]{0,20}/);
      if (broken) fail(`The text looks broken (umlauts lost): “${broken[0]}” — write the JSON file as UTF-8 with an editor or the Write tool, not through a PowerShell pipe; or write umlauts as \\u00fc.`, 2);
      // (the records with nested values — a plugin's settings: read back after saving, as TYPO3 drops what it doesn't take without a word.
      // Their uids: a number given, or the new ones on their page — what wasn't there before, in the order sent)
      const nested = [];
      for (const [table, recs] of Object.entries(payload.data ?? {}))
        for (const [key, rec] of Object.entries(recs ?? {}))
          for (const [field, v] of Object.entries(rec ?? {})) if (v && typeof v === "object") nested.push({ table, key, pid: rec.pid, leaves: leavesOf(v, field) });
      const before = new Map();
      for (const n of nested) if (n.key.startsWith("NEW") && n.table === "tt_content" && /^\d+$/.test(String(n.pid)) && !before.has(String(n.pid))) before.set(String(n.pid), new Set((await layout(String(n.pid)).catch(() => ({ elements: [] }))).elements.map((e) => String(e.uid))));
      const msgs = await process_({ data: payload.data, cmd: payload.cmd });
      say("Saved.");
      for (const m of msgs) say(`  ${m}`);
      const newOn = new Map();
      for (const n of nested) {
        let uid = n.key.startsWith("NEW") ? null : n.key;
        if (!uid && n.table === "tt_content" && before.has(String(n.pid))) {
          if (!newOn.has(String(n.pid))) newOn.set(String(n.pid), (await layout(String(n.pid)).catch(() => ({ elements: [] }))).elements.map((e) => String(e.uid)).filter((u) => !before.get(String(n.pid)).has(u)).sort((a, b) => a - b));
          uid = newOn.get(String(n.pid)).shift() ?? null;
        }
        if (!uid) {
          say(`  ${n.table} ${n.key}: not checked (its uid isn't known — look with record ${n.table} <uid>)`);
          continue;
        }
        const r = await record(n.table, uid).catch(() => null);
        if (!r) continue;
        const has = Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [sectionless(k), v]));
        const opts = Object.fromEntries(Object.entries(r.options).map(([k, v]) => [sectionless(k), v]));
        const lost = Object.entries(n.leaves).filter(([p, v]) => !kept(v, String(has[sectionless(p)] ?? "")));
        if (!lost.length) say(`  ${n.table} ${uid} (${n.key}): its settings kept as sent ✓`);
        for (const [p, v] of lost) {
          const o = opts[sectionless(p)];
          const why = o ? (o.length ? ` — the select offers only: ${o.slice(0, 15).join(", ")}${o.length > 15 ? " …" : ""}` : " — the select offers no values here (they come from elsewhere, e.g. a search index's schema — not reachable from this system?)") : !(sectionless(p) in has) ? " — no such setting in its form (name or sheet wrong? look with record)" : "";
          say(`  ⚠ ${n.table} ${uid} (${n.key}): ${p} NOT kept — sent ${JSON.stringify(v)}, TYPO3 has ${JSON.stringify(has[sectionless(p)] ?? null)}${why}`);
        }
      }
      // (the new pages' uids — TYPO3's answer doesn't say them: found by their title, the newest one not taken by another of this write;
      // older pages with the same title are named apart, so the new one is never mistaken for them)
      const taken = new Set();
      for (const [key, rec] of Object.entries(payload.data?.pages ?? {})) {
        if (!key.startsWith("NEW") || !rec?.title) continue;
        const hit = await pages(rec.title).catch(() => []);
        const same = hit.filter((p) => p.title === rec.title).map((p) => Number(p.uid)).sort((a, b) => b - a);
        const uid = same.find((u) => !taken.has(u));
        if (uid) taken.add(uid);
        const older = same.filter((u) => u !== uid && !taken.has(u));
        say(`  ${key} → ${uid ? `page ${uid}` : "(uid not found — look in the page tree)"}  “${rec.title}”${older.length ? `  (other pages with this title: ${older.join(", ")})` : ""}`);
      }
    } else if (cmd === "hide-page") {
      if (!args[0]) fail(USAGE, 2);
      await process_({ data: { pages: { [args[0]]: { hidden: 1 } } } });
      say(`Page ${args[0]} hidden.`);
    } else if (cmd === "delete") {
      if (!args[0] || !args[1]) fail(USAGE, 2);
      await process_({ cmd: { [args[0]]: { [args[1]]: { delete: 1 } } } });
      say(`${args[0]} ${args[1]} deleted.`);
    } else if (cmd === "clear-cache") {
      if (!args[0]) fail(USAGE, 2);
      if (!urls.record_process) fail("This TYPO3 has no route “record_process”.");
      const r = await post(new URLSearchParams({ cacheCmd: args[0] }));
      say(r.status < 400 ? `Cache of ${args[0]} cleared.` : `Clearing the cache answered ${r.status}.`);
    } else fail(USAGE, 2);
  }
}

/** A command in the session — lost on the way: once more in a new one. */
async function runOnce(cmd, args, say) {
  try {
    return await runCommand(cmd, [...args], say);
  } catch (e) {
    if (!lostSession(e)) throw e;
    await closeSession();
    return runCommand(cmd, [...args], say);
  }
}

const errorText = (e) => (e instanceof Stop ? e.message : String(e && e.message ? e.message.split("\n")[0] : e));

if (CLI_CMD === "serve") {
  // (one command at a time, in order: the tab is one)
  let chain = Promise.resolve();
  const rl = require("node:readline").createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      const out = [];
      let code = 0;
      try {
        await runOnce(String(m.cmd ?? ""), (m.args ?? []).map(String), (x) => out.push(String(x)));
      } catch (e) {
        code = e instanceof Stop ? e.code : 1;
        out.push(errorText(e));
        // (not signed in, or something else wrong with the tab: the next command starts a new session)
        if (code === 3 || !(e instanceof Stop)) await closeSession();
      }
      process.stdout.write(`${JSON.stringify({ id: m.id, code, text: out.join("\n") })}\n`);
    });
  });
  rl.on("close", () => {
    void chain.then(closeSession).then(() => process.exit(0));
  });
} else {
  runOnce(CLI_CMD, CLI_ARGS, (x) => console.log(x))
    .then(async () => {
      await closeSession();
      process.exit(0);
    })
    .catch(async (e) => {
      await closeSession();
      console.error(errorText(e));
      process.exit(e instanceof Stop ? e.code : 1);
    });
}

/** The backend's AJAX routes (with their tokens) as its page has them: TYPO3.settings.ajaxUrls — in the page, else in its source. */
async function ajaxUrls(page) {
  const fromJs = await page
    .waitForFunction(() => {
      const s = (window.TYPO3 && window.TYPO3.settings) || (window.top && window.top.TYPO3 && window.top.TYPO3.settings);
      return s && s.ajaxUrls && s.ajaxUrls.record_process ? s.ajaxUrls : null;
    }, null, { timeout: 15_000 })
    .then((h) => h.jsonValue())
    .catch(() => null);
  if (fromJs) return fromJs;
  const html = await page.content();
  const one = (name) => {
    const m = html.match(new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
    return m ? JSON.parse(`"${m[1]}"`) : null;
  };
  return { record_process: one("record_process"), page_tree_filter: one("page_tree_filter"), page_tree_data: one("page_tree_data") };
}
