import { getPref } from "@/lib/prefs";

/** Settings → Jira: what Zeff does with a ticket it creates — put it into the running sprint, assign it to you. Into the sprint: off unless turned on; assigned to you: on unless turned off. */
export const NEW_TICKET_SPRINT = "jira.newTicketSprint";
export const NEW_TICKET_ASSIGN_ME = "jira.newTicketAssignMe";

export function newTicketPrefs(): { sprint: boolean; assignMe: boolean } {
  return { sprint: getPref<boolean>(NEW_TICKET_SPRINT, false) === true, assignMe: getPref<boolean>(NEW_TICKET_ASSIGN_ME, true) !== false };
}
