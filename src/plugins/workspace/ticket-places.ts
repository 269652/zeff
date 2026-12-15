import { getSqlite } from "@/db";

/**
 * Where a Jira ticket is in the Workspace: its row on a Jira board (a database Jira's sync keeps — the one changed last when it is on
 * several), its job on an agents board (that row sent there) and the agents board it could be sent to. What a ticket's card opens and
 * offers (plugins/jira/ref-card.ts), what workspace.send-ticket starts from. Reads only — no Jira. Server only.
 */
export type TicketPlaces = {
  row: { id: number; db: number; board: string; href: string } | null;
  job: { id: number; db: number; board: string; href: string; state: string } | null;
  agents: { id: number; title: string; href: string } | null;
};

export async function ticketPlaces(ticket: string): Promise<TicketPlaces> {
  const key = String(ticket ?? "").trim().toUpperCase();
  const { agentsBoard } = await import("./agents-board");
  const agents = agentsBoard();
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return { row: null, job: null, agents };
  const { databaseSource } = await import("./collections");
  const { getDatabase } = await import("./store");
  const { pageHref } = await import("./slugs");
  let rows: { id: number; db_id: number }[] = [];
  try {
    rows = getSqlite()
      .prepare("select id, db_id from ws_pages where archived_at is null and db_id is not null and upper(json_extract(props, '$.ticketkey')) = ? order by updated_at desc")
      .all(key) as typeof rows;
  } catch {
    return { row: null, job: null, agents }; // (no Workspace tables yet)
  }
  const on = rows.find((r) => databaseSource(r.db_id) === "jira");
  const row = on ? { id: on.id, db: on.db_id, board: getDatabase(on.db_id)?.page.title ?? "", href: pageHref(on.id) } : null;
  const chip = row ? (await (await import("./jobs")).agentJobsOf([row.id]))[row.id] : undefined;
  let job = chip ? { id: chip.rowId, db: chip.dbId, board: chip.board, href: pageHref(chip.rowId), state: chip.state } : null;
  // (a job made of the ticket itself — it was on no Workspace board: found by its key on a jobs board)
  const own = job ? undefined : rows.find((r) => getDatabase(r.db_id)?.schema.jobs);
  if (own) {
    const state = (await import("./jobs")).stateOf(own.id);
    if (state) job = { id: own.id, db: own.db_id, board: getDatabase(own.db_id)?.page.title ?? "", href: pageHref(own.id), state };
  }
  return { row, job, agents };
}
