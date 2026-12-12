"use server";

import { revalidatePath } from "next/cache";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import type { ActionState } from "@/app/action-helpers";

/** The agents board's actions (agents-board.ts): made when there is none, and Today's card about it put away. */

export async function makeAgentsBoardAction(): Promise<ActionState & { href?: string }> {
  try {
    const b = (await import("./agents-board")).ensureAgentsBoard();
    revalidatePath("/setup");
    revalidatePath("/heute");
    return { ok: true, href: b.href, message: b.made ? t("“{title}” is in the Workspace.", { title: b.title }) : t("“{title}” is there already.", { title: b.title }) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** "Got it": Today's card about the agents board goes. */
export async function agentsBoardIntroSeenAction(): Promise<ActionState> {
  const { setPref } = await import("@/lib/prefs");
  const { INTRO_SEEN } = await import("./agents-board");
  setPref(INTRO_SEEN, new Date().toISOString());
  revalidatePath("/heute");
  return { ok: true };
}
