/** The Jira plugin's actions: a status, an assignee, a comment, a new ticket — through Zeff's Jira connection. Client-safe. */
import { action, EN, str, ticketKey } from "../actions/types";

/** The operation types this plugin brings (an entry per `type`); the core's TodoOp is the union of all plugins'. */
declare module "@/lib/todos/shared" {
  interface TodoOpMap {
  "jira-transition": { ticket: string; to: string };
  "jira-assign": { ticket: string; assignee: string };
  "jira-comment": { ticket: string; body: string };
  /** A report on the ticket: files attached (screenshots of a test run — their full paths), the comment that shows them, the ticket moved on (`to`). */
  "jira-report": { ticket: string; body: string; files: string[]; to?: string; /** You wrote the comment (edited the draft): posted as it is, not written anew when it runs. */ edited?: boolean; /** Screenshots you took out (their file names): not attached, not in the comment. */ removed?: string[] };
  /** A new ticket (in the project of `ticket`, linked to it): its title, type and description (Markdown — Jira's markup when it's created). */
  "jira-create": {
      ticket: string;
      summary: string;
      issueType: string;
      body: string;
      /** Who works on it (Jira user name), set when it is created. */ assignee?: string;
      /** A sub-task of this ticket (in its project, as a sub-task type) — `ticket` is still the one it comes from (linked, its labels). */ parent?: string;
      /** From a project only: the ticket whose labels and components it takes (they put it on that ticket's board). */ like?: string;
    };
  }
}

export const JIRA_ACTIONS = [
  action({
    type: "jira-report",
    plugin: "jira",
    label: "Report on the Jira ticket",
    verb: "Report",
    comms: true,
    // (not offered to an AI: Zeff puts it on a job's delivery after its QA, with that run's screenshots)
    clean: (o, c) =>
      str(o.body) ? { type: "jira-report", ticket: ticketKey(o.ticket, c.ticket), body: str(o.body).slice(0, 12000), files: Array.isArray(o.files) ? (o.files as unknown[]).map(String).filter(Boolean).slice(0, 12) : [], to: str(o.to) || undefined, ...(o.edited === true ? { edited: true } : {}), ...(Array.isArray(o.removed) && o.removed.length ? { removed: (o.removed as unknown[]).map(String).filter(Boolean).slice(0, 50) } : {}) } : null,
    title: (op, t = EN) => (op.to ? t("Jira: comment + {n} screenshot(s) → {to}", { n: op.files.length, to: op.to }) : t("Jira: comment + {n} screenshot(s)", { n: op.files.length })),
    note: (op, t = EN) => ({ heading: t("Report on {ticket}", { ticket: op.ticket }), detail: op.to ? `→ ${op.to}` : null, body: op.body }),
  }),
  action({
    type: "jira-transition",
    plugin: "jira",
    label: "Change Jira status",
    verb: "Move",
    offer: {
      when: "Das Ticket soll in einen anderen Status (z. B. nach der Umsetzung auf Testing).",
      fields: { ticket: "der Ticket-Key", to: "der Name eines der möglichen Übergänge des Tickets, genau so geschrieben" },
      example: { type: "jira-transition", ticket: "PROJ-415", to: "Testing" },
    },
    clean: (o, c) => (str(o.to) ? { type: "jira-transition", ticket: ticketKey(o.ticket, c.ticket), to: str(o.to) } : null),
    title: (op) => `${op.ticket} → ${op.to}`,
    note: (op, t = EN) => ({ heading: t("Change Jira status"), detail: `${op.ticket} → ${op.to}`, body: null }),
  }),
  action({
    type: "jira-assign",
    plugin: "jira",
    label: "Assign Jira ticket",
    verb: "Assign",
    offer: {
      when: "Das Ticket soll jemand anderem gehören (z. B. dem Tester).",
      fields: { ticket: "der Ticket-Key", assignee: "der Jira-Benutzername (bei den Beteiligten in Klammern hinter dem Namen)" },
      example: { type: "jira-assign", ticket: "PROJ-415", assignee: "tbecker" },
    },
    clean: (o, c) => (str(o.assignee) ? { type: "jira-assign", ticket: ticketKey(o.ticket, c.ticket), assignee: str(o.assignee) } : null),
    title: (op, t = EN) => t("Assign {ticket}: {assignee}", { ticket: op.ticket, assignee: op.assignee }),
    note: (op, t = EN) => ({ heading: t("Assign Jira ticket"), detail: `${op.ticket} → ${op.assignee}`, body: null }),
  }),
  action({
    type: "jira-comment",
    plugin: "jira",
    label: "Post Jira comment",
    verb: "Comment",
    comms: true,
    offer: {
      when: "Ein Kommentar im Ticket — Stand, Antwort auf eine Rückfrage, Bitte um Test.",
      fields: { ticket: "der Ticket-Key", body: "der fertige Kommentar (Jira-Wiki-Markup)" },
      example: { type: "jira-comment", ticket: "PROJ-415", body: "Der Fix ist auf feature/PROJ-415-… — bitte erneut testen." },
    },
    clean: (o, c) => (str(o.body) ? { type: "jira-comment", ticket: ticketKey(o.ticket, c.ticket), body: str(o.body).slice(0, 8000) } : null),
    title: (op, t = EN) => t("Comment on {ticket}", { ticket: op.ticket }),
    note: (op, t = EN) => ({ heading: t("Comment on {ticket}", { ticket: op.ticket }), detail: null, body: op.body }),
  }),
  action({
    type: "jira-create",
    plugin: "jira",
    label: "Create Jira ticket",
    verb: "Create",
    offer: {
      when: "Ein neues Ticket ist nötig (ein Thema wird ausgelagert, eine Folgearbeit, ein gefundenes Problem) — mit fertigem Titel und vollständiger Beschreibung, im Projekt des Tickets und mit ihm verknüpft.",
      fields: {
        ticket: "das Ticket, aus dem es kommt (damit wird es verknüpft; sein Projekt ist das des neuen)",
        summary: "der Titel des neuen Tickets: kurz, konkret, was geliefert wird — keine Namen",
        issueType: "Story (eine Anforderung), Bug (etwas läuft falsch) oder Task (reine technische Arbeit)",
        body: "die Beschreibung in Markdown, professionell und für sich verständlich: bei einer Story die User Story (Als … möchte ich …, damit …), ## Hintergrund (fachlich, mit Verweis aufs Ticket), ## Akzeptanzkriterien (prüfbare Liste); bei einem Bug Schritte, Erwartet, Tatsächlich. Nie wer mit wem gesprochen hat, keine Namen, keine Chat-Zitate",
        assignee: "Benutzername, wer es bearbeiten soll (bei der Anlage gesetzt) - leer, wenn offen",
      },
      needs: { match: "ticket|story|aufgabe|task|epic|anleg|erstell|auslager|create", context: ["ticket.description"] },
      example: {
        type: "jira-create",
        ticket: "PROJ-415",
        summary: "Videos mit nicht unterstützten URLs nach der VideoHub-Migration weiter anzeigen",
        issueType: "Story",
        assignee: "",
        body: "**User Story:** Als Besucher:in der Website möchte ich auch Videos sehen, deren URL VideoHub nicht importieren kann, damit nach der Migration keine Inhalte fehlen.\n\n## Hintergrund\nDie VideoHub-Migration (PROJ-415) überspringt Video-URLs, die VideoHub nicht importieren kann; die betroffenen Seiten zeigen dann kein Video.\n\n## Akzeptanzkriterien\n- Alle übersprungenen URLs sind mit Seite und Status erfasst\n- Für jede noch aktive Seite wird das Video wieder angezeigt\n\n## Offene Fragen\n- Welche der betroffenen Seiten sind noch aktiv?",
      },
    },
    clean: (o, c) =>
      str(o.summary) && str(o.body)
        ? {
            type: "jira-create",
            // (a ticket asked for in a chat may have no source ticket: its project alone)
            ticket: /^[A-Z][A-Z0-9]+$/i.test(str(o.ticket)) && !/^[A-Z][A-Z0-9]+-\d+$/i.test(c.ticket) ? str(o.ticket).toUpperCase() : ticketKey(o.ticket, c.ticket),
            summary: str(o.summary).slice(0, 250), issueType: str(o.issueType) || str(o.issue_type) || "Task", body: str(o.body).slice(0, 20000), ...(str(o.assignee) ? { assignee: str(o.assignee) } : {}) }
        : null,
    title: (op, t = EN) => t("Create ticket: {summary}", { summary: op.summary }),
    note: (op, t = EN) => ({
      heading: t("Create Jira ticket ({project}, {type})", { project: op.ticket.split("-")[0], type: op.issueType }),
      detail: op.ticket.includes("-") ? t("“{summary}” — linked to {ticket}", { summary: op.summary, ticket: op.ticket }) : `“${op.summary}”`,
      body: op.body,
    }),
  }),
];
