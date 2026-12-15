import { t } from "@/lib/i18n/server";
import { IMAP_ACCOUNT } from "@/lib/mail/shared";
import { rowKey } from "./collections";
import { docText } from "./doc";
import { getDatabase, getPage, setCell, updateSchema } from "./store";

/** The hidden text cell used for the row's suggested one-click actions. */
export const ROW_ACTIONS_PROP = "rowactions";

/**
 * Zeff's actions from a row of the Workspace (no todo needed): a draft's address (a mail in Outlook / Gmail — you send it),
 * a message sent (Teams, WhatsApp, Signal), something done in Zeff — and a reply drafted by the AI from the row's
 * conversation. What needs a todo (an appointment on it, a worker) runs from a todo.
 */

/** The actions a row can run itself (they need no todo); a draft (href) always can. */
const ROW_RUNNABLE = new Set(["teams-message", "whatsapp-message", "signal-message", "zeff-do"]);

export type RowActionResult = { href?: string; what?: string };

/** Whether a row can run this action now: installed, and a draft (opens for you) or one that needs no todo. */
export async function rowCanRun(type: string): Promise<boolean> {
  const { actionOf } = await import("@/plugins/actions/catalog");
  const { opAvailable } = await import("@/plugins/ops");
  const spec = actionOf(type as never);
  return !!spec && opAvailable(type) && (!!spec.href || ROW_RUNNABLE.has(type));
}

/**
 * An action (as an AI or the views hand it over) for a row, checked and cleaned — what may run from a row: a draft (opens
 * for you) or one that needs no todo, installed. It's run by the click only (lib/ops runRowOp — no runner here: the
 * pipeline, an automatic step, reads this module).
 */
export async function checkRowAction(rowId: number, raw: Record<string, unknown>): Promise<{ op: Record<string, unknown> & { type: string }; href: string | null }> {
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error(t("Not a row of a database."));
  return checkAction(raw, rowKey({ id: row.id, cells: row.props }) ?? "");
}

/** The same check for an action without a row (the inbox's reply to a conversation): a draft, or one that needs no todo. */
export async function checkAction(raw: Record<string, unknown>, ticket = ""): Promise<{ op: Record<string, unknown> & { type: string }; href: string | null }> {
  const { actionOf } = await import("@/plugins/actions/catalog");
  const { opAvailable } = await import("@/plugins/ops");
  const type = String(raw.type ?? "");
  const spec = actionOf(type as never);
  if (!spec) throw new Error(t("Unknown action."));
  if (!spec.href && !ROW_RUNNABLE.has(type)) throw new Error(t("This action runs from a todo (make one from the row)."));
  if (!opAvailable(type)) throw new Error(t("{action}: not installed (Menu → Plugins).", { action: spec.label }));
  const op = spec.clean(raw, { ticket });
  if (!op) throw new Error(t("The action is incomplete."));
  return { op: op as never, href: spec.href ? spec.href(op as never) : null };
}

/** Add or replace one row suggestion without creating a todo. */
export async function addRowActionSuggestion(rowId: number, raw: Record<string, unknown>, source: string, why: string): Promise<void> {
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error(t("Not a row of a database."));
  const { op } = await checkRowAction(rowId, raw);
  let database = getDatabase(row.dbId);
  if (!database) throw new Error(t("This database is gone."));
  let property = database.schema.properties.find((p) => p.id === ROW_ACTIONS_PROP);
  if (!property) {
    // (the row's database — getDatabase gives its page and schema, no id of its own)
    updateSchema(row.dbId, {
      ...database.schema,
      properties: [...database.schema.properties, { id: ROW_ACTIONS_PROP, name: "Suggested actions", type: "text" }],
      views: database.schema.views.map((v) => ({ ...v, hidden: [...new Set([...v.hidden, ROW_ACTIONS_PROP])] })),
    });
    database = getDatabase(row.dbId);
    property = database?.schema.properties.find((p) => p.id === ROW_ACTIONS_PROP);
  }
  if (!property || property.type !== "text") throw new Error(t("The row's Suggested actions field isn't a text field."));

  const rawValue = row.props[ROW_ACTIONS_PROP];
  let previous: { ops: Record<string, unknown>[]; titles: string[]; sources?: string[]; why?: string } = { ops: [], titles: [] };
  if (typeof rawValue === "string" && rawValue.trim()) {
    const parsed: unknown = JSON.parse(rawValue);
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { ops?: unknown }).ops) || !Array.isArray((parsed as { titles?: unknown }).titles)) {
      throw new Error(t("The row's Suggested actions could not be read."));
    }
    previous = parsed as typeof previous;
  }

  const { actionOf } = await import("@/plugins/actions/catalog");
  const title = actionOf(op.type as never).title(op as never, t);
  const ops = [...previous.ops];
  const titles = [...previous.titles];
  const sources = ops.map((_, i) => previous.sources?.[i] ?? "");
  const existing = sources.indexOf(source);
  if (existing >= 0) {
    ops[existing] = op;
    titles[existing] = title;
  } else {
    ops.push(op);
    titles.push(title);
    sources.push(source);
  }
  const whyText = previous.why?.trim();
  setCell(rowId, ROW_ACTIONS_PROP, JSON.stringify({
    ops,
    titles,
    sources,
    why: existing >= 0 ? (whyText || why) : [whyText, why].filter(Boolean).join(" · "),
  }));
}

/**
 * A row's suggestion used — Zeff did it (a message sent, a mail sent or saved, something done): it goes from the row's suggestions, so it
 * isn't done twice. `op` as the row keeps it (the button hands it back as it was). The last one gone: the cell is emptied. True: it was one.
 */
export function dropRowSuggestion(rowId: number, op: Record<string, unknown>): boolean {
  const raw = getPage(rowId)?.props[ROW_ACTIONS_PROP];
  if (typeof raw !== "string" || !raw.trim()) return false;
  let kept: { ops: Record<string, unknown>[]; titles: string[]; sources?: string[]; why?: string };
  try {
    kept = JSON.parse(raw) as typeof kept;
  } catch {
    return false;
  }
  if (!Array.isArray(kept.ops)) return false;
  const i = kept.ops.findIndex((o) => JSON.stringify(o) === JSON.stringify(op));
  if (i < 0) return false;
  const left = (xs: unknown[] | undefined) => (Array.isArray(xs) ? xs.filter((_, j) => j !== i) : xs);
  const ops = left(kept.ops) as Record<string, unknown>[];
  setCell(rowId, ROW_ACTIONS_PROP, ops.length ? JSON.stringify({ ...kept, ops, titles: left(kept.titles), ...(kept.sources ? { sources: left(kept.sources) } : {}) }) : null);
  return true;
}

/** Who a row's reply goes to, and on what: its sender's address and its subject (a mail), its chat (a message). */
function replyTarget(row: NonNullable<ReturnType<typeof getPage>>): { channel: string; to: string; subject: string; conv: string } {
  const p = row.props;
  const select = (prop: string) => getDatabase(row.dbId!)?.schema.properties.find((x) => x.id === prop)?.options?.find((o) => o.id === p[prop])?.name ?? "";
  // A combined inbox's rows carry the shared fields (commfrom, commchannel …); a mail's or a chat's own, the others.
  const channel = select("commchannel") || select("mailaccount") || select("msgchannel");
  const from = typeof p.commfrom === "string" ? p.commfrom : typeof p.mailfrom === "string" ? p.mailfrom : "";
  const conv = String(p.commconv ?? p.mailconv ?? p.msgconv ?? "");
  if (channel === "Outlook" || channel === "Gmail" || channel === IMAP_ACCOUNT || (!channel && typeof p.mailfrom === "string")) {
    const address = /<([^>]+)>/.exec(from)?.[1] ?? (/@/.test(from) ? from : "");
    return { channel: channel || "Outlook", to: address, subject: /^(AW|RE|Re|Aw):/.test(row.title) ? row.title : `AW: ${row.title}`, conv };
  }
  return { channel, to: String(p.commwhere ?? p.msgchat ?? ""), subject: "", conv };
}

/** The conversation a row of a mail is in ("gmail:<thread>", Outlook's …) — null: not a row, or not of a mail. */
export function rowMailConv(rowId: number): string | null {
  const row = getPage(rowId);
  if (!row?.dbId) return null;
  return replyTarget(row).conv || null;
}

/** A reply to a row (a mail, a message) drafted by the AI from its conversation — as the reply drafts are (System → Prompts). */
export async function draftRowReply(rowId: number): Promise<{ text: string; to: string; subject: string; channel: string }> {
  const row = getPage(rowId);
  if (!row?.dbId) throw new Error(t("Not a row of a database."));
  return draftReply(replyTarget(row), `${row.title}\n${docText(row.content).slice(0, 3000)}`);
}

/** Who a reply goes to and on what (a conversation of the inbox, a row's) — drafted by the AI from the conversation, else from `alone`. */
export async function draftReply(target: { channel: string; to: string; subject: string; conv: string }, alone = ""): Promise<{ text: string; to: string; subject: string; channel: string }> {
  const { conversationOf } = await import("@/lib/mail/store");
  const history = target.conv && !target.conv.startsWith("19:") ? conversationOf(target.conv, 12).map((m) => `${m.receivedAt.slice(0, 16).replace("T", " ")} ${m.fromName ?? m.fromEmail ?? "?"}: ${m.preview.slice(0, 1500)}`) : [alone];
  const { fillPrompt } = await import("@/lib/prompts");
  const { INSTRUCTIONS } = await import("@/lib/todos/reply-draft");
  const channel = target.channel === "Outlook" || target.channel === "Gmail" || target.channel === IMAP_ACCOUNT ? "Mail" : target.channel === "Teams" ? "Teams-Nachricht" : `${target.channel}-Unterhaltung`;
  const { runAi } = await import("@/lib/ai");
  const r = await runAi<{ text?: string }>(
    [fillPrompt("reply-draft", INSTRUCTIONS, { channel }), "", `# Verlauf (älteste zuerst) — an ${target.to || target.channel}`, ...history, "", `Heute ist ${new Date().toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.`].join("\n"),
    { type: "object", required: ["text"], properties: { text: { type: "string" } } },
    { task: "reply-draft", timeoutMs: 3 * 60000, maxBudgetUsd: 0.3 },
  );
  return { text: String(r.output?.text ?? "").trim(), to: target.to, subject: target.subject, channel: target.channel };
}
