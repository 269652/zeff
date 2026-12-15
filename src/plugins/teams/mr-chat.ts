/**
 * A project's Teams chat for its merge requests (Code settings → a repo): where the message for an assigned merge request goes — into
 * that group chat, still greeting the assignee — instead of to the assignee alone. Kept per repo (pref teams.mrChat:<repo id>): the
 * chat's id and its name. And where a Teams message can go besides its own recipient: the group chats and the people Zeff has read.
 * Server only.
 */
import { getPref, setPref } from "@/lib/prefs";
import { t } from "@/lib/i18n/server";
import { TEAMS_CHAT_ID } from "./actions";

export type MrChat = { chat: string; name: string };

const key = (repo: number) => `teams.mrChat:${repo}`;

/** The repo's Teams chat for its merge requests — null: none (the assignee gets the message). */
export function repoMrChat(repo: number): MrChat | null {
  const v = getPref<Partial<MrChat> | null>(key(repo), null);
  return v && typeof v.chat === "string" && TEAMS_CHAT_ID.test(v.chat) && typeof v.name === "string" && v.name.trim() ? { chat: v.chat, name: v.name.trim() } : null;
}

/** Set (a group chat Zeff has read, or the one set already) — or, chat "", none again. */
export async function setRepoMrChat(repo: number, chat: string): Promise<MrChat | null> {
  if (!chat) {
    setPref(key(repo), null);
    return null;
  }
  const now = repoMrChat(repo);
  const known = now?.chat === chat ? now : (await import("@/lib/teams/store")).teamsGroupChats(500).find((c) => c.id === chat);
  if (!known) throw new Error(t("Zeff doesn't know that Teams chat — only group chats it has read messages from can be picked."));
  const set = { chat, name: known.name };
  setPref(key(repo), set);
  return set;
}

/** One place a Teams message can go: its label, the group of the list it is in, and what it sets on the message. */
export type TeamsRecipient = { label: string; group: string; set: { to: string; chat: string | null } };

/** Where a Teams message can go: the named group chats, then the people who wrote you — the latest first. */
export async function teamsRecipients(): Promise<TeamsRecipient[]> {
  const { teamsGroupChats, teamsPeople } = await import("@/lib/teams/store");
  const chats = t("Group chats");
  const people = t("People");
  return [
    ...teamsGroupChats().map((c) => ({ label: c.name, group: chats, set: { to: c.name, chat: c.id } })),
    ...teamsPeople().map((p) => ({ label: p.name, group: people, set: { to: p.name, chat: null } })),
  ];
}
