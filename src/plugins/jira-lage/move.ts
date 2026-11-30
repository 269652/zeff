import { sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { errorMessage, ValidationError } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { resultToPayload } from "@/lib/mcp/stdio";
import { norm, transitionsOf } from "@/lib/jira/transitions";
import { KEY_PROP } from "@/plugins/workspace/collections";
import { getDatabase, getPage, setCell } from "@/plugins/workspace/store";
import { boardColumns } from "./board";
import { boardOfDatabase } from "./to-workspace";

/**
 * A card of a Jira board's database moved to another column: the ticket is moved in Jira — the transition that leads into one of the
 * column's statuses (or one named like the column) — and the card stands there at once. Jira refusing it (no such transition from
 * here, a field it wants): an error that says so; the card stays where Jira has it. Server only.
 */
export async function moveJiraCard(rowId: number, toOptionId: string): Promise<string> {
  const row = getPage(rowId);
  const dbId = row?.dbId ?? null;
  const board = dbId ? boardOfDatabase(dbId) : null;
  if (!row || !dbId || board === null) throw new ValidationError(t("This card isn't on a Jira board."));
  const key = String(row.props[KEY_PROP] ?? "").trim().toUpperCase();
  if (!key) throw new ValidationError(t("This card has no ticket key."));
  const statusProp = getDatabase(dbId)!.schema.properties.find((p) => p.id === "jirastatus");
  const column = statusProp?.options?.find((o) => o.id === toOptionId)?.name;
  if (!statusProp || !column) throw new ValidationError(t("That column isn't one of Jira's."));
  // The statuses that column holds on the Jira board (its own name when Jira's configuration isn't to be had).
  const cols = (await boardColumns(board)).columns;
  const statuses = cols?.find((c) => norm(c.name) === norm(column))?.statuses ?? [];
  const wanted = [...statuses, column].map(norm);
  const { jiraRestClient } = await import("@/lib/jira/connection");
  const rest = jiraRestClient();
  let to: string;
  if (rest) {
    const list = transitionsOf(resultToPayload(await rest.call("jira_get_transitions", { issue_key: key })));
    const hit = list.find((x) => x.to && wanted.includes(norm(x.to))) ?? list.find((x) => wanted.includes(norm(x.name)));
    if (!hit) throw new ValidationError(t("Jira has no way from here to “{column}” for {key} — possible: {list}.", { column, key, list: list.map((x) => x.to ?? x.name).join(", ") || t("none") }));
    try {
      await rest.call("jira_transition_issue", { issue_key: key, transition_id: hit.id });
    } catch (e) {
      throw new ValidationError(t("Jira refused to move {key}: {error}", { key, error: errorMessage(e).slice(0, 300) }));
    }
    to = hit.to ?? hit.name;
  } else {
    // (no REST token: through the Jira plugin's own session, as the briefing's actions do)
    const ops = await import("@/lib/jira/port-ops");
    if (!(await ops.jiraPortOn())) throw new ValidationError(t("Jira can't be written from here — set a token under Settings → Secrets → Jira."));
    to = statuses[0] ?? column;
    await ops.runJiraPortOps([{ type: "transition" as const, ticket: key, to }], { plain: true });
  }
  // Here at once: the card in its column, the ticket's status as Jira has it now (the next sync confirms).
  setCell(rowId, statusProp.id, toOptionId);
  getDb().update(schema.jiraTickets).set({ status: to }).where(sql`upper(${schema.jiraTickets.key}) = ${key}`).run();
  return t("{key} → {status} in Jira.", { key, status: to });
}
