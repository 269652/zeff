import { addTodoAiNote, listTodos, promoteApprovedMerges } from "./store";
import { t } from "@/lib/i18n/server";
import type { TodoView } from "./shared";

/**
 * A merge blessed in words: a message ("der MR kann gemerged werden", "ready to merge", "LGTM") counts as the approval a merge todo
 * waits for — the todo moves from "waiting on others" to yours (the same move a formal GitLab approval makes, todos/store.ts
 * promoteApprovedMerges), with the words kept on the todo as a note saying who said so and where. The channels' syncs call this with
 * their new messages (Teams today); the detection is theirs to share.
 */

/** A message that may bless a merge: its words, where they were said, and what else names the ticket (a thread's subject). */
export type BlessingMessage = {
  text: string;
  /** More texts that name what it is about (the thread's subject, the channel) — searched for the ticket, not for the blessing. */
  about?: (string | null | undefined)[];
  /** The addresses of the message's own links, where its words show them shortened. */
  links?: string;
  /** What the same person sent right before and after (a link posted next to the words) — read only when the message itself names nothing. */
  near?: (string | null | undefined)[];
  /** Who said it. */
  by: string;
  /** Where (a channel's name the note names: "Teams"). */
  via: string;
  /** A link to the message. */
  url?: string;
};

const SENTENCE = /(?<=\?)|[.!\n;]+/;
/** Words that bless a merge, one sentence at a time. */
const BLESSINGS = [
  /^\W*(?:(?:ok(?:ay)?|ja|passt)\W+)?dann\s+(?:(?:ein)?mal\s+|gerne?\s+|einfach\s+|bitte\s+)?mergen\W*$/i, // Dann einmal mergen
  /\b(kann|kannst|könn(en|t)|darf|dürfen)\b[^,]*\bge?merge?[dt]?\b/i, // kann gemerged/gemergt werden, kann man mergen
  /\b(bitte|gerne|einfach|ruhig|jetzt)\s+(mergen|merge)\b/i,
  /\bmerge\s+(it|that|this|away|whenever)\b/i,
  /\b(can|could|may)\s+be\s+merged\b/i,
  /\b(ready|good|ok|okay|safe|free)\s+to\s+merge\b/i,
  /\bplease\s+merge\b/i,
  /\bLGTM\b/,
  /\bfreigegeben\b/i,
  /\bapproved\b/i,
];
/** A word that takes it back in the same sentence ("noch nicht mergen", "don't merge yet", "erst wenn …"). */
const NOT = /\b(nicht|nix|kein(e|en)?|noch|erst|bevor|warte(t|n)?|not|no|never|don'?t|do not|can'?t|cannot|shouldn'?t|wouldn'?t|hold|wait|before|until|unless)\b/i;

/** A sentence that blesses: says so, is no question, and doesn't take it back in the same breath. */
const blesses = (s: string): boolean => !/\?\s*$/.test(s) && !NOT.test(s) && BLESSINGS.some((re) => re.test(s));

/** Whether these words bless a merge — some sentence says so and doesn't take it back in the same breath. */
export const approvesMerge = (text: string): boolean => String(text ?? "").split(SENTENCE).some(blesses);

/** The sentence that blesses (for the note), trimmed. */
const blessingWords = (text: string): string => (String(text ?? "").split(SENTENCE).find(blesses) ?? text).trim().slice(0, 160);

const TICKET = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;
/** The merge an open todo waits to run (ops gitlab-merge): its MR key and iid ref. */
const mergesWaiting = (): { todo: TodoView; key: string; iid: string }[] =>
  listTodos({ status: "open" })
    .filter((t) => !t.byWorker && !t.mergedInto)
    .flatMap((t) => {
      const op = t.ops.find((o) => o.type === "gitlab-merge") as { type: string; project?: string; iid?: number | string } | undefined;
      return op?.project && op.iid !== undefined ? [{ todo: t, key: `mr:${op.project}!${op.iid}`, iid: String(op.iid) }] : [];
    });

/**
 * A message read as a merge approval: when its words bless a merge, the merge todos it names — by the MR (!169, its GitLab link) or by
 * the ticket the message or its thread names — move to you, the words kept on each as a note. The ids of the todos moved (none when the
 * message blesses nothing or names nothing known; a todo already yours gets the note but isn't listed).
 */
export function blessMergesFromMessage(msg: BlessingMessage): number[] {
  const text = String(msg.text ?? "");
  if (!text.trim() || !approvesMerge(text)) return [];
  const waiting = mergesWaiting();
  if (!waiting.length) return [];
  // The MR it names: !169 in the words, or its merge-request link; else the ticket the message or its thread (subject, channel) names.
  const named = (words: string, about: string) => {
    const byMr = waiting.filter((w) => new RegExp(`(^|[^\\w!])!${w.iid}\\b`).test(words) || new RegExp(`/merge_requests/${w.iid}\\b`).test(words));
    if (byMr.length) return byMr;
    const tickets = new Set(about.toUpperCase().match(TICKET) ?? []);
    return waiting.filter((w) => w.todo.ticket && tickets.has(w.todo.ticket.toUpperCase()));
  };
  let hit = named(`${text} ${msg.links ?? ""}`, [text, ...(msg.about ?? [])].filter(Boolean).join(" "));
  const near = (msg.near ?? []).filter(Boolean).join(" ");
  if (!hit.length && near) hit = named(near, near);
  if (!hit.length) return [];
  const movable = hit.filter((w) => w.todo.owner === "other");
  if (movable.length) promoteApprovedMerges(new Set(movable.map((w) => w.key)));
  for (const w of hit)
    addTodoAiNote(w.todo.id, { text: t("{by} ({via}): “{words}” — taken as the approval to merge.", { by: msg.by, via: msg.via, words: blessingWords(text) }), by: msg.by, ...(msg.url ? { url: msg.url, urlLabel: msg.via } : {}) });
  return movable.map((w) => w.todo.id);
}
