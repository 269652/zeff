/** The Teams plugin's action: a message to a person (1:1) or into a group chat, sent through Teams Web in the automation Chrome. Client-safe. */
import { action, EN, str } from "../actions/types";

/** The operation types this plugin brings (an entry per `type`); the core's TodoOp is the union of all plugins'. */
declare module "@/lib/todos/shared" {
  interface TodoOpMap {
  /**
   * A Teams message to a colleague (by display name, 1:1) — or, with `chat`, into that group chat (its id, 19:…@thread.v2; `to` its name) —
   * sent through the Teams tab of the automation Chrome.
   */
  "teams-message": { to: string; body: string; chat?: string };
  }
}

/** A Teams group chat's id (19:…@thread.v2) — a chat a message can go into besides a person. */
export const TEAMS_CHAT_ID = /^19:[^\s/]+@thread\.v2$/;

export const TEAMS_ACTIONS = [
  action({
    type: "teams-message",
    plugin: "teams",
    label: "Send Teams message",
    verb: "Send",
    comms: true,
    offer: {
      when: "Eine kurze Frage, Bitte, Absprache oder ein Nachhaken bei einer Person per Teams-Chat (z. B. eine Rückfrage, die seit über einem Arbeitstag offen ist, „wann hast du Zeit für …“, eine Info an den Tester) — mit Bezug aufs Ticket und dem, was du brauchst. Nicht, wenn die Person laut Daten abwesend ist oder schon geantwortet hat.",
      fields: {
        to: "der volle Anzeigename der Person, wie bei den Beteiligten (ohne Benutzernamen), z. B. Thomas Becker",
        body: "die fertige Nachricht (Klartext, Du-Form, 1–3 Sätze, mit Ticket-Key)",
      },
      example: {
        type: "teams-message",
        to: "Thomas Becker",
        body: "Hi Thomas, kurze Nachfrage zu PROJ-321: soll die Navigation-Story ohne das Refinement gebaut werden oder in ein eigenes Ticket? Dann kann ich weitermachen.",
      },
    },
    clean: (o) => (str(o.to) && str(o.body) ? { type: "teams-message", to: str(o.to).slice(0, 120), body: str(o.body).slice(0, 4000), ...(TEAMS_CHAT_ID.test(str(o.chat)) ? { chat: str(o.chat) } : {}) } : null),
    title: (op, t = EN) => t("Teams message to {to}", { to: op.to }),
    note: (op, t = EN) => ({ heading: t("Teams message to {to}", { to: op.to }), detail: null, body: op.body }),
  }),
];
