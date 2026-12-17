import { enabledPlugins } from "@/lib/ext/registry";

/**
 * Cards in Today's side column: what a plugin wants a person to see when they start their day — a way in for someone new (the agents
 * board and how a ticket gets there), until they say they've got it. Each card is a block of the plugin's package, declared in its
 * manifest (contributes.todayCards) with the kernel action whose answer says whether it shows; the block itself does what its buttons
 * say (dismissing it is one of them). The kernel knows none of them. Server only.
 */

export type TodayCard = { plugin: string; id: string; block: string };

/** The cards to show now — one whose check fails is left out (Today is never broken by a card). */
export async function shownTodayCards(): Promise<TodayCard[]> {
  // Today draws them through its adaptive slot today.cards (src/rsi/slots.ts hostCandidates); a plugin's slotItems for it count the same.
  const all = enabledPlugins().flatMap((p) => [
    ...p.manifest.contributes.todayCards.map((c) => ({ plugin: p.id, ...c })),
    ...(p.manifest.contributes.slotItems ?? []).filter((c) => c.slot === "today.cards").map((c) => ({ plugin: p.id, id: c.id, block: c.block, show: c.show })),
  ]);
  if (!all.length) return [];
  const { checkHolds } = await import("@/plugins/workspace/flows/view-actions");
  const shown = await Promise.all(all.map(async (c) => (!c.show || (await checkHolds(c.show, `today card ${c.id}`, c.plugin)) ? { plugin: c.plugin, id: c.id, block: c.block } : null)));
  return shown.filter((c): c is TodayCard => !!c);
}
