import { getSqlite } from "@/db";
import { hrefsOf, nearbyLinks } from "./links";

/**
 * Teams messages that bless a merge ("der MR kann gemerged werden"): each is read once (a table of its own, as the todo review keeps
 * its marks) and handed to the kernel's merge approval (lib/todos/merge-approval.ts) — the merge todo it names (by the MR's !ref or
 * link, or the ticket the message or its thread names) moves to you, the words kept on the todo. Run after every Teams sync.
 */

/** How far back a first run reads (older blessings: their merge todo is usually gone or done by then). */
const DAYS = 7;

export async function scanTeamsForMergeApprovals(): Promise<number> {
  const db = getSqlite();
  db.exec("create table if not exists teams_merge_approvals (key text primary key, at text not null)");
  type R = { key: string; sent_at: string; sender_name: string | null; place: string | null; subject: string | null; text: string; link: string; html: string | null };
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const rows = db
    .prepare(`select m.key, m.sent_at, m.sender_name, m.place, m.subject, m.text, m.link, m.html from teams_messages m left join teams_merge_approvals a on a.key = m.key where a.key is null and m.sent_at >= ? order by m.sent_at`)
    .all(since) as R[];
  if (!rows.length) return 0;
  const { blessMergesFromMessage } = await import("@/lib/todos/merge-approval");
  const seen = db.prepare("insert or ignore into teams_merge_approvals (key, at) values (?, ?)");
  const at = new Date().toISOString();
  let moved = 0;
  for (const m of rows) {
    try {
      moved += blessMergesFromMessage({ text: m.text, about: [m.subject, m.place], links: hrefsOf(m.html), near: [nearbyLinks({ key: m.key, at: m.sent_at })], by: m.sender_name ?? "Teams", via: "Teams", url: m.link }).length;
    } catch (e) {
      console.error("[teams-merge]", e);
    }
    seen.run(m.key, at);
  }
  return moved;
}
