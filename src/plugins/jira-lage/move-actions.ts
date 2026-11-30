"use server";

import { errorMessage } from "@/lib/errors";

/** A Jira board's card dropped into another column: moved in Jira (moveJiraCard). Its answer: what Jira did, or why it didn't. */
export async function moveJiraCardAction(rowId: number, toOptionId: string): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  try {
    await import("@/plugins/contributions");
    const message = await (await import("./move")).moveJiraCard(Number(rowId), String(toOptionId));
    return { ok: true, message };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}
