import { enabledPlugins } from "@/lib/ext/registry";

/**
 * Buttons in the bar over a database's ticked rows that plugins bring (manifest contributes.rowActions): each opens a block of its
 * package in a dialog, given the rows ticked (`rows`: "12,13") and the database (`db`) — what is done with them is the block's (its
 * buttons, its flows). One may stand only on the databases a source keeps (`source`: jira — Jira's boards). The kernel knows none of
 * them. Server only.
 */

export type RowAction = { plugin: string; id: string; icon: string; label: string; tip: string; block: string; min: number; max: number | null };

/** The row actions on this database, in the plugins' order — none when it can't be told (the bar is never broken by one). */
export async function rowActionsOf(dbId: number): Promise<RowAction[]> {
  let all;
  try {
    all = enabledPlugins().flatMap((p) => (p.manifest.contributes.rowActions ?? []).map((c) => ({ plugin: p.id, ...c })));
  } catch {
    return [];
  }
  if (!all.length) return [];
  const { databaseSource } = await import("@/plugins/workspace/collections");
  const source = databaseSource(dbId);
  return all
    .filter((c) => !c.source || c.source === source)
    .map((c) => ({ plugin: c.plugin, id: c.id, icon: c.icon ?? "", label: c.label, tip: c.tip ?? "", block: c.block, min: c.min ?? 1, max: c.max ?? null }));
}
