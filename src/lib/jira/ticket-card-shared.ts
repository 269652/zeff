import type { JiraStatusCategory } from "@/db/schema";

/**
 * Cards for own ticket keys (KB-…, WS-…) come from lib/items/tickets, which registers itself here when it loads (the server's
 * start loads it through the plugins' contributions). A slot, not an import: jira/store importing lib/items statically tied the
 * jira, items, todos and repos stores into one ~180-module cluster that every page compiled (docs/plugins/performance.md).
 */
type OwnTicketCards = (keys: string[]) => Record<string, TicketCard>;
const g = globalThis as { __zeffOwnTicketCards?: OwnTicketCards };
export const provideOwnTicketCards = (fn: OwnTicketCards): void => void (g.__zeffOwnTicketCards = fn);
export const ownTicketCards: OwnTicketCards = (keys) => g.__zeffOwnTicketCards?.(keys) ?? {};

/** What the ticket hover card shows — server-free, so client components can take it as a prop. */
export type TicketCard = {
  key: string;
  /** The ticket in Jira (stored browse URL, else derived from the other tickets' base URL). */
  url: string | null;
  /** Whether Zeff has the ticket from a Jira sync (else only the key and the link are known). */
  synced: boolean;
  summary: string;
  description: string | null;
  status: string;
  statusCategory: JiraStatusCategory;
  issueType: string | null;
  priority: string | null;
  assignee: string | null;
  openedAt: string | null;
  resolvedAt: string | null;
  /** The Zeff job the ticket books on, when set on the Jira tab. */
  jobNumber: string | null;
};
