/**
 * The Todos plugin's actions: a session's placeholder todo (Worker tab) made a real todo of yours — one click; and a page opened in your
 * browser that the todo's sources link to (a course, a form, a booking). Client-safe.
 */
import { shownLink } from "@/lib/mail/links";
import { action, EN, str } from "../actions/types";

/** The operation types this plugin brings (an entry per `type`); the core's TodoOp is the union of all plugins'. */
declare module "@/lib/todos/shared" {
  interface TodoOpMap {
    /** A work session that belongs to no todo yet: its placeholder (Worker tab) becomes a todo of yours with this title. */
    "todo-promote": { text: string };
    /** A page the todo's sources link to, opened in your browser: `url` is one of the links they hold (never one an AI wrote), `label` the button's words. */
    "link-open": { url: string; label: string };
  }
}

export const TODOS_ACTIONS = [
  action({
    type: "todo-promote",
    plugin: "todos",
    label: "Create todo",
    verb: "Create",
    // (No offer: Zeff puts it on a session's placeholder itself — an AI never proposes it, and a worker makes no todos of yours.)
    clean: (o) => (str(o.text) ? { type: "todo-promote", text: str(o.text).slice(0, 500) } : null),
    title: (op, t = EN) => t("Create todo: {text}", { text: op.text }),
    note: (op, t = EN) => ({ heading: t("Create todo"), detail: op.text, body: null }),
  }),
  action({
    type: "link-open",
    // (Zeff's own: opening a link needs no plugin)
    plugin: null,
    label: "Open link",
    verb: "Open in browser",
    offer: {
      when: "Etwas, das ich selbst im Browser erledige — ein Kurs, eine Schulung, ein Formular, eine Anmeldung, eine Buchung, eine Freigabe — und das Todo hat unter „Links“ den Link dorthin: link-open mit der Nummer genau dieses Links (L1, L2 …), nie eine Adresse selbst geschrieben. Den Link, der zur Sache selbst führt (der Kurs, das Formular), nicht eine Übersicht, Hilfe oder Abmeldung.",
      fields: {
        link: "die Nummer des Links aus „Links“ beim Todo (L1, L2 …)",
        label: "die Worte des Knopfs, kurz (z. B. „Kurs öffnen“, „Formular öffnen“)",
      },
      example: { type: "link-open", link: "L1", label: "Kurs öffnen" },
    },
    clean: (o, ctx) => {
      const links = ctx.links ?? {};
      const n = str(o.link).toUpperCase();
      // (by its number; an address only when it is one of the todo's links, as they are)
      const url = links[n] ?? Object.values(links).find((u) => u === str(o.url) || u === str(o.link)) ?? "";
      return /^https?:\/\//i.test(url) ? { type: "link-open", url, label: str(o.label).slice(0, 60) } : null;
    },
    title: (op, t = EN) => op.label || t("Open {link}", { link: shownLink(op.url).split("/")[0] }),
    note: (op, t = EN) => ({ heading: op.label || t("Open link"), detail: shownLink(op.url), body: null }),
    // Opened in your browser, as it is.
    href: (op) => op.url,
  }),
];
