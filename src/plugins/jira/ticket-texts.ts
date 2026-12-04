import { getSqlite } from "@/db";
import { resolvedCommentIds } from "@/lib/resolved";
import type { TicketText } from "@/plugins/work/mcp-point";

/**
 * A Jira ticket's description and its comments, as Zeff's mirror has them (newest comment first, at most 40) — each comment with its ref
 * and whether it is marked done — for Work's ticket links and the agent jobs' new requests.
 */
export function jiraTicketTexts(ticket: string): TicketText[] {
  const db = getSqlite();
  const key = ticket.toUpperCase();
  try {
    const t = db.prepare("select description from jira_tickets where key = ?").get(key) as { description: string | null } | undefined;
    const comments = db.prepare("select id, author, at, body from jira_comments where ticket = ? order by at desc limit 40").all(key) as { id: string; author: string | null; at: string | null; body: string }[];
    const done = resolvedCommentIds(comments.map((c) => c.id));
    return [
      ...(t?.description ? [{ what: "Beschreibung", text: t.description }] : []),
      ...comments.map((c) => ({ what: "Kommentar", by: c.author, at: c.at, text: c.body, ref: `jira-comment:${c.id}`, resolved: done.has(c.id) })),
    ];
  } catch {
    return [];
  }
}
