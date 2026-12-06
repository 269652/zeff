import { jobNumbersByTicket, listWeekTickets, type TicketSuggestion } from "./entries";
import { jobsByNumber } from "./jobs";
import { ticketSuggestions as jiraTicketSuggestions } from "./jira/store";
import type { WeekInfo } from "./week";

/**
 * Ticket suggestions for the entry form: the week's booked tickets first (they
 * carry a real job + description), then open Jira tickets not already listed.
 * Each carries the job to auto-select (linked job, else booking history). By key — with a
 * limit, at most that many in the order they matter (the week's and yours first, the newest next).
 */
export function getEntryTicketSuggestions(week: WeekInfo, limit = 0): TicketSuggestion[] {
  const byKey = new Map<string, TicketSuggestion>();
  const booked = new Set<string>();
  for (const t of listWeekTickets(week)) {
    byKey.set(t.ticket.toLowerCase(), t);
    booked.add(t.ticket.toLowerCase());
  }
  let history: Map<string, string> | undefined;
  const jobs = jobsByNumber();
  for (const j of jiraTicketSuggestions()) {
    const key = j.ticket.toLowerCase();
    if (byKey.has(key)) continue;
    const jobNumber = j.jobNumber ?? (history ??= jobNumbersByTicket()).get(j.ticket.trim().toLowerCase());
    const job = jobNumber ? jobs.get(jobNumber.trim().toLowerCase()) : undefined;
    byKey.set(key, {
      ticket: j.ticket,
      jobId: job?.id ?? 0,
      jobNumber: jobNumber ?? "",
      jobName: job?.name ?? "",
      description: j.summary,
      assignee: j.assignee,
      mine: j.mine,
    });
  }
  const byTicket = (a: TicketSuggestion, b: TicketSuggestion) => a.ticket.localeCompare(b.ticket, undefined, { numeric: true });
  const all = [...byKey.values()];
  if (!limit || all.length <= limit) return all.sort(byTicket);
  // More than fit: the week's booked tickets and yours first, then the newest — the oldest are left out, not the new ones (and a list
  // shown before anything is typed starts with what you work on).
  const first = (x: TicketSuggestion) => (booked.has(x.ticket.toLowerCase()) || x.mine ? 0 : 1);
  return all.sort((a, b) => first(a) - first(b) || byTicket(b, a)).slice(0, limit);
}
