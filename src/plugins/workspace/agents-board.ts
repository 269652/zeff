import { getSqlite } from "@/db";
import { t } from "@/lib/i18n/server";
import { getPref, setPref } from "@/lib/prefs";
import { createJobsDatabase } from "./jobs";
import { claimSlug, pageHref } from "./slugs";
import { getDatabase, updatePage } from "./store";

/**
 * The agents board: the jobs database a team's daily work with the agents happens on — a ticket sent from its Jira board lands in
 * "Eingang", "▶ Hand it to the agents" moves it to "Ready", an agent takes it, and it comes back "Zur Prüfung" for you. Made once
 * for a new team (the setup's "agents-board" step); one there already is the one. Server only.
 */

const PREF = "workspace.agentsBoard";
/** When the person said they've got how it works (Today's card goes then). */
export const INTRO_SEEN = "agentsBoard.introSeenAt";

const isBoard = (id: number | null | undefined): id is number => {
  if (!id) return false;
  const d = getDatabase(id);
  return !!d?.schema.jobs && !d.page.archivedAt;
};

/** The agents board: the one made for the team, else the first jobs database there is; none: null. */
export function agentsBoard(): { id: number; title: string; href: string } | null {
  let id = getPref<number | null>(PREF, null);
  if (!isBoard(id)) {
    let ids: number[] = [];
    try {
      ids = (getSqlite().prepare("select id from ws_pages where kind = 'database' and archived_at is null order by id").all() as { id: number }[]).map((r) => r.id);
    } catch {
      return null; // (no Workspace tables yet)
    }
    id = ids.find(isBoard) ?? null;
  }
  if (!id) return null;
  const d = getDatabase(id)!;
  return { id, title: d.page.title || t("Agents board"), href: pageHref(id) };
}

const QUICK = "workspace.sendToAgent";
/**
 * Whether tickets offer "🤖 Send to agent" — one click puts a ticket on the agents board and its agent starts (on the cards of the Jira
 * boards, on a ticket's card). On unless switched off (the switch on the agents board's and the Jira boards' bar: jobs-toggles.ts).
 */
export const quickSendOn = (): boolean => getPref<boolean>(QUICK, true) !== false;
export const setQuickSend = (on: boolean): void => setPref(QUICK, on);

/** The board the setup made or took for the team (one lookup — Today asks on every visit); none: null. */
export function teamAgentsBoard(): { id: number; title: string; href: string } | null {
  const id = getPref<number | null>(PREF, null);
  return isBoard(id) ? { id, title: getDatabase(id)!.page.title || t("Agents board"), href: pageHref(id) } : null;
}

/** The agents board there — made (at the top of the Workspace, a favorite, at /workspace/agents-board) when there is none. */
export function ensureAgentsBoard(): { id: number; title: string; href: string; made: boolean } {
  const had = agentsBoard();
  if (had) {
    if (getPref<number | null>(PREF, null) !== had.id) setPref(PREF, had.id);
    return { ...had, made: false };
  }
  const id = createJobsDatabase(null, t("Agents board"));
  updatePage(id, { favorite: true });
  claimSlug(id, "agents board");
  setPref(PREF, id);
  const d = getDatabase(id)!;
  return { id, title: d.page.title, href: pageHref(id), made: true };
}
