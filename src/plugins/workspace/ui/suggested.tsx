"use client";

import { Fragment, useEffect, useState } from "react";
import { confirmAction } from "@/components/confirm";
import { toast } from "@/components/Toaster";
import { useT } from "@/components/I18nProvider";
import { actionOf } from "@/plugins/actions/catalog";
import { actionRecipientsAction, dismissRowSuggestionAction } from "../actions/rows";
import { postJson } from "./job/post-json";

type Kept = { ops: Record<string, unknown>[]; titles: string[]; why?: string };

const parse = (v: unknown): Kept | null => {
  if (typeof v !== "string" || !v) return null;
  try {
    const o = JSON.parse(v) as Kept;
    return Array.isArray(o.ops) && o.ops.length ? o : null;
  } catch {
    return null;
  }
};

/** Drafts that open for you (Outlook, Gmail, the calendar): a button — nothing is sent by Zeff. */
const OPENS = new Set(["mail-compose", "gmail-compose", "calendar-event"]);
/** A message Zeff sends itself (Teams, WhatsApp, Signal …): shown as its draft, to read and change, sent by a click. */
const isMessage = (op: Record<string, unknown>) => typeof op.body === "string" && !OPENS.has(String(op.type));

/** Where a message can go besides its own recipient (actionRecipientsAction): what it sets on the message — null takes a field off. */
type Recipient = { label: string; group: string; set: Record<string, string | null> };
const sets = (op: Record<string, unknown>, set: Recipient["set"]) => Object.entries(set).every(([k, v]) => (op[k] ?? null) === v);
/** The message with a recipient picked from the list. */
export const sendTo = (op: Record<string, unknown>, set: Recipient["set"]) => {
  const out = { ...op };
  for (const [k, v] of Object.entries(set)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
};
/** The list a message's recipient is picked from — its own recipient first when the list doesn't have it (the one it was drafted for stays picked). */
export function choicesFor(op: Record<string, unknown>, list: Recipient[]): Recipient[] {
  if (!list.length || list.some((r) => sets(op, r.set))) return list;
  const keys = [...new Set(list.flatMap((r) => Object.keys(r.set)))];
  return [{ label: String(op.to ?? op.chat ?? "—"), group: "", set: Object.fromEntries(keys.map((k) => [k, typeof op[k] === "string" ? (op[k] as string) : null])) }, ...list];
}

/**
 * A row's suggested actions (the pipeline's "suggest actions" step, a merge request's Teams note): a message is its draft — read it, change
 * it, Send (or ✕ throw it away); a draft of a mail opens for you; something done in Zeff asks once. One done goes. Nothing kept: nothing shown.
 */
export function SuggestedActions({ rowId, value, onDone }: { rowId: number; value: unknown; onDone?: () => void }) {
  const t = useT();
  // (the ones done or thrown away here: gone at once — the row lost them too, its next load shows it)
  const [used, setUsed] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // (where a message can go, per type — a Teams group chat, a colleague; the one picked per draft, as its set's JSON)
  const [lists, setLists] = useState<Record<string, Recipient[]>>({});
  const [picks, setPicks] = useState<Record<string, string>>({});
  const all = parse(value);
  const types = [...new Set((all?.ops ?? []).filter(isMessage).map((op) => String(op.type)))].sort().join(",");
  useEffect(() => {
    if (!types) return;
    let live = true;
    void Promise.all(types.split(",").map(async (type) => [type, await actionRecipientsAction(type)] as const)).then((rs) => {
      if (live) setLists(Object.fromEntries(rs.map(([type, r]) => [type, r.ok ? r.recipients : []])));
    });
    return () => {
      live = false;
    };
  }, [types]);
  const shown = all ? all.ops.map((op, i) => ({ op, key: JSON.stringify(op), title: all.titles[i] ?? String(op.type) })).filter((x) => !used.includes(x.key)) : [];
  if (!all || !shown.length) return null;
  const gone = (key: string) => {
    setUsed((u) => [...u, key]);
    onDone?.();
  };
  /** A draft's recipient as picked (null: the one it was drafted for). */
  const picked = (key: string): Recipient["set"] | null => (picks[key] ? (JSON.parse(picks[key]) as Recipient["set"]) : null);
  const run = async (op: Record<string, unknown>, key: string, title: string) => {
    const message = isMessage(op);
    const body = message ? (edits[key] ?? String(op.body)).trim() : "";
    if (message && !body) return;
    if (!message && !OPENS.has(String(op.type)) && !confirmAction(`${title}\n\n${typeof op.body === "string" ? op.body : ""}`.trim())) return;
    setBusy(key);
    const to = message ? picked(key) : null;
    // (through a route: a message through the automation Chrome takes up to minutes — a server action waited behind the board's own reading)
    const r = await postJson<{ href: string | null; what: string | null }>("/api/workspace/row-action", { rowId, op: message ? { ...(to ? sendTo(op, to) : op), body } : op, from: op });
    setBusy(null);
    if (!r.ok) return void toast(r.error, { tone: "error" });
    if (r.href) return void window.open(r.href, "_blank");
    toast(message ? t("Sent.") : (r.what ?? t("Done.")), { tone: "ok" });
    gone(key);
  };
  const dismiss = async (op: Record<string, unknown>, key: string) => {
    setBusy(key);
    const r = await dismissRowSuggestionAction(rowId, op);
    setBusy(null);
    if (!r.ok) return void toast(r.error, { tone: "error" });
    toast(t("Draft thrown away."), { tone: "ok" });
    gone(key);
  };
  const messages = shown.filter((x) => isMessage(x.op));
  const others = shown.filter((x) => !isMessage(x.op));
  return (
    <div className="space-y-1.5 rounded-lg border border-indigo-100 bg-indigo-50/50 p-2 text-sm dark:border-indigo-900 dark:bg-indigo-950/20" data-suggested>
      <p className="text-xs text-zinc-500">
        ⚡ {t("Suggested")}
        {all.why ? ` — ${all.why}` : ""}
      </p>
      {messages.map(({ op, key, title }) => {
        const choices = choicesFor(op, lists[String(op.type)] ?? []);
        const to = picked(key);
        const now = to ?? choices.find((r) => sets(op, r.set))?.set ?? null;
        // (another recipient picked: the heading says so — "Teams message to the team's chat")
        const heading = to && !sets(op, to) ? (actionOf(String(op.type) as never)?.title?.(sendTo(op, to) as never, t) ?? title) : title;
        const groups = [...new Set(choices.map((r) => r.group))];
        return (
        <div key={key} data-suggested-draft>
          <div className="flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-300">
            <span className="truncate font-medium">💬 {heading}</span>
            <button type="button" className="icon-btn ml-auto !size-5" disabled={!!busy} title={t("Throw this draft away")} aria-label={t("Throw this draft away")} onClick={() => void dismiss(op, key)}>
              ✕
            </button>
          </div>
          {choices.length > 1 && (
            <label className="mt-0.5 flex items-center gap-1 text-xs text-zinc-500">
              {t("Recipient")}
              <select className="input !h-7 min-w-0 flex-1 !py-0 text-xs" value={now ? JSON.stringify(now) : ""} disabled={!!busy} onChange={(e) => setPicks({ ...picks, [key]: e.target.value })}>
                {groups.map((g) => {
                  const opts = choices.filter((r) => r.group === g).map((r) => (
                    <option key={JSON.stringify(r.set)} value={JSON.stringify(r.set)}>
                      {r.label}
                    </option>
                  ));
                  return g ? (
                    <optgroup key={g} label={g}>
                      {opts}
                    </optgroup>
                  ) : (
                    <Fragment key="">{opts}</Fragment>
                  );
                })}
              </select>
            </label>
          )}
          <textarea className="input mt-0.5 w-full text-sm" rows={3} value={edits[key] ?? String(op.body)} readOnly={busy === key} aria-label={title} onChange={(e) => setEdits({ ...edits, [key]: e.target.value })} />
          <button type="button" className="btn btn-primary btn-sm mt-1" disabled={!!busy || !(edits[key] ?? String(op.body)).trim()} aria-busy={busy === key || undefined} onClick={() => void run(op, key, title)}>
            {busy === key ? "…" : t("Send")}
          </button>
        </div>
        );
      })}
      {others.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {others.map(({ op, key, title }) => (
            <button key={key} type="button" className="btn btn-sm" disabled={!!busy} title={typeof op.body === "string" ? op.body : undefined} onClick={() => void run(op, key, title)}>
              {title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
