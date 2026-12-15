/**
 * Where a plugin's message can go besides the one it was drafted for — the list a suggested message's recipient is picked from (a Teams
 * group chat, a colleague), by type; each entry sets fields of the message. A type without one keeps its recipient. Server only.
 */
import type { TodoOp } from "@/lib/todos/shared";
import { teamsRecipients } from "../teams/mr-chat";

/** One place a message can go: its label, the group of the list it is in, and the fields it sets on the message (null: taken off). */
export type Recipient = { label: string; group: string; set: Record<string, string | null> };

export const RECIPIENTS: Partial<Record<TodoOp["type"], () => Promise<Recipient[]>>> = {
  "teams-message": teamsRecipients,
};
