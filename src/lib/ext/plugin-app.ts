import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { getPlugin, isEnabled } from "./registry";

/**
 * A plugin's app — the Workspace pages its package makes (contributes.workspacePackages) — set up in this account when it isn't there:
 * when the plugin is switched on (Browse, or the switch under Plugins → Installed), and when an update finds the plugin on without it (it was
 * switched on before its app was set up here — its menu entry, an app's `page`, has nothing to open then). An update makes it only when this
 * account never had it: an app removed here stays removed until the plugin is switched on again (`again`). Its flows get what they ask for:
 * the person switched the plugin on. Null: nothing to set up. Server only.
 */
export async function setUpPluginApp(pluginId: string, opts: { again?: boolean } = {}): Promise<{ name: string; version: string } | null> {
  const plugin = getPlugin(pluginId);
  if (!plugin?.manifest.contributes.workspacePackages.length || !isEnabled(pluginId)) return null;
  const life = await import("@/plugins/workspace/package-life");
  if (life.getInstalled(pluginId)) return null;
  if (!opts.again && (await import("@/plugins/workspace/package-registry")).read()[pluginId]) return null;
  // (offered only while the plugin is on here: plugins/workspace/server.ts)
  const pkg = await life.offeredPackage(pluginId);
  if (!pkg?.version) return null;
  await life.installTracked(pkg, null, { allow: true });
  return { name: pkg.name ?? plugin.manifest.name, version: pkg.version };
}

/** Switched on (Browse, Plugins → Installed): its app set up when it isn't there — what to add to the message (" · its app … "), or "". */
export async function setUpOnSwitch(pluginId: string): Promise<string> {
  try {
    const made = await setUpPluginApp(pluginId, { again: true });
    return made ? ` · ${t("its app “{name}” is in the Workspace", { name: made.name })}` : "";
  } catch (e) {
    return ` · ${t("its app wasn't installed: {error}", { error: errorMessage(e) })}`;
  }
}
