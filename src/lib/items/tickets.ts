import type { Issue } from "@/lib/runs/collect";
import { attentionLabels, isAttention } from "@/lib/runs/shared";
import { contextByTicket, lageByTicket, type TicketContextItem } from "@/lib/runs/ticket-lage";
import { ticketChats, type ChatItem } from "@/lib/runs/ticket-chat";
import type { TicketAction, TicketQuestion } from "@/lib/runs/shared";
import { todoBriefs } from "@/lib/todos/store";
import { nextRemindersOf } from "@/lib/reminders";
import { t } from "@/lib/i18n/server";
import { provideOwnTicketCards, type TicketCard } from "@/lib/jira/ticket-card-shared";
import { isInstalled } from "@/plugins/state";
import type { ExtraTodo, TicketExtras } from "./shared";
import { itemsByKeys, listCollections, collectionItems, type Item, type ItemPhase } from "./index";

/**
 * The rows of board databases in the briefing (a Workspace database with a board view by status —
 * moved Kanban boards among them) as tickets of the Lage, like Kanban's cards (kanbanLageTickets,
 * which keeps Kanban's own boards): their key KB-<id> or WS-<id>, their status the ticket's, the
 * other statuses where they can go. Done ones stay a few days (what got done is part of it).
 */

const DONE_DAYS = 3;
const CATEGORY: Record<ItemPhase, string> = { todo: "todo", doing: "inprogress", done: "done" };

export type BoardLageTicket = { issue: Issue; url: string; columns: string[]; done: boolean; board: string };

export function boardLageTickets(): BoardLageTicket[] {
  const since = Date.now() - DONE_DAYS * 864e5;
  const out: BoardLageTicket[] = [];
  for (const col of listCollections({ briefing: true })) {
    // A database a sync keeps (Jira) brings its tickets from there.
    if (col.kind !== "board" || col.source) continue;
    const statuses = col.statuses ?? [];
    for (const it of collectionItems(col.id) ?? []) {
      if (!it.key) continue;
      // A row without a status sits in the first column.
      const status = it.status ?? (statuses[0] ? { name: statuses[0], phase: "todo" as const } : null);
      const done = status?.phase === "done";
      if (done && Date.parse(it.updatedAt ?? "") < since) continue;
      out.push({ board: col.name, done, columns: statuses.filter((s) => s !== status?.name), url: it.href, issue: issueOf(it, col.name, status) });
    }
  }
  return out;
}

/** A ticket's detail beyond its card: the questions, suggested actions and flags of its Lage, its context, its chat. */
export type TicketDetail = { questions: TicketQuestion[]; actions: TicketAction[]; flags: string[]; context: TicketContextItem[]; chat: ChatItem[] };

/** The heavier modules of a ticket's detail view (fetched when it opens), by its key. */
export function ticketDetail(key: string): TicketDetail {
  const k = key.trim().toUpperCase();
  const { byKey, tickets } = lageByTicket();
  const l = byKey.get(k);
  return { questions: l?.questions ?? [], actions: l?.actions ?? [], flags: l?.flags ?? [], context: contextByTicket(tickets).get(k) ?? [], chat: ticketChats([k]).get(k) ?? [] };
}

/**
 * Hover cards for own ticket keys whose item is a row (a moved card's KB-…, a row's WS-…): its title,
 * status, page and database. Kanban's cards still on Kanban aren't here (kanbanTicketCards).
 */
export function itemTicketCards(keys: string[]): Record<string, TicketCard> {
  const items = itemsByKeys(keys);
  const names = new Map(listCollections().map((c) => [c.id, c.name]));
  const out: Record<string, TicketCard> = {};
  for (const [key, it] of items) {
    if (it.kind !== "row") continue;
    out[key] = {
      key,
      url: it.href,
      synced: true,
      summary: it.title,
      description: it.text || null,
      status: it.status?.name ?? "",
      statusCategory: (it.status ? CATEGORY[it.status.phase] : "todo") as TicketCard["statusCategory"],
      issueType: names.get(it.collectionId) ?? null,
      priority: null,
      assignee: it.assignee,
      openedAt: it.createdAt,
      resolvedAt: it.status?.phase === "done" ? it.updatedAt : null,
      jobNumber: null,
    };
  }
  return out;
}

/**
 * What a card shows from Zeff, by ticket key (upper case): what the Lage says about it (its last run)
 * and its todos — the checklist (open first). Only keys with something to show; nothing without Todos.
 */
export function ticketExtras(keys: string[]): Record<string, TicketExtras> {
  if (!isInstalled("todos")) return {};
  const wanted = new Set(keys.map((k) => k.trim().toUpperCase()));
  if (!wanted.size) return {};
  const todos = new Map<string, ExtraTodo[]>();
  // (only the todos on these tickets get their reminders read)
  const onThese = todoBriefs().filter((todo) => todo.status !== "dismissed" && [todo.ticket, ...todo.alsoTickets].some((x) => !!x && wanted.has(x.toUpperCase())));
  const reminderOf = nextRemindersOf(onThese.map((x) => x.id));
  for (const todo of onThese) {
    for (const k of new Set([todo.ticket, ...todo.alsoTickets].flatMap((x) => (x ? [x.toUpperCase()] : []))))
      if (wanted.has(k)) todos.set(k, [...(todos.get(k) ?? []), { id: todo.id, text: todo.text, owner: todo.owner, status: todo.status === "done" ? "done" : "open", due: todo.due, reminder: reminderOf.get(todo.id)?.at ?? null }]);
  }
  const { byKey } = lageByTicket();
  const out: Record<string, TicketExtras> = {};
  for (const k of wanted) {
    const l = byKey.get(k);
    const list = (todos.get(k) ?? []).sort((a, b) => (a.status === b.status ? 0 : a.status === "open" ? -1 : 1));
    if (!l && !list.length) continue;
    const attention = l && isAttention(l.attention) ? l.attention : null;
    out[k] = { attention, attentionLabel: attention ? attentionLabels(t)[attention] : null, lead: l?.lead ?? null, summary: l?.summary ?? null, happened: (l?.happened ?? []).slice(-6), todos: list };
  }
  return out;
}

function issueOf(it: Item, board: string, status: Item["status"]): Issue {
  return {
    key: it.key!,
    summary: it.title,
    description: [`Eigene Karte in der Workspace-Datenbank „${board}“ in Zeff, kein Jira-Ticket.`, it.labels.length ? `Labels: ${it.labels.join(", ")}` : "", it.due ? `Fällig: ${it.due}` : "", it.text]
      .filter(Boolean)
      .join("\n"),
    browse_url: it.href,
    status: status ? { name: status.name, category: CATEGORY[status.phase] } : undefined,
    issue_type: { name: "Workspace-Karte" },
    assignee: it.assignee ? { display_name: it.assignee } : undefined,
    created: it.createdAt ?? undefined,
    updated: it.updatedAt ?? undefined,
    comments: [],
  };
}

// Own keys' hover cards for jira/store's getTicketCards — through the slot (ticket-card-shared.ts), so the jira store never
// imports this module. Registered when this module loads: the server's start does (plugins/contributions reaches it).
provideOwnTicketCards(itemTicketCards);
