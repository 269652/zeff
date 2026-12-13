import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getPref, setPref } from "@/lib/prefs";

/**
 * Built-ins that left Zeff's code for their port (plugins/ports.ts had them; docs/plugins/runtime-conversion.md): an account that had
 * one on gets its port — switched on, with what the built-in kept carried over into the port's settings (a secret encrypted there), the
 * built-in's preference gone — and the built-in's row goes. Once for each built-in and account (its key in lib/once-done); without the
 * port in the plugins folder the account waits: asked again at the next start (instrumentation-node). Server only.
 */
type Retired = {
  builtin: string;
  plugin: string;
  /** On where you never set it (its defaultInstalled). */
  defaultOn: boolean;
  /** What the built-in kept, as the port's settings, and the preferences it kept them in. */
  carry: () => { values: Record<string, string>; prefs: string[] };
  /** Its key in lib/once-done: done in this account — never again (a port you switched off later stays off). */
  once: string;
};

const RETIRED: Retired[] = [
  {
    builtin: "lookups",
    plugin: "lookups-ext",
    defaultOn: true,
    once: "plugins.retiredToPorts@1",
    carry: () => {
      const c = getPref<{ tmdbKey?: unknown; googleKey?: unknown } | null>("lookups.config", null) ?? {};
      const key = (v: unknown) => (typeof v === "string" ? v.trim() : "");
      return { values: { ...(key(c.tmdbKey) ? { TMDB_KEY: key(c.tmdbKey) } : {}), ...(key(c.googleKey) ? { GOOGLE_KEY: key(c.googleKey) } : {}) }, prefs: ["lookups.config"] };
    },
  },
  // (a feature of Knowledge: its query layer is the Workspace's data views, its planning and phrasing the plugin's lambda, its prompts the plugin's pages)
  { builtin: "questions", plugin: "questions-ext", defaultOn: true, once: "plugins.retired.questions@1", carry: () => ({ values: {}, prefs: [] }) },
];

/** Each retired built-in of this account moved to its port. Whether all are through (false: a port wasn't in the plugins folder yet). */
export async function moveRetiredToPorts(): Promise<boolean> {
  const { isDone, markDone } = await import("@/lib/once-done");
  let through = true;
  for (const r of RETIRED) {
    if (isDone(r.once)) continue;
    const row = getDb().select().from(schema.plugins).where(eq(schema.plugins.id, r.builtin)).get();
    const had = row ? row.installed : r.defaultOn;
    const { values, prefs } = r.carry();
    if (had || Object.keys(values).length) {
      const reg = await import("@/lib/ext/registry");
      const found = reg.scanPlugins(true).plugins.find((p) => p.id === r.plugin);
      if (!found) {
        through = false;
        continue;
      }
      const { saveSettings, settingsView } = await import("@/lib/ext/plugin-settings");
      // (a setting the port has already stays as it is)
      const set = new Set(settingsView(r.plugin, found.manifest).filter((s) => s.isSet).map((s) => s.key));
      const carried = Object.fromEntries(Object.entries(values).filter(([k]) => !set.has(k)));
      if (Object.keys(carried).length) saveSettings(r.plugin, found.manifest, carried);
      if (had && !reg.getPlugin(r.plugin)?.enabled) reg.setEnabled(r.plugin, true);
    }
    for (const k of prefs) if (getPref<unknown>(k, null) !== null) setPref(k, null);
    if (row) getDb().delete(schema.plugins).where(eq(schema.plugins.id, r.builtin)).run();
    markDone(r.once);
  }
  return through;
}
