import { automationEnv } from "@/plugins/drivers";
import { execFile } from "node:child_process";
import path from "node:path";
import { emitChange } from "@/lib/events";
import { integrationServer } from "@/lib/integrations/server";
import { t } from "@/lib/i18n/server";
import { currentAccountId } from "@/db/accounts";
import { getPref, setPref } from "@/lib/prefs";

/** The systems Zeff reaches through the automation Chrome (or a login), each with where you sign in. */
export type CoreServiceId = "teams" | "outlook" | "gmail" | "whatsapp" | "signal" | "keep" | "gcalendar" | "gitlab" | "jira";
/** A service: one of Zeff's own, or one a mounted integration signs in to (its `service`). */
export type ServiceId = CoreServiceId | (string & {});

export const SERVICE_LABELS: Record<CoreServiceId, string> = { teams: "Teams", outlook: "Outlook", gmail: "Gmail", whatsapp: "WhatsApp", signal: "Signal", keep: "Google Keep", gcalendar: "Google Calendar", gitlab: "GitLab", jira: "Jira" };

/**
 * How you sign in to a service again: in the automation Chrome (browser — Zeff's own services, a scraper's), by a new token pasted into
 * the plugin's settings (token), or by connecting it again on its page (oauth).
 */
export type SignInHow = "browser" | "token" | "oauth";

/** Where an external plugin's service is signed in to, as its sync said (login.notice with a url) — kept per account. */
const LOGINS = "attention:service-logins";
function pluginLogins(): Record<string, { url: string; label: string; how?: SignInHow }> {
  try {
    return getPref<Record<string, { url: string; label: string; how?: SignInHow }>>(LOGINS, {});
  } catch {
    return {};
  }
}

/** An external plugin's service: its sign-in page, name and how you sign in again (its "Sign in" opens that page, its notice says that name and how). */
export function registerServiceLogin(id: string, url: string, label?: string, how?: SignInHow): void {
  if (!/^https:\/\//i.test(url)) return;
  const all = pluginLogins();
  const had = all[id];
  if (had && had.url === url && (!label || had.label === label) && (!how || had.how === how)) return;
  setPref(LOGINS, { ...all, [id]: { url: url.slice(0, 500), label: (label ?? had?.label ?? id).slice(0, 60), ...((how ?? had?.how) ? { how: how ?? had?.how } : {}) } });
}

/** A service's name — Zeff's own, else the mounted integration's, else an external plugin's; undefined when there is no such service. */
export const serviceLabel = (id: string): string | undefined => (SERVICE_LABELS as Record<string, string>)[id] ?? integrationServer(id)?.service?.label ?? pluginLogins()[id]?.label;

/** A sign-in page some service sends you to (Microsoft's, GitLab's, …): tabs on it count as that service's. */
const SIGN_IN_PAGES = "accounts\\.google\\.com|login\\.microsoftonline\\.com|login\\.live\\.com|login\\.windows\\.net|/users/sign_in|/login";

async function serviceUrl(id: ServiceId): Promise<string | null> {
  // The mounted integrations' say where their sign-in page is.
  const login = integrationServer(id)?.service?.loginUrl;
  const own = typeof login === "function" ? await login() : login;
  if (own) return own;
  // (an external plugin's, as its sync said)
  const ext = pluginLogins()[id]?.url;
  if (ext) return ext;
  if (id === "teams") return "https://teams.microsoft.com/v2/";
  if (id === "outlook") return "https://outlook.office.com/mail/inbox";
  if (id === "gmail") return "https://mail.google.com/mail/u/0/#inbox";
  if (id === "whatsapp") return "https://web.whatsapp.com/";
  if (id === "keep") return `https://keep.google.com/u/${(await import("@/plugins/keep/store")).keepSettings().account}/`;
  if (id === "gcalendar") return `https://calendar.google.com/calendar/u/${(await import("@/plugins/google-calendar/sync")).googleCalendarSettings().account}/r`;
  if (id === "gitlab") return `${(await import("@/lib/gitlab/store")).getGitlabSettings().baseUrl.replace(/\/+$/, "")}/`;
  const { getJiraSyncConfig } = await import("@/lib/jira/sync");
  const base = getJiraSyncConfig().baseUrl;
  return base ? `${base.replace(/\/+$/, "")}/` : null;
}

export { signInHref } from "./sign-in-href";
import { signInHref } from "./sign-in-href";

/**
 * A service's page in the automation Chrome, at the front — the tab it has (or the sign-in page
 * it was sent to), else a new one; Chrome started if it isn't running. Signing in is yours: Zeff
 * never types anything there.
 */
export async function openServiceLogin(id: ServiceId): Promise<{ ok: boolean; message: string; /** a page in Zeff to go to instead (signInHref) */ href?: string }> {
  // Signal has no web app: Signal Desktop started (with its debug port) — you link it there.
  if (id === "signal") return (await import("@/plugins/signal/open")).openSignal();
  const href = signInHref(id);
  if (href) return { ok: true, message: t("{service}: enter its address and your token on Settings → Secrets.", { service: serviceLabel(id) ?? id }), href };
  const url = await serviceUrl(id);
  if (!url) return { ok: false, message: t("No address is set for {service}.", { service: serviceLabel(id) }) };
  return openInAutomationChrome(url, serviceLabel(id) ?? id);
}

/** A page in the automation Chrome, at the front (its tab if one shows it, else a new one) — Chrome started if needed. */
export async function openInAutomationChrome(url: string, label: string): Promise<{ ok: boolean; message: string }> {
  const script = path.join(/*turbopackIgnore: true*/ process.cwd(), "scripts", "chrome-open.mjs");
  const out = await new Promise<string>((resolve) =>
    execFile(process.execPath, [script, url, SIGN_IN_PAGES], { timeout: 90000, windowsHide: true, env: { ...process.env, ...automationEnv() } }, (_err, stdout) => resolve(String(stdout ?? ""))),
  );
  try {
    const r = JSON.parse(out) as { ok: boolean; newTab?: boolean; error?: string };
    return r.ok
      ? {
          ok: true,
          message: r.newTab
            ? t("{label} is in front in the automation Chrome (new tab) — sign in there.", { label })
            : t("{label} is in front in the automation Chrome — sign in there.", { label }),
        }
      : { ok: false, message: r.error ?? t("Didn't work.") };
  } catch {
    return { ok: false, message: out.slice(0, 300) || t("Chrome didn't answer.") };
  }
}

/**
 * Something that needs you: a service to sign in to, an agent's question, a source that isn't well (source health), a reminder — and
 * what the OS adds (src/os/notifications.ts): flows waiting for permissions, problems that need someone, repairs on trial.
 */
export type Attention = {
  key: string;
  kind: "login" | "question" | "source" | "reminder" | "permissions" | "problem" | "trial" | "offer";
  title: string;
  body: string;
  at: string;
  /** login: which service (its sign-in can be opened, its sync run again). */
  service?: ServiceId;
  /** login: the service can sign in by itself with a login saved in Zeff (the notice offers "Sign in with credentials"). */
  credentials?: boolean;
  /** reminder: which one (it can be done, or snoozed). */
  reminderId?: number;
  /** Where to answer (a todo). */
  href?: string;
  /** source: the sync step (it can be run again). */
  step?: string;
  /** false: shown in Zeff, but no desktop notification (yet) — a source that isn't well, until it has lasted a while. */
  notify?: boolean;
  /** permissions: the flows that wait, and what each asks (they can all be granted at once). */
  flows?: { pageId: number; title: string; asks: string[] }[];
  /** trial: the problem whose repair is on trial (kept or rolled back from here). */
  problemId?: number;
  /** How many it stands for (problems). */
  count?: number;
  /** offer: a plugin's (src/rsi/offers.ts) — its emoji and its button's words; taken or put away by its key. */
  offer?: { icon: string; label: string };
};

/** A source that isn't well pings the desktop only once it has lasted this long — a failure that mends itself needn't. */
export const SOURCE_NOTIFY_HOURS = 3;

/** Whether a source incident opened at `openedAt` is old enough for a desktop notification. */
export const sourceNotifies = (openedAt: string, now = Date.now()): boolean => now - Date.parse(openedAt) >= SOURCE_NOTIFY_HOURS * 3600e3;

// Per account: a sign-in one account's sync needs is that account's banner — not the other's (served side by side, by host).
const state = globalThis as { __zeffAttentionByAccount?: Map<string, Map<string, Attention>> };
const stores = (state.__zeffAttentionByAccount ??= new Map());
const store = (): Map<string, Attention> => {
  const account = currentAccountId();
  let m = stores.get(account);
  if (!m) stores.set(account, (m = new Map()));
  return m;
};

/** A sync's error that means: sign in (to that service) first. */
export const needsSignIn = (message: string) => /sign(ed)?[- ]?in|anmeld|not signed|unauthori[sz]ed|\b401\b|session expired|login/i.test(message);

/** What a sign-in notice asks you to do, by how the service is signed in to. */
function signInBody(how: SignInHow, detail: string): string {
  const d = detail.slice(0, 200);
  if (how === "token") return t("{detail} — the token was refused: make a new one (Sign in opens the page) and put it into Zeff in place of the old one; the next sync uses it.", { detail: d });
  if (how === "oauth") return t("{detail} — connect it again on its page (Sign in opens it); the next sync uses it.", { detail: d });
  return t("{detail} — sign in in the automation Chrome (Zeff never types credentials), then try again.", { detail: d });
}

/** A service wants you to sign in — shown (and pinged) till it's fine again. `how`: how you sign in again (else as its plugin said, else in the automation Chrome). */
export function raiseLogin(service: ServiceId, detail: string, how?: SignInHow): void {
  const key = `login:${service}`;
  if (store().has(key)) return;
  store().set(key, {
    key,
    kind: "login",
    service,
    title: t("{service}: sign-in needed", { service: serviceLabel(service) ?? service }),
    body: signInBody(how ?? pluginLogins()[service]?.how ?? "browser", detail),
    at: new Date().toISOString(),
  });
  emitChange("attention");
}

/** A service works again (or you put it off): its request goes. */
export function clearAttention(key: string): void {
  if (store().delete(key)) emitChange("attention");
}

/** What needs you now: sign-ins, and the questions agents wait on (todos with ❗). */
export async function listAttention(): Promise<Attention[]> {
  // Only the todos that wait for an answer, from their own columns: every page asks (the header),
  // so this must not build the whole todo view (links, sources …) for every open todo.
  const { getDb, schema } = await import("@/db");
  const { and, eq, isNotNull, ne } = await import("drizzle-orm");
  const questions = getDb()
    .select({ id: schema.todos.id, needsInput: schema.todos.needsInput, updatedAt: schema.todos.updatedAt })
    .from(schema.todos)
    .where(and(eq(schema.todos.status, "open"), isNotNull(schema.todos.needsInput), ne(schema.todos.needsInput, "")))
    .all()
    .map((todo): Attention => ({
      key: `question:${todo.id}`,
      kind: "question",
      title: t("{ref} is waiting for your answer", { ref: `T-${todo.id}` }),
      body: todo.needsInput!,
      at: /^\d{4}-\d{2}-\d{2} /.test(String(todo.updatedAt)) ? `${String(todo.updatedAt).replace(" ", "T")}Z` : String(todo.updatedAt),
      href: `/t/${todo.id}`,
    }));
  // Live Copilot sessions waiting on you: a permission it asks for, or its turn over without a result.
  const { lives } = await import("@/plugins/copilot-cli/live-state");
  const { workRef } = await import("@/lib/work/shared");
  const live = [...lives.values()].flatMap((l): Attention[] =>
    l.view.permission
      ? [{ key: `permission:${l.runId}:${l.view.permission.title}`, kind: "question", title: t("{ref} asks for permission", { ref: workRef(l.runId) }), body: `${l.view.permission.title}${l.view.permission.detail ? ` — ${l.view.permission.detail}` : ""}`, at: new Date().toISOString(), href: `/work?run=${l.runId}` }]
      : l.view.waiting
        ? [{ key: `waiting:${l.runId}`, kind: "question", title: t("{ref} is waiting for your answer", { ref: workRef(l.runId) }), body: l.view.waiting.slice(-300), at: new Date().toISOString(), href: `/work?run=${l.runId}` }]
        : [],
  );
  // Live Claude sessions: what they ask (a permission, a plan, a question), and a finished turn waiting for your next message.
  // Live sessions (any provider's): what they ask, and a finished turn waiting for your next message.
  const { liveDrivers, askTitle } = await import("@/lib/work/live-driver");
  const drivers = liveDrivers();
  const runDrivers = new Map<number, (typeof drivers)[number]>();
  for (const driver of drivers) for (const runId of driver.runIds()) if (!runDrivers.has(runId)) runDrivers.set(runId, driver);
  const claude = [...runDrivers].flatMap(([runId, driver]): Attention[] => {
    const v = driver.view(runId);
    if (!v) return [];
    const ask = v.session.asks[0];
    if (ask) return [{ key: `claude-ask:${runId}:${ask.requestId}`, kind: "question", title: `${workRef(runId)} asks you`, body: `${askTitle(ask, t)}${v.live.permission?.detail ? ` — ${v.live.permission.detail}` : ""}`, at: ask.at, href: `/work?run=${runId}` }];
    if (v.live.waiting !== null && v.session.conversation) return [{ key: `session-turn:${runId}:${(v.live.waiting ?? "").length}:${(v.live.waiting ?? "").slice(-40)}`, kind: "question", title: `${workRef(runId)} is waiting for you`, body: (v.live.waiting || "Its turn is done.").slice(-300), at: new Date().toISOString(), href: `/work?run=${runId}` }];
    return [];
  });
  // Sources that aren't well (silent, not running, failing, their app changed): one item per incident — its key stays
  // while the incident lasts, so a notification is sent once (src/lib/sync/source-health.ts keeps them).
  const { sourceIncidents } = await import("@/lib/sync/source-health");
  const { healthLabel } = await import("@/lib/sync/source-health-shared");
  // (A failing one that asks for a sign-in is told by its sign-in request already.)
  const sources = sourceIncidents().filter((i) => !(i.state === "failing" && store().has(`login:${i.key}`))).map((i): Attention => ({
    key: i.id,
    kind: "source",
    step: i.key,
    title: t("{source}: {state}", { source: i.label, state: healthLabel(t, i.state) }),
    body: i.reason || t("See the sync menu."),
    at: i.openedAt,
    href: i.href,
    notify: sourceNotifies(i.openedAt),
  }));
  // Sign-ins only for what's installed (an uninstalled plugin's request is moot).
  const { serviceAvailable } = await import("@/plugins/state");
  const logins = await Promise.all(
    [...store().values()]
      .filter((a) => !a.service || serviceAvailable(a.service))
      .map(async (a): Promise<Attention> => (a.kind === "login" && a.service && (await canSignInWithCredentials(a.service)) ? { ...a, credentials: true } : a)),
  );
  // Reminders that have fallen due and weren't seen: shown (and pinged) till they are done or snoozed.
  const { dueReminders, reminderRef } = await import("@/lib/reminders");
  const reminders = dueReminders().map((r): Attention => ({
    key: `reminder:${r.id}`,
    kind: "reminder",
    reminderId: r.id,
    title: `🔔 ${t("Reminder")} ${reminderRef(r.id)}${r.todoId != null ? ` · T-${r.todoId}` : ""}`,
    body: r.text,
    at: r.at,
    href: r.todoId != null ? `/t/${r.todoId}` : "/calendar",
  }));
  return [...reminders, ...logins, ...questions, ...live, ...claude, ...sources];
}

/** Whether a service can sign in by itself with a login saved in Zeff (a mounted integration's `service.credentials`). */
export async function canSignInWithCredentials(id: string): Promise<boolean> {
  try {
    const c = integrationServer(id)?.service?.credentials;
    return !!c && !!(await c.available());
  } catch {
    return false;
  }
}
