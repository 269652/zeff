#!/usr/bin/env node
/**
 * A Personal Access Token made in the automation Chrome, where you signed in to Jira (and Confluence) yourself — single sign-on, MFA,
 * whatever your company has: a tab on the site asks who is signed in (its own REST API, your session) and makes the token there
 * (POST /rest/pat/latest/tokens — Jira and Confluence Data Center / Server), named for Zeff. Nothing is typed, nothing is read off a page.
 *
 *   node src/plugins/jira/browser-token.mjs '{"targets":[{"key":"jira","base":"https://jira.example.com"}],"name":"Zeff","days":365}'
 *
 * Prints JSON { results: { <key>: { ok, token?, user?, signin?, error? } } } — the token only there (never logged). The account's
 * automation Chrome comes from the environment (lib/drivers automationEnv: CHRONO_CDP_ENDPOINT). Called by the Jira plugin's setup step.
 */
import { connectToChrome } from "../../../scripts/chrome-cdp.mjs";

const CDP = process.env.CHRONO_CDP_ENDPOINT || "http://127.0.0.1:9222";
const originOf = (u) => {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/** Runs IN a tab of the site: who is signed in, then the token (tried with a year, three months, then the site's own default). Self-contained. */
async function makeToken({ base, kind, name, days }) {
  const me = await fetch(`${base}${kind === "confluence" ? "/rest/api/user/current" : "/rest/api/2/myself"}`, { credentials: "same-origin", headers: { accept: "application/json" } }).catch((e) => ({ ok: false, status: 0, error: String(e) }));
  if (!me.ok) return me.status === 401 || me.status === 403 ? { signin: true } : { error: `${base} answered ${me.status || me.error}` };
  const who = await me.json().catch(() => ({}));
  if (who.type === "anonymous" || (!who.name && !who.username && !who.displayName)) return { signin: true };
  let last = "";
  for (const expirationDuration of [days, 90, undefined]) {
    const r = await fetch(`${base}/rest/pat/latest/tokens`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json", "X-Atlassian-Token": "no-check" },
      body: JSON.stringify(expirationDuration ? { name, expirationDuration } : { name }),
    });
    if (r.ok) {
      const j = await r.json().catch(() => ({}));
      if (j.rawToken) return { token: j.rawToken, user: who.displayName || who.name || who.username || "" };
      return { error: "The site made no token (it answered without one)." };
    }
    last = `${r.status} ${(await r.text().catch(() => "")).slice(0, 160)}`;
    // (a 404: this site has no personal access tokens — Cloud, or a version before them; nothing else to try)
    if (r.status === 404 || r.status === 401 || r.status === 403) break;
  }
  return { error: `The token wasn't made: ${last}` };
}

async function main() {
  const args = JSON.parse(process.argv[2] || "{}");
  const name = String(args.name || "Zeff").slice(0, 100);
  const days = Math.max(1, Math.min(365, Number(args.days) || 365));
  const targets = (Array.isArray(args.targets) ? args.targets : []).filter((t) => t && originOf(t.base));
  const results = {};
  const browser = await connectToChrome(CDP, { launchUrls: [] });
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error("The automation Chrome has no window open.");
    for (const t of targets) {
      const base = String(t.base).replace(/\/+$/, "");
      const origin = originOf(base);
      try {
        // A tab on the site (signed in there); none: one opened — a sign-in page there means you still have to sign in.
        let page = context.pages().find((p) => originOf(p.url()) === origin);
        if (!page) {
          page = await context.newPage();
          await page.goto(`${base}/`, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
        }
        if (originOf(page.url()) !== origin) {
          results[t.key] = { ok: false, signin: true };
          continue;
        }
        const r = await page.evaluate(makeToken, { base, kind: t.key === "confluence" ? "confluence" : "jira", name, days });
        results[t.key] = r.token ? { ok: true, token: r.token, user: r.user } : { ok: false, ...(r.signin ? { signin: true } : {}), ...(r.error ? { error: r.error } : {}) };
      } catch (e) {
        results[t.key] = { ok: false, error: String(e?.message || e).split("\n")[0].slice(0, 200) };
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  process.stdout.write(JSON.stringify({ results }));
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ error: String(e?.message || e).split("\n")[0].slice(0, 300) }));
});
