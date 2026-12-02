/**
 * What the chat plugins (Signal, WhatsApp) share: one chat's whole history pulled through its
 * driver, and a message sent through it. The differences (the driver's name, its call, its timeouts
 * and words) are parameters — the account pinning, the one-at-a-time guard, the answer's shape and
 * keeping the messages are the same. Server only.
 */
import { errorMessage } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n/server";
import { saveMails, type MailInput } from "@/lib/mail/store";
import { resultToPayload } from "@/lib/mcp/stdio";
import type { ActionResult } from "./actions/run-types";
import { runDriver } from "./drivers";

export type HistoryOutcome = { ok: boolean; message: string; chat?: string; added?: number; total?: number };

export async function pullChatHistory(o: {
  /** The one-at-a-time flag's name on globalThis ("__zeffSignalHistory"). */
  flag: string;
  driver: string;
  label: string;
  call: string;
  args: Record<string, unknown>;
  timeoutMs: number;
  /** When the driver answered nothing readable. */
  emptyMessage: string;
}): Promise<HistoryOutcome> {
  const flag = globalThis as unknown as Record<string, string | null | undefined>;
  if (flag[o.flag]) return { ok: false, message: t("A history is already running ({chat}).", { chat: flag[o.flag]! }) };
  flag[o.flag] = String(o.args.chat ?? "");
  try {
    const out = await runDriver(o.driver, o.label, async (call) => resultToPayload(await call(o.call, o.args)), o.timeoutMs);
    const data = (typeof out === "string" ? (out.trim().startsWith("{") ? JSON.parse(out) : null) : out) as { chat?: string; complete?: boolean; messages?: MailInput[]; error?: string } | null;
    if (!data || !Array.isArray(data.messages)) throw new Error(typeof out === "string" ? out.replace(/^Error:\s*/, "").slice(0, 300) : (data?.error ?? o.emptyMessage));
    const { added } = saveMails(data.messages);
    const first = data.messages[0]?.receivedAt?.slice(0, 10);
    return {
      ok: true,
      chat: data.chat,
      added,
      total: data.messages.length,
      message: [
        first
          ? t("{chat}: {n} messages since {date}, {added} new", { chat: data.chat, n: data.messages.length, date: formatDate(first, { weekday: false, year: true }), added })
          : t("{chat}: {n} messages, {added} new", { chat: data.chat, n: data.messages.length, added }),
        data.complete ? ` — ${t("from the beginning")}` : "",
        ".",
      ].join(""),
    };
  } catch (e) {
    return { ok: false, message: errorMessage(e).slice(0, 300) };
  } finally {
    flag[o.flag] = null;
  }
}

export async function runChatMessage(o: {
  driver: string;
  label: string;
  call: string;
  chat: string;
  text: string;
  /** The words, per plugin (its translated texts stay its own). */
  messages: { sent: (chat: string) => string; sentUnseen: (chat: string) => string; noAnswer: string };
}): Promise<ActionResult> {
  const out = await runDriver(o.driver, o.label, async (call) => resultToPayload(await call(o.call, { chat: o.chat, text: o.text })), 120000);
  const r = (typeof out === "string" ? (out.trim().startsWith("{") ? JSON.parse(out) : null) : out) as { chat?: string; sentAt?: number; seen?: boolean } | null;
  if (!r?.chat) throw new Error(typeof out === "string" ? out.replace(/^Error:\s*/, "").slice(0, 300) : o.messages.noAnswer);
  const at = formatDateTime(r.sentAt ?? Date.now());
  return {
    what: r.seen ? o.messages.sent(r.chat) : o.messages.sentUnseen(r.chat),
    todoNote: `${o.label} message sent to ${r.chat} on ${at}.`,
  };
}
