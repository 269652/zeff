import type { ReactNode } from "react";

/**
 * Cards in Today's side column: what a plugin wants a person to see when they start their day — a way in for someone new (the agents
 * board and how a ticket gets there), until they say they've got it. The kernel knows none of them: each plugin's are listed in
 * plugins/today-cards-modules.ts, which Today imports. Server only.
 */
export type TodayCard = {
  id: string;
  /** Shown now (a card someone dismissed answers false). */
  show: () => boolean | Promise<boolean>;
  /** The card (a server component). */
  render: () => ReactNode | Promise<ReactNode>;
};

/** The cards to show now, drawn — one that fails is left out (Today is never broken by a card). */
export async function drawTodayCards(cards: TodayCard[]): Promise<{ id: string; node: ReactNode }[]> {
  const out = await Promise.all(
    cards.map(async (c) => {
      try {
        return (await c.show()) ? { id: c.id, node: await c.render() } : null;
      } catch (e) {
        console.error(`[today cards] ${c.id}:`, e instanceof Error ? e.message : e);
        return null;
      }
    }),
  );
  return out.filter((x): x is { id: string; node: ReactNode } => !!x);
}
