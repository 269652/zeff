import { enabledPlugins } from "@/lib/ext/registry";

/**
 * Buttons at the header's right end (before the communications circle): what a plugin keeps within one click on every page (the Compliance plugin's shield and its
 * rules). Each is an emoji declared in the plugin's manifest (contributes.headerItems) that opens a block of its package under it, shown
 * while its check holds, with a red dot while its alert holds. The kernel knows none of them. Server only.
 */

export type HeaderItem = { plugin: string; id: string; icon: string; label: string; block: string; alert: boolean; /** Asked in the browser with the page you are at (header-status.ts). */ status: { flow?: string; do?: string } | null };

/** The buttons to show now — one whose check fails is left out, an alert that fails shows no dot (the header is never broken by one). */
export async function shownHeaderItems(): Promise<HeaderItem[]> {
  let all;
  try {
    all = enabledPlugins().flatMap((p) => (p.manifest.contributes.headerItems ?? []).map((c) => ({ plugin: p.id, ...c })));
  } catch {
    return [];
  }
  if (!all.length) return [];
  const { checkHolds } = await import("./apps");
  const shown = await Promise.all(
    all.map(async (c) => {
      if (c.show && !(await checkHolds(c.show, `header item ${c.id}`, c.plugin))) return null;
      const alert = !!c.alert && (await checkHolds(c.alert, `header item ${c.id} alert`, c.plugin));
      return { plugin: c.plugin, id: c.id, icon: c.icon, label: c.label, block: c.block, alert, status: c.status ?? null };
    }),
  );
  return shown.filter((c): c is HeaderItem => !!c);
}
