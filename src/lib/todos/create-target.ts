/**
 * Where a ticket to be created goes (a jira-create's `ticket`): its source ticket if Jira's copy here knows it, else its project
 * (a key's prefix, or a project key) if one of the known projects — the only project there is, when nothing is named. Null: no place
 * known. And whether a todo stands for creating a ticket ("Ticket anlegen: …", "Story erstellen"). Server only.
 */
import { getSqlite } from "@/db";

/** The Jira projects tickets here are of (their keys' prefixes), most tickets first. */
export function jiraProjects(): string[] {
  try {
    const rows = getSqlite()
      .prepare("select substr(key, 1, instr(key, '-') - 1) as p, count(*) as n from jira_tickets where instr(key, '-') > 1 group by p order by n desc")
      .all() as { p: string }[];
    return rows.map((r) => r.p).filter((p) => /^[A-Z][A-Z0-9]+$/.test(p) && p !== "KB");
  } catch {
    return [];
  }
}

const knownTicket = (key: string): boolean => {
  try {
    return !!getSqlite().prepare("select 1 from jira_tickets where key = ?").get(key);
  } catch {
    return false;
  }
};

/** The ticket or project a new ticket is created from — `named` as the AI gave it, `fallback` the todo's own ticket. */
export function createTarget(named: string | null | undefined, fallback?: string | null, projects: string[] = jiraProjects()): string | null {
  for (const raw of [named, fallback]) {
    const v = (raw ?? "").trim().toUpperCase();
    if (!v || v.startsWith("KB-")) continue;
    if (v.includes("-") && knownTicket(v)) return v;
    const project = v.split("-")[0];
    if (projects.includes(project)) return project;
  }
  return projects.length === 1 ? projects[0] : null;
}

/**
 * A ticket whose labels and components a new one of this project takes, when it comes from no ticket — they put a ticket on its board:
 * the newest open one on the board your open tickets of the project are on (most of them), else the project's busiest board. Null: none known.
 */
export function boardTemplate(project: string): string | null {
  try {
    const db = getSqlite();
    const like = `${project.toUpperCase()}-%`;
    const boardOf = (mine: boolean) =>
      (db.prepare(`select board_id as b from jira_tickets where key like ? and board_id is not null and resolved_at is null ${mine ? "and mine = 1" : ""} group by board_id order by count(*) desc limit 1`).get(like) as { b: number } | undefined)?.b;
    const board = boardOf(true) ?? boardOf(false);
    if (board == null) return null;
    const row = db.prepare("select key from jira_tickets where key like ? and board_id = ? and resolved_at is null order by mine desc, id desc limit 1").get(like, board) as { key: string } | undefined;
    return row?.key ?? null;
  } catch {
    return null;
  }
}

/** A todo that stands for creating a ticket. */
export const isCreateTicketTodo = (text: string): boolean =>
  /\b(ticket|story|task|bug|aufgabe|vorgang)s?\b[^.\n]{0,80}?(?<!\p{L})(anlegen|erstellen|aufmachen|eröffnen|create|open)(?!\p{L})/iu.test(text) ||
  /^\s*(ticket|story|task)s?\s+(anlegen|erstellen)\b/iu.test(text);
