import type { Browser, Page } from "playwright-core";
import { t } from "@/lib/i18n/server";
import { listEnvironments } from "@/lib/repo-environments";
import { signInForms, signInFormOf, type SignInForm } from "@/lib/sign-in-forms";

/**
 * A stored login tried as an agent would use it, from its card's "Test login": the address reached through the HTTP basic auth in front
 * of it, then its sign-in form filled in a browser and sent — TYPO3's (its field ids), else any form with one password field. What each
 * step found comes back; never a password.
 */

export type LoginCheckStep = {
  what: string;
  ok: boolean;
  note: string;
  /** Not ok because the login was turned down (the basic auth's 401, the sign-in form back) — not because the page couldn't be got. */
  refused?: boolean;
};
export type LoginCheck = { ok: boolean; url: string; steps: LoginCheckStep[] };

type Basic = { user: string | null; password: string | null } | null;

const TIMEOUT = 25_000;

const sameHost = (a: string, b: string) => {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
};

/** The address's answer through the basic auth: 401 — the basic auth refused; 404 — no such page; none — not reached. */
async function reach(url: string, basic: Basic): Promise<LoginCheckStep> {
  const what = basic?.user ? t("Address and basic auth") : t("Address");
  try {
    const headers: Record<string, string> = basic?.user ? { Authorization: `Basic ${Buffer.from(`${basic.user}:${basic.password ?? ""}`).toString("base64")}` } : {};
    const r = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(15_000) });
    if (r.status === 401) return { what, ok: false, note: basic?.user ? t("The basic auth “{user}” is refused (401) — its password is wrong, or the address wants another one.", { user: basic.user }) : t("The address asks for a basic auth (401) — none is stored for it.") };
    if (r.status === 404) return { what, ok: false, note: t("Not found (404) — the address is wrong.") };
    if (r.status >= 500) return { what, ok: false, note: t("The server answers with an error ({status}).", { status: String(r.status) }) };
    return { what, ok: true, note: basic?.user ? t("Reached with the basic auth “{user}” ({status}).", { user: basic.user, status: String(r.status) }) : t("Reached ({status}).", { status: String(r.status) }) };
  } catch (e) {
    return { what, ok: false, note: t("Not reached: {why}", { why: e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e) }) };
  }
}

// (a backend Zeff has no entry for — lib/sign-in-forms.ts: the visible fields of the password's form)
const USER = "input[name='username'], input[autocomplete='username'], input[type='email'], input[name*='user' i], input[name*='login' i], input[type='text']";
const PASS = "input[type='password']";
const SUBMIT = "button[type='submit'], input[type='submit']";
const ERROR = ".alert-danger, .callout-danger, [role='alert']";

/**
 * The sign-in form filled and sent in a browser of its own (an empty profile, closed afterwards). `cms`: the environment's (its entry's
 * fields used as they are); none, or not that page: the page's own kind found by its entry's mark, else the visible fields.
 */
async function signIn(url: string, basic: Basic, login: { user: string; password: string }, launch: () => Promise<Browser>, /** A window that failed stays open this long — to see why. */ lingerMs = 0, cms: string | null = null): Promise<LoginCheckStep> {
  const what = t("Sign-in “{user}”", { user: login.user });
  // (the kinds of backend the plugins bring — loaded before the browser's clock runs: the first time takes a moment)
  const browser = await launch();
  const limit = setTimeout(() => void browser.close().catch(() => undefined), TIMEOUT + 10_000 + lingerMs);
  let r: LoginCheckStep | null = null;
  try {
    r = await fill();
    return r;
  } finally {
    clearTimeout(limit);
    if (lingerMs && !r?.ok && browser.isConnected()) await new Promise((res) => setTimeout(res, lingerMs));
    await browser.close().catch(() => undefined);
  }
  async function fill(): Promise<LoginCheckStep> {
  try {
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false, ...(basic?.user ? { httpCredentials: { username: basic.user, password: basic.password ?? "", origin: new URL(url).origin } } : {}) });
    const page = await context.newPage();
    return await signInOnPage(page, url, login, cms);
  } catch (e) {
    return { what, ok: false, note: browser.isConnected() ? (e instanceof Error ? e.message.split("\n")[0] : String(e)) : t("It took too long (over {s} s).", { s: String((TIMEOUT + 10_000) / 1000) }) };
  }
  }
}

/**
 * The sign-in at `url` in a tab: opened, filled (the CMS's fields, lib/sign-in-forms.ts), sent, its answer read. `signedInIfNoForm`: a page
 * without a sign-in form counts as signed in (a browser that kept its sign-in lands in the backend).
 */
export async function signInOnPage(page: Page, url: string, login: { user: string; password: string }, cms: string | null = null, opts: { signedInIfNoForm?: boolean } = {}): Promise<LoginCheckStep> {
  const what = t("Sign-in “{user}”", { user: login.user });
  try {
    // (a navigation cut off — the tab still going somewhere, a redirect of the backend's own: ERR_ABORTED — tried once more, settled first)
    const go = () => page.goto(url, { waitUntil: "domcontentloaded", timeout: TIMEOUT });
    const res = await go().catch(async (e) => {
      if (!/ERR_ABORTED|interrupted by another navigation|frame was detached/i.test(String(e))) throw e;
      await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(1000);
      return go();
    });
    if (res?.status() === 401) return { what, ok: false, refused: true, note: t("The browser was refused by the basic auth (401).") };
    // (only what can be seen: a page keeps hidden fields too — TYPO3 its "login_status", "loginRefresh", "userident", others a honeypot)
    const anyPass = page.locator(PASS).filter({ visible: true }).first();
    // (the form as soon as it is there — a page that builds it with script gets a few seconds)
    await anyPass.waitFor({ state: "visible", timeout: opts.signedInIfNoForm ? 4000 : 8000 }).catch(() => undefined);
    if (!(await anyPass.isVisible().catch(() => false))) {
      if (opts.signedInIfNoForm && res && res.status() < 400) return { what, ok: true, note: t("Signed in already — {title}", { title: (await page.title().catch(() => "")).slice(0, 80) || page.url() }) };
      return { what, ok: false, note: t("No sign-in form on {url} — is it the backend's login page?", { url: page.url() }) };
    }
    // (the kind of backend: the environment's CMS — when its page is that one —, else the one whose mark the page has; the kinds from the plugins that are on)
    const named = signInFormOf(cms);
    const on = async (f: SignInForm) => (await page.locator(f.detect).count().catch(() => 0)) > 0;
    let kind: SignInForm | null = named && (await on(named)) ? named : null;
    for (const f of signInForms()) if (!kind && (await on(f))) kind = f;
    const form = page.locator("form").filter({ has: anyPass });
    const pick = async (sel: string) => {
      const inForm = form.locator(sel).filter({ visible: true }).first();
      return (await inForm.count().catch(() => 0)) ? inForm : page.locator(sel).filter({ visible: true }).first();
    };
    const user = kind ? page.locator(kind.user) : await pick(USER);
    const pass = kind ? page.locator(kind.password) : anyPass;
    const error = kind ? kind.error : ERROR;
    if (!(await user.count().catch(() => 0))) return { what, ok: false, note: t("The sign-in form on {url} has no field for the user that can be seen.", { url: page.url() }) };
    // (the page's own scripts ready first — TYPO3's copies the password into its hidden field on submit)
    await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => undefined);
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => undefined);
    await user.fill(login.user, { timeout: 5000 });
    await pass.fill(login.password, { timeout: 5000 });
    // (and that hidden field filled here as well: sent before its script was ready, it would be empty — refused whatever the password)
    if (kind?.passwordAlso) await page.locator(kind.passwordAlso).evaluate((el, v) => ((el as HTMLInputElement).value = v), login.password).catch(() => undefined);
    const before = page.url();
    const submit = kind ? page.locator(kind.submit) : await pick(SUBMIT);
    await ((await submit.isVisible().catch(() => false)) ? submit.click({ timeout: 5000 }) : pass.press("Enter"));
    // (signed in: the form gone — TYPO3 goes on to its backend; refused: the form back, mostly with a message — whichever comes first)
    await Promise.race([
      page.waitForURL((u) => u.toString() !== before, { timeout: TIMEOUT }).catch(() => undefined),
      page.locator(error).filter({ visible: true }).first().waitFor({ state: "visible", timeout: TIMEOUT }).catch(() => undefined),
      pass.waitFor({ state: "detached", timeout: TIMEOUT }).catch(() => undefined),
    ]);
    await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => undefined);
    // (a refused sign-in often shows its message a moment after the page is there)
    await page.locator(`${error}, ${PASS}`).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 1500 }).catch(() => undefined);
    // (only a message that shows: TYPO3 keeps hidden ones on every login page — "Please activate Cookies!", the referrer note)
    const err = page.locator(error).filter({ visible: true }).first();
    const said = (await err.isVisible().catch(() => false)) ? ((await err.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim().slice(0, 200) : "";
    const formStill = await page.locator(PASS).filter({ visible: true }).first().isVisible().catch(() => false);
    if (said || formStill) return { what, ok: false, refused: true, note: said ? t("Refused: “{said}”", { said }) : t("Refused — the sign-in form came back (user or password wrong?).") };
    const title = (await page.title().catch(() => "")).slice(0, 80);
    return { what, ok: true, note: t("Signed in — {title}", { title: title || page.url() }) + (kind ? ` (${kind.label})` : "") };
  } catch (e) {
    return { what, ok: false, note: e instanceof Error ? e.message.split("\n")[0] : String(e) };
  }
}

/** The phase to run: "reach" — the address through the basic auth only (fast); "signin" — the browser's sign-in only; none — both. */
export type CheckPhase = "reach" | "signin";
type Deps = { launch?: () => Promise<Browser>; phase?: CheckPhase; /** The environment's CMS ("TYPO3" …): its sign-in's fields (lib/sign-in-forms.ts). */ cms?: string | null };

/** The CMS an environment names (its sign-in's fields known by it). */
function cmsOf(repoId: number, envId: string): string | null {
  return listEnvironments(repoId).find((e) => e.id === envId)?.cms ?? null;
}

/** The basic auth kept for an address: the backend's on the backend's host, else the environment's. */
function keptBasic(env: import("@/lib/repo-environments").EnvAccess, url: string): Basic {
  return env.backend && sameHost(url, env.backend.url) ? env.backend : env;
}

/** One of an environment's logins tried: reached through its basic auth (the backend's on the backend's host), then signed in. */
export async function checkEnvLogin(repoId: number, envId: string, loginId: string, deps: Deps = {}): Promise<LoginCheck> {
  const { environmentAccessById, environmentLogins } = await import("@/lib/repo-environments");
  const env = environmentAccessById(repoId, envId);
  if (!env) throw new Error(t("This environment is gone."));
  const login = environmentLogins(repoId, envId).find((l) => l.id === loginId);
  if (!login) throw new Error(t("This login is gone."));
  const url = login.url || (login.kind === "backend" ? env.backend?.url : null) || env.url;
  return checkLoginAt(url, keptBasic(env, url), { user: login.user, password: login.password }, { cms: cmsOf(repoId, envId), ...deps });
}

/**
 * What a login form holds, tried before it is kept: its address and user, the password typed in — none typed: the one kept for the login
 * (`loginId`). The basic auth in front: the one typed in the same form (no password typed: the kept one, when its user is the same), else
 * the kept one (the backend's on the backend's host).
 */
export async function checkLoginInput(
  repoId: number,
  envId: string,
  input: { url: string; user: string; password?: string; loginId?: string; kind?: string; basicUser?: string; basicPassword?: string; /** A login found in the knowledge taken into the form (its password held on the server). */ passwordToken?: string; basicToken?: string },
  deps: Deps = {},
): Promise<LoginCheck> {
  const { environmentAccessById, environmentLogins } = await import("@/lib/repo-environments");
  if (input.passwordToken || input.basicToken) {
    const { heldLogin } = await import("@/plugins/knowledge/env-logins");
    input = { ...input, password: input.password || heldLogin(input.passwordToken)?.password, basicPassword: input.basicPassword || heldLogin(input.basicToken)?.password };
  }
  const env = environmentAccessById(repoId, envId);
  if (!env) throw new Error(t("This environment is gone."));
  if (!input.user.trim()) throw new Error(t("Enter the user first."));
  const url = input.url.trim() || (input.kind === "backend" ? env.backend?.url : null) || env.url;
  if (!/^https?:\/\/./i.test(url)) throw new Error(t("Enter where you sign in first (e.g. …/typo3)."));
  const password = input.password || (input.loginId ? environmentLogins(repoId, envId).find((l) => l.id === input.loginId)?.password : null) || null;
  const kept = keptBasic(env, url);
  const bu = input.basicUser?.trim();
  const basic: Basic = bu ? { user: bu, password: input.basicPassword || (kept?.user === bu ? kept.password : null) } : kept;
  return checkLoginAt(url, basic, { user: input.user.trim(), password }, { cms: cmsOf(repoId, envId), ...deps });
}

/** The two steps at an address: reached through the basic auth, then signed in (`phase`: one of them only — the page shows each as it comes). */
export async function checkLoginAt(url: string, basic: Basic, login: { user: string; password: string | null }, deps: Deps = {}): Promise<LoginCheck> {
  const steps: LoginCheckStep[] = [];
  if (deps.phase !== "signin") {
    steps.push(await reach(url, basic));
    if (!steps[0].ok || deps.phase === "reach") return { ok: steps[0].ok, url, steps };
  }
  if (!login.password) return { ok: false, url, steps: [...steps, { what: t("Sign-in “{user}”", { user: login.user }), ok: false, note: t("No password stored for it.") }] };
  // (a real Chrome window: what the sign-in does can be watched — a page that turns away a hidden browser lets this one in)
  const { launchChrome } = await import("@/lib/web/browser");
  const launch = deps.launch ?? (() => launchChrome({ visible: true }));
  steps.push(await signIn(url, basic, { user: login.user, password: login.password }, launch, deps.launch ? 0 : 6000, deps.cms ?? null));
  return { ok: steps.every((s) => s.ok), url, steps };
}
