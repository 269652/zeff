import { getSqlite } from "@/db";

/**
 * What a Teams message points at by link. The text shows a link shortened ("…/-/merge…"), its full address is only in the html's href;
 * and a link is often posted as a message of its own right before or after the words about it.
 */

/** A link posted this close to the words belongs to them. */
const NEAR_MS = 2 * 60_000;

export const hrefsOf = (html: string | null | undefined): string => [...new Set([...String(html ?? "").matchAll(/href="([^"]+)"/g)].map((m) => m[1]))].join(" ");

/** The links the same person sent in the same conversation right before and after a message ("" when none). */
export function nearbyLinks(m: { key: string; at: string }): string {
  const db = getSqlite();
  const own = db.prepare("select conversation_id c, sender_id s from teams_messages where key = ?").get(m.key) as { c: string; s: string | null } | undefined;
  const at = Date.parse(m.at);
  if (!own?.s || !Number.isFinite(at)) return "";
  const rows = db
    .prepare("select html from teams_messages where conversation_id = ? and sender_id = ? and key != ? and sent_at between ? and ?")
    .all(own.c, own.s, m.key, new Date(at - NEAR_MS).toISOString(), new Date(at + NEAR_MS).toISOString()) as { html: string | null }[];
  return rows.map((r) => hrefsOf(r.html)).filter(Boolean).join(" ");
}
