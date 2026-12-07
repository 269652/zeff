import { getPref, setPref } from "@/lib/prefs";

/**
 * How a new ticket of a code project is written — a draft the AI makes (an auto-action, a todo from Teams, an agent's follow-up): the
 * project's own way when it has one (its settings, next to its briefing), else a professional user story. Found through the board the
 * ticket goes to: the project (repo) that board is assigned to. Server only.
 */

export const DEFAULT_TICKET_STYLE = `Schreib das Ticket professionell, sachlich und für sich verständlich — für jemanden, der das Gespräch nicht kennt.
- Titel (summary): kurz und konkret, was geliefert bzw. behoben wird (z. B. „Akkordeon: Tastaturbedienung nach WCAG 2.1“) — kein „Ticket zu …“, keine Namen.
- Story/Task — Beschreibung (body, Markdown):
  **User Story:** Als <Rolle, z. B. Redakteur:in, Besucher:in der Website> möchte ich <Ziel>, damit <Nutzen>.
  ## Hintergrund — fachlich: worum es geht, warum es nötig ist, betroffene Seiten/Module/Komponenten, Verweise auf zugehörige Tickets.
  ## Akzeptanzkriterien — eine prüfbare Liste (Gegeben/Wenn/Dann oder klare Sätze), jedes Kriterium einzeln testbar.
  ## Hinweise zur Umsetzung — nur, was feststeht (Vorgaben, Einschränkungen, Designs); sonst weglassen.
  ## Offene Fragen — was noch geklärt werden muss; sonst weglassen.
- Bug — Beschreibung: ## Fehlerbild, ## Schritte zum Reproduzieren (nummeriert, mit URL), ## Erwartet, ## Tatsächlich, ## Umgebung (System, Browser, Gerät), ## Akzeptanzkriterien.
- NIE: wer mit wem gesprochen hat, wer etwas gewünscht hat, Chat-Zitate, „X und Y haben besprochen …“, Namen von Kolleg:innen, Umgangssprache. Die Quelle (Chat, Mail) gehört nicht ins Ticket — nur der fachliche Inhalt.
- Nichts erfinden: was die Quelle nicht hergibt, steht unter „Offene Fragen“.`;

const KEY = "repos.ticketStyles";
const all = () => getPref<Record<string, string>>(KEY, {});

/** The project's way of writing tickets: its own (`own`), else the default. */
export function getTicketStyle(repoId: number): { text: string; own: boolean } {
  const v = all()[String(repoId)]?.trim();
  return v ? { text: v, own: true } : { text: DEFAULT_TICKET_STYLE, own: false };
}

/** Its own way kept — empty: the default again. */
export function setTicketStyle(repoId: number, text: string): { text: string; own: boolean } {
  const v = text.trim().slice(0, 8000);
  const next = { ...all() };
  if (!v || v === DEFAULT_TICKET_STYLE.trim()) delete next[String(repoId)];
  else next[String(repoId)] = v;
  setPref(KEY, next);
  return getTicketStyle(repoId);
}

/**
 * The code project a new ticket goes into: for a ticket key, the one its work goes to (named, its board's …); for a project key, the one
 * the project's board is assigned to — the board your open tickets of it are on (create-target's boardTemplate), else any board of the
 * project. Null: none.
 */
export async function repoOfTicketTarget(target: string): Promise<{ id: number; name: string } | null> {
  const v = target.trim().toUpperCase();
  if (!v) return null;
  const { listRepos, repoForTicket } = await import("@/lib/repos");
  const repos = listRepos();
  if (v.includes("-")) {
    const m = repoForTicket(v, repos);
    if (m) return { id: m.repo.id, name: m.repo.name };
  }
  const project = v.split("-")[0];
  const { boardTemplate } = await import("@/lib/todos/create-target");
  const like = boardTemplate(project);
  if (like) {
    const m = repoForTicket(like, repos);
    if (m) return { id: m.repo.id, name: m.repo.name };
  }
  try {
    const { listJiraBoards } = await import("@/lib/jira/store");
    const boards = listJiraBoards()
      .filter((b) => b.projectKey === project)
      .map((b) => b.id);
    const r = repos.find((x) => x.boards.some((b) => boards.includes(b))) ?? repos.find((x) => x.tickets.some((k) => k.startsWith(`${project}-`)));
    return r ? { id: r.id, name: r.name } : null;
  } catch {
    return null;
  }
}

/**
 * The block a prompt that writes new tickets gets: for each project the tickets may go to (keys or project keys), how its tickets are
 * written — the same way said once. None known: the default.
 */
export async function ticketStyleBlock(targets: string[]): Promise<string> {
  const byText = new Map<string, string[]>();
  for (const target of [...new Set(targets.map((x) => x.trim().toUpperCase().split("-")[0]).filter(Boolean))]) {
    const repo = await repoOfTicketTarget(target);
    const text = repo ? getTicketStyle(repo.id).text : DEFAULT_TICKET_STYLE;
    byText.set(text, [...(byText.get(text) ?? []), repo ? `${target} (${repo.name})` : target]);
  }
  if (!byText.size) byText.set(DEFAULT_TICKET_STYLE, []);
  return [...byText]
    .map(([text, who]) => `## So schreibst du ein neues Jira-Ticket${who.length ? ` — ${who.join(", ")}` : ""}\n${text}`)
    .join("\n\n");
}
