import { getPref, setPref } from "@/lib/prefs";

/**
 * Tools the agents wrote for themselves (a plugin with an MCP server, workspace_save_plugin) wait for the person's click: they run
 * programs, so nothing the AI wrote runs before someone switched it on (Menu → Plugins, where its permissions are shown). The 🔔 asks
 * for each until it is on — or gone. Server only.
 */

const PREF = "plugins.toolsToSwitchOn";

type Waiting = { id: string; at: string };

const waiting = (): Waiting[] => {
  const v = getPref<Waiting[]>(PREF, []);
  return Array.isArray(v) ? v.filter((w) => w && typeof w.id === "string") : [];
};

/** The plugin the AI just wrote (or changed) is a tool for the agents: ask the person to switch it on. */
export function askToSwitchOn(id: string): void {
  setPref(PREF, [...waiting().filter((w) => w.id !== id), { id, at: new Date().toISOString() }]);
}

/** The tools that still wait for the click — those switched on or taken away meanwhile are forgotten. */
export async function toolsToSwitchOn(): Promise<{ id: string; name: string; description: string; at: string }[]> {
  const { getPlugin } = await import("@/lib/ext/registry");
  const out: { id: string; name: string; description: string; at: string }[] = [];
  const keep: Waiting[] = [];
  for (const w of waiting()) {
    const p = getPlugin(w.id);
    if (!p || p.enabled) continue;
    keep.push(w);
    out.push({ id: w.id, name: p.manifest.name, description: p.manifest.description ?? "", at: w.at });
  }
  if (keep.length !== waiting().length) setPref(PREF, keep);
  return out;
}
