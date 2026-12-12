import { drawTodayCards, type TodayCard } from "@/lib/today/cards";
import type { PluginId } from "./catalog";
import { isInstalled } from "./state";
import { AGENTS_BOARD_CARD } from "./workspace/agents-board-setup";

/** Each plugin's cards in Today's side column (lib/today/cards.ts) — add a plugin's here (one line). Imported by Today only. */
const modules = (): Partial<Record<PluginId, TodayCard[]>> => ({
  workspace: [AGENTS_BOARD_CARD],
});

/** The installed plugins' cards to show now, drawn. */
export function shownTodayCards() {
  return drawTodayCards(Object.entries(modules()).flatMap(([plugin, cards]) => (isInstalled(plugin as PluginId) ? (cards ?? []) : [])));
}
