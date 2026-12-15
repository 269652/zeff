/**
 * A plugin's chat that goes on by itself (manifest chats[].autopilot): switched on per conversation (the chat and its key) with a budget
 * of tokens per hour. When the agent's turn is over, the next message is sent for you — what the plugin's function says (or that it is
 * done), else its fixed message; a session that ended is taken up again. The hour's tokens are the conversation's runs' (from their logs,
 * run-tokens.ts — new input, cache written, output; not the cache read again): once they reach the budget it waits until enough of them
 * are older than an hour, and a turn running far past it is interrupted. A question of the agent's (a permission) waits for you; three
 * failed runs in a row switch it off. Runs every minute and soon after a session's change (plugins/work/server.ts). Server only.
 */
import { getPref, setPref } from "@/lib/prefs";
import { countedTokens, runTokens } from "./run-tokens";

const PREF = "chat.autopilot";
const HOUR = 3600_000;
/** A turn may run past the hour's budget by this much before it is interrupted (a turn can't be cut short on the exact token). */
const OVERRUN = 1.25;
/** After a message is sent: the next only once the agent did something since — or after this long (a session that never answered). */
const RESEND_MS = 10 * 60_000;
export const DEFAULT_TOKENS_PER_HOUR = 200_000;
export const MIN_TOKENS_PER_HOUR = 10_000;
export const MAX_TOKENS_PER_HOUR = 50_000_000;

export type AutopilotState = "off" | "starting" | "working" | "waiting" | "asking" | "budget" | "stopped" | "failed";

type Entry = {
  chat: string;
  key: string;
  on: boolean;
  tokensPerHour: number;
  /** [ms, the conversation's tokens then] — what the last hour used is the difference (kept for two hours). */
  samples: [number, number][];
  state: AutopilotState;
  note: string;
  at: string;
  /** When the budget lets it go on again (state budget). */
  nextAt: string | null;
  /** The last message it sent: when, and the tokens then (the next waits until the agent did something). */
  sentAt: number | null;
  sentTotal: number | null;
  /** Runs that failed in a row. */
  fails: number;
};

export type AutopilotView = { chat: string; key: string; on: boolean; tokensPerHour: number; usedLastHour: number; usedTotal: number; state: AutopilotState; note: string; at: string | null; nextAt: string | null; available: boolean };

const id = (chat: string, key: string) => `${chat}|${key}`;
const all = (): Record<string, Entry> => {
  const v = getPref<unknown>(PREF, {});
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Entry>) : {};
};
const save = (e: Entry) => setPref(PREF, { ...all(), [id(e.chat, e.key)]: e });
const fresh = (chat: string, key: string): Entry => ({ chat, key, on: false, tokensPerHour: DEFAULT_TOKENS_PER_HOUR, samples: [], state: "off", note: "", at: new Date().toISOString(), nextAt: null, sentAt: null, sentTotal: null, fails: 0 });

/** The conversation's runs, the newest first, and their tokens together. */
async function conversation(chat: string, key: string): Promise<{ todoId: number | null; runs: { id: number; status: string; session: string | null }[]; total: number }> {
  const { todoOfKey } = await import("./ext-chat");
  const todoId = todoOfKey(chat, key);
  if (!todoId) return { todoId: null, runs: [], total: 0 };
  const { runsForTodos } = await import("./store");
  const runs = (runsForTodos([todoId]).get(todoId) ?? []).map((r) => ({ id: r.id, status: r.status, session: r.session ?? null }));
  return { todoId, runs, total: runs.reduce((n, r) => n + countedTokens(runTokens(r.id)), 0) };
}

/** The samples with now's total added (one every few minutes, or when it changed), the ones older than two hours gone but the newest of them. */
export function sampled(samples: [number, number][], now: number, total: number): [number, number][] {
  const last = samples[samples.length - 1];
  const out = last && last[1] === total && now - last[0] < 5 * 60_000 ? [...samples] : [...samples, [now, total] as [number, number]];
  const old = out.filter((s) => s[0] <= now - 2 * HOUR);
  return [...old.slice(-1), ...out.filter((s) => s[0] > now - 2 * HOUR)];
}

/** The tokens of the last hour: now's total less the total an hour ago (the newest sample from then — else the first one). */
export function usedInHour(samples: [number, number][], now: number, total: number): number {
  if (!samples.length) return 0;
  const before = samples.filter((s) => s[0] <= now - HOUR);
  const base = before.length ? before[before.length - 1][1] : samples[0][1];
  return Math.max(0, total - base);
}

/** When the hour's tokens are below the budget again: once the sample that keeps them above it is an hour old. */
export function freeAt(samples: [number, number][], now: number, total: number, budget: number): number {
  const inHour = samples.filter((s) => s[0] > now - HOUR);
  const s = inHour.find((x) => total - x[1] < budget);
  return (s ? s[0] : now) + HOUR;
}

/** Whether the chat (by "<plugin>.<id>") can go on by itself: its plugin is on and brings an autopilot for it. */
async function chatOf(chat: string) {
  const { extChat } = await import("./ext-chat");
  const c = extChat(chat);
  return c?.autopilot ? c : null;
}

/** Where a conversation's autopilot stands (off when it was never switched on). */
export async function autopilotOf(chat: string, key: string, now = Date.now()): Promise<AutopilotView> {
  const e = all()[id(chat, key)] ?? fresh(chat, key);
  const { total } = await conversation(chat, key);
  return {
    chat,
    key,
    on: e.on,
    tokensPerHour: e.tokensPerHour,
    usedLastHour: usedInHour(sampled(e.samples, now, total), now, total),
    usedTotal: total,
    state: e.on ? e.state : "off",
    note: e.note,
    at: e.on || e.note ? e.at : null,
    nextAt: e.on ? e.nextAt : null,
    available: !!(await chatOf(chat)),
  };
}

/** Switched on or off, its budget set (tokens per hour). On: it begins at once (the next round), the hour counted from now. */
export async function setAutopilot(chat: string, key: string, v: { on?: boolean; tokensPerHour?: number }): Promise<AutopilotView> {
  const { t } = await import("@/lib/i18n/server");
  if (!(await chatOf(chat))) throw new Error(t("The chat “{chat}” can't go on by itself (its plugin must be on and bring an autopilot).", { chat }));
  const k = String(key).trim().slice(0, 200);
  if (!k) throw new Error(t("Which conversation? (key is missing)"));
  const e = all()[id(chat, k)] ?? fresh(chat, k);
  const now = Date.now();
  if (v.tokensPerHour !== undefined) {
    const n = Math.round(Number(v.tokensPerHour));
    if (!Number.isFinite(n) || n < MIN_TOKENS_PER_HOUR || n > MAX_TOKENS_PER_HOUR) throw new Error(t("A budget of {min} to {max} tokens per hour.", { min: MIN_TOKENS_PER_HOUR, max: MAX_TOKENS_PER_HOUR }));
    e.tokensPerHour = n;
  }
  if (v.on !== undefined && v.on !== e.on) {
    e.on = v.on;
    e.fails = 0;
    e.sentAt = null;
    e.sentTotal = null;
    e.nextAt = null;
    e.state = v.on ? "starting" : "off";
    e.note = v.on ? "" : t("Switched off.");
    // (on: what the conversation used before doesn't count — the hour starts now)
    if (v.on) e.samples = [[now, (await conversation(chat, k)).total]];
  }
  e.at = new Date(now).toISOString();
  save(e);
  return autopilotOf(chat, k, now);
}

/** The next message: the plugin's function says it (or that it is done), else its fixed message. */
async function nextMessage(c: NonNullable<Awaited<ReturnType<typeof chatOf>>>, key: string, used: number, budget: number): Promise<{ message: string; title?: string } | { stop: string }> {
  const fixed = c.autopilot?.message?.trim() ?? "";
  if (c.autopilot?.function) {
    try {
      const { runPluginFunction } = await import("@/plugins/workspace/plugin-fn");
      const v = (await runPluginFunction(c.plugin, c.autopilot.function, { key, used, budget })) as { message?: unknown; stop?: unknown; why?: unknown; title?: unknown } | null;
      if (v && v.stop) return { stop: typeof v.why === "string" && v.why.trim() ? v.why.trim().slice(0, 300) : "done" };
      if (v && typeof v.message === "string" && v.message.trim()) return { message: v.message.trim().slice(0, 8000), ...(typeof v.title === "string" && v.title.trim() ? { title: v.title.trim().slice(0, 200) } : {}) };
    } catch (err) {
      if (!fixed) return { stop: `the next message could not be made: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) };
    }
  }
  return fixed ? { message: fixed } : { stop: "no next message" };
}

/** What a round does to sessions — Zeff's own; a test brings its own. */
export type AutopilotIo = {
  liveState: (runId: number) => Promise<{ busy: boolean | null; asking?: boolean }>;
  /** A message into the conversation (its newest run). */
  send: (runId: number, text: string) => Promise<void>;
  /** The first message of a conversation never begun (title: its todo's, else the key). */
  begin: (chat: string, key: string, text: string, title?: string) => Promise<void>;
  interrupt: (runId: number) => Promise<void>;
};

/** A message into the conversation: into its running session, else it goes on from its newest run. */
async function send(runId: number, text: string): Promise<void> {
  const { sendToSession } = await import("./live-state");
  if (await sendToSession(runId, text)) return;
  const { startSessionAction } = await import("@/plugins/work/server-actions");
  const r = await startSessionAction({ instruction: text, continueRunId: runId, session: { permissionMode: "default" } });
  if (!r.ok) throw new Error(r.error);
}

async function interrupt(runId: number): Promise<void> {
  const { delegates } = await import("@/lib/host/role");
  if (delegates()) await (await import("@/lib/host/client")).callHost("work.liveDo", { runId, body: { do: "interrupt" } }, 15000);
  else await (await import("./live-actions")).liveDo(runId, { do: "interrupt" });
}

async function begin(chat: string, key: string, text: string, title?: string): Promise<void> {
  const c = await chatOf(chat);
  if (!c) return;
  const { ensureChatTodo } = await import("./ext-chat");
  const todoId = ensureChatTodo(c, key, title || key);
  const { startSessionAction } = await import("@/plugins/work/server-actions");
  const r = await startSessionAction({ instruction: text, todoId, provider: "claude", session: { permissionMode: "default" } });
  if (!r.ok) throw new Error(r.error);
}

const ZEFF_IO: AutopilotIo = { liveState: async (runId) => (await import("./live-state")).liveState(runId), send, begin, interrupt };

/** One round for one conversation: its tokens sampled, then — budget and session allowing — its next message. */
async function step(e: Entry, now: number, io: AutopilotIo): Promise<Entry> {
  const { t } = await import("@/lib/i18n/server");
  const say = (state: AutopilotState, note = "", nextAt: string | null = null): Entry => ({ ...e, state, note, nextAt, at: new Date(now).toISOString() });
  const c = await chatOf(e.chat);
  if (!c) return say("waiting", t("Its plugin is off."));
  const conv = await conversation(e.chat, e.key);
  e = { ...e, samples: sampled(e.samples, now, conv.total) };
  const used = usedInHour(e.samples, now, conv.total);
  const over = used >= e.tokensPerHour;
  const newest = conv.runs[0];
  if (newest?.status === "queued") return say("waiting", t("Waits for a worker."));
  if (newest?.status === "running") {
    const live = await io.liveState(newest.id);
    if (live.asking) return say("asking", t("The agent waits for your answer."));
    if (live.busy || live.busy === null) {
      if (live.busy && used >= e.tokensPerHour * OVERRUN) {
        await io.interrupt(newest.id);
        return say("budget", t("Interrupted: the hour's budget is spent."), new Date(freeAt(e.samples, now, conv.total, e.tokensPerHour)).toISOString());
      }
      return say("working");
    }
  }
  // (its turn is over, or its session ended)
  if (newest?.status === "failed") e = { ...e, fails: e.fails + 1 };
  else if (newest) e = { ...e, fails: 0 };
  if (e.fails >= 3) return { ...say("failed", t("Switched off: its last runs failed.")), on: false };
  if (over) return say("budget", t("The hour's budget is spent."), new Date(freeAt(e.samples, now, conv.total, e.tokensPerHour)).toISOString());
  // (sent already and the agent did nothing since: not again yet)
  if (e.sentAt && e.sentTotal !== null && conv.total <= e.sentTotal && now - e.sentAt < RESEND_MS) return say("working");
  const next = await nextMessage(c, e.key, used, e.tokensPerHour);
  if ("stop" in next) return { ...say("stopped", t("Stopped: {why}", { why: next.stop })), on: false };
  // (never begun: its first message)
  if (newest) await io.send(newest.id, next.message);
  else await io.begin(e.chat, e.key, next.message, next.title);
  return { ...say("working", t("Went on by itself.")), sentAt: now, sentTotal: conv.total };
}

/** A round for every conversation whose autopilot is on (the scheduler's, every minute and after a session's change). */
export async function runAutopilots(now = Date.now(), io: AutopilotIo = ZEFF_IO): Promise<number> {
  let sent = 0;
  for (const e of Object.values(all())) {
    if (!e.on) continue;
    let next: Entry;
    try {
      next = await step(e, now, io);
    } catch (err) {
      next = { ...e, state: "waiting", note: (err instanceof Error ? err.message : String(err)).slice(0, 300), at: new Date(now).toISOString() };
    }
    if (next.sentAt === now) sent++;
    // (what changed meanwhile — switched off, a new budget — wins over this round's view of it)
    const cur = all()[id(e.chat, e.key)];
    if (cur && (cur.on !== e.on || cur.tokensPerHour !== e.tokensPerHour)) continue;
    save(next);
  }
  return sent;
}
