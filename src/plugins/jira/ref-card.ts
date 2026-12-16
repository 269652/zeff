import type { RefCardProvider } from "@/lib/refs/point";
import type { RefTone } from "@/lib/refs/shared";

const TONE: Record<string, RefTone> = { todo: "muted", inprogress: "info", done: "good", unknown: "muted" };
const day = (s: string | null | undefined) => (/^\d{4}-\d{2}-\d{2}/.test(s ?? "") ? s!.slice(0, 10) : "");

/** Jira wiki markup to readable text: code/quote blocks, headings, [label|url] links, *bold*. */
const plain = (text: string) =>
  text
    .replace(/\{(?:code|noformat|quote|panel|color)(?::[^}]*)?\}/g, "")
    .replace(/^h[1-6]\.\s*/gm, "")
    .replace(/\[([^|\]]+)\|[^\]]+\]/g, "$1")
    .replace(/\[~[^\]]+\]/g, "@…")
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|$|[.,:;!?])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Where a ticket is in the Workspace, for its card: its job on the agents board and its row on a Jira board (what the card opens —
 * the key clicked goes there, not to Jira), the job's state, and — not sent yet — "Send to the agents board" (workspace.send-ticket:
 * a ticket on no Workspace board yet is synced from Jira first).
 */
async function inWorkspace(key: string, t: Parameters<RefCardProvider["card"]>[1]["t"]) {
  const p = await (await import("@/plugins/workspace/ticket-places")).ticketPlaces(key).catch(() => null);
  const links = [
    ...(p?.job ? [{ label: t("Its job on “{board}”", { board: p.job.board }), href: p.job.href }] : []),
    ...(p?.row ? [{ label: t("On “{board}”", { board: p.row.board }), href: p.row.href }] : []),
  ];
  // (the quick button on — "🤖 Send to agent": sent and its agent starts, one click; off: onto the board, to hand it to the agents there)
  const quick = (await import("@/plugins/workspace/agents-board")).quickSendOn();
  const send = p?.agents && !p.job
    ? quick
      ? [{ label: t("🤖 Send to agent"), do: "workspace.send-ticket", with: { ticket: key, start: true }, tip: t("Onto “{board}” — its agent starts at once", { board: p.agents.title }) }]
      : [{ label: t("🤖 Send to the agents board"), do: "workspace.send-ticket", with: { ticket: key }, tip: p.row ? t("Onto “{board}” as a job, linked to its row on “{row}”", { board: p.agents.title, row: p.row.board }) : t("Onto “{board}” as a job — Jira's sync brings it onto its Workspace board first", { board: p.agents.title }) }]
    : [];
  return {
    links,
    facts: p?.job ? [{ label: t("Agents board"), value: p.job.state }] : [],
    more: { ...(links[0] ? { href: links[0].href } : {}), ...(send.length ? { actions: send } : {}) },
  };
}

/** A ticket key's card: its summary, status, assignee, priority, when it changed, the last comment — as the Jira sync kept it; where it is in the Workspace, and sending it to the agents board. */
export const TICKET_REF_CARD: RefCardProvider = {
  kind: "ticket",
  card: async (id, { t }) => {
    const key = id.toUpperCase();
    const { getTicketCards, getJiraTicket } = await import("@/lib/jira/store");
    const c = getTicketCards([key])[key];
    if (!c) return null;
    const jira = c.url ? [{ label: t("Open in Jira ↗"), href: c.url, external: true }] : [];
    const ws = await inWorkspace(key, t);
    const links = [...ws.links, ...jira];
    if (!c.synced) return { kind: "ticket", id: key, eyebrow: key, title: key, note: t("Not synced from Jira yet — sync on the Jira tab for its title and details."), links, ...ws.more };
    const updated = day(getJiraTicket(key)?.updatedAt);
    const { commentsOfTickets } = await import("@/lib/jira/comments");
    const last = commentsOfTickets([key], 1).get(key)?.[0];
    return {
      kind: "ticket",
      id: key,
      eyebrow: [key, c.issueType].filter(Boolean).join(" · "),
      title: c.summary || t("No title"),
      badges: c.status ? [{ label: c.status, tone: TONE[c.statusCategory] ?? "muted" }] : [],
      facts: [
        ...(c.assignee ? [{ label: t("Assignee"), value: c.assignee }] : []),
        ...(c.priority ? [{ label: t("Priority"), value: c.priority }] : []),
        ...(updated ? [{ label: t("Updated"), value: updated }] : day(c.openedAt) ? [{ label: t("Opened"), value: day(c.openedAt) }] : []),
        ...(day(c.resolvedAt) ? [{ label: t("Resolved"), value: day(c.resolvedAt) }] : []),
        ...(c.jobNumber ? [{ label: t("Zeff job"), value: c.jobNumber }] : []),
        ...ws.facts,
      ],
      ...(last?.body
        ? { excerpt: plain(last.body).slice(0, 320), excerptLabel: [t("Last comment"), last.author, day(last.at)].filter(Boolean).join(" · ") }
        : c.description
          ? { excerpt: plain(c.description).slice(0, 320) }
          : {}),
      links,
      ...ws.more,
    };
  },
};
