import { getSqlite } from "@/db";

/**
 * What you keep on a ticket while you work on it in its focus view (ui/ticket-focus): your notes and which of its acceptance
 * criteria you ticked — by its ticket key (its Jira row and its job on an agent board share them), a row without a key by `row:<id>`.
 * Kept in the account's database, nothing goes to Jira. Server only.
 */

export type TicketFocusData = { notes: string; ticks: string[]; updatedAt: string | null };

function db() {
  const d = getSqlite();
  d.exec("create table if not exists ws_ticket_focus (ticket text primary key, notes text not null default '', ticks text not null default '[]', updated_at text not null)");
  return d;
}

const norm = (ticket: string) => {
  const t = String(ticket ?? "").trim();
  if (!t || t.length > 200) throw new Error("No such ticket.");
  return /^row:\d+$/.test(t) ? t : t.toUpperCase();
};

export function getTicketFocus(ticket: string): TicketFocusData {
  const r = db().prepare("select notes, ticks, updated_at from ws_ticket_focus where ticket = ?").get(norm(ticket)) as { notes: string; ticks: string; updated_at: string } | undefined;
  if (!r) return { notes: "", ticks: [], updatedAt: null };
  let ticks: string[] = [];
  try {
    const v = JSON.parse(r.ticks) as unknown;
    if (Array.isArray(v)) ticks = v.map(String);
  } catch {
    // (unreadable: none ticked)
  }
  return { notes: r.notes, ticks, updatedAt: r.updated_at };
}

/** Notes and/or ticks changed (what isn't given stays). */
export function saveTicketFocus(ticket: string, patch: { notes?: string; ticks?: string[] }): TicketFocusData {
  const id = norm(ticket);
  const cur = getTicketFocus(id);
  const notes = patch.notes !== undefined ? String(patch.notes).slice(0, 200_000) : cur.notes;
  const ticks = patch.ticks !== undefined ? [...new Set(patch.ticks.map(String))].slice(0, 500) : cur.ticks;
  const at = new Date().toISOString();
  db()
    .prepare("insert into ws_ticket_focus (ticket, notes, ticks, updated_at) values (?, ?, ?, ?) on conflict(ticket) do update set notes = excluded.notes, ticks = excluded.ticks, updated_at = excluded.updated_at")
    .run(id, notes, JSON.stringify(ticks), at);
  return { notes, ticks, updatedAt: at };
}
