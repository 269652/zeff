import { enabledPlugins } from "@/lib/ext/registry";

/**
 * Strips under the header on every page (manifest contributes.bars): a block of a plugin's package each, drawn with the address you are
 * at — what you are likely to do next, say. Shown while its check holds; one whose check fails is left out (the page is never broken by
 * one). The kernel knows none of them. Server only.
 */

export type Bar = { plugin: string; id: string; block: string };

export async function shownBars(): Promise<Bar[]> {
  let all;
  try {
    all = enabledPlugins().flatMap((p) => (p.manifest.contributes.bars ?? []).map((c) => ({ plugin: p.id, ...c })));
  } catch {
    return [];
  }
  if (!all.length) return [];
  const { checkHolds } = await import("./apps");
  const shown = await Promise.all(all.map(async (c) => (c.show && !(await checkHolds(c.show, `bar ${c.id}`, c.plugin)) ? null : { plugin: c.plugin, id: c.id, block: c.block })));
  return shown.filter((c): c is Bar => !!c);
}
