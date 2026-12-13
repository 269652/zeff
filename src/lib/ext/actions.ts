"use server";

import { revalidatePath } from "next/cache";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { getPlugin, setEnabled } from "@/lib/ext/registry";
import { extWorkCommands, type WorkCommand } from "@/lib/ext/work";

/** Server Actions of the external plugin system (src/lib/ext). */

/** Turn an external plugin on — granting the permissions its manifest asks for — or off (Plugins page). */
export async function setExtPluginEnabledAction(id: string, on: boolean): Promise<{ ok: boolean; error?: string; message?: string }> {
  try {
    const plugin = getPlugin(String(id));
    if (!plugin) return { ok: false, error: t("This plugin isn't in the plugins folder any more.") };
    setEnabled(plugin.id, !!on);
    // The programs it needs and lacks, installed along with it (Poppler with documents-ext).
    if (on) await (await import("@/lib/programs-with-plugin")).installProgramsFor([plugin.id]);
    // Its app, as when it is switched on from Browse (without it, the menu entry it brings has nothing to open).
    const app = on ? await (await import("@/lib/ext/plugin-app")).setUpOnSwitch(plugin.id) : "";
    // Work's sidebar, the message box's commands, the panels: the whole app may change.
    revalidatePath("/", "layout");
    return { ok: true, message: on ? t("{name} on.", { name: plugin.manifest.name }) + app : t("{name} off.", { name: plugin.manifest.name }) };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** An external plugin's settings saved (Plugins page; lib/ext/plugin-settings.ts): a secret left empty keeps the one set. */
export async function saveExtPluginSettingsAction(id: string, values: Record<string, unknown>, clear: string[] = []): Promise<{ ok: boolean; error?: string; message?: string }> {
  try {
    const plugin = getPlugin(String(id));
    if (!plugin) return { ok: false, error: t("This plugin isn't in the plugins folder any more.") };
    const { saveSettings } = await import("@/lib/ext/plugin-settings");
    saveSettings(plugin.id, plugin.manifest, values && typeof values === "object" ? values : {}, Array.isArray(clear) ? clear.map(String) : []);
    revalidatePath("/plugins");
    return { ok: true, message: t("Saved.") };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * A setting's `try` (its manifest): the action done as your click — os/rights.ts says whether a click may — and what came of it in the
 * setting's own words (ok / no, {{ … }} read from the answer); an error says itself.
 */
export async function tryExtPluginSettingAction(id: string, key: string): Promise<{ ok: boolean; message: string }> {
  try {
    const plugin = getPlugin(String(id));
    if (!plugin) return { ok: false, message: t("This plugin isn't in the plugins folder any more.") };
    const tr = plugin.manifest.contributes.settings.find((s) => s.key === String(key))?.try;
    if (!tr) return { ok: false, message: t("There is nothing to try here.") };
    const { doViewAction, holds } = await import("@/plugins/workspace/flows/view-actions");
    const answer = await doViewAction(tr.do, tr.with);
    const yes = !tr.is || holds(answer, tr.is);
    const words = yes ? tr.ok : tr.no;
    const { fill } = await import("@/plugins/workspace/flows/expr");
    const said = words ? fill(t(words), answer && typeof answer === "object" ? (answer as Record<string, unknown>) : { value: answer }) : "";
    return { ok: yes, message: typeof said === "string" && said ? said : yes ? t("It works.") : t("It answered, but not as it should.") };
  } catch (err) {
    return { ok: false, message: errorMessage(err) };
  }
}

/** A built-in plugin replaced by its port from the plugins repository (plugins/ports.ts): its settings carried over, the port on, the built-in off. */
export async function switchToPortAction(builtin: string): Promise<{ ok: boolean; error?: string; message?: string }> {
  try {
    const { portOf } = await import("@/plugins/ports");
    const port = await portOf(String(builtin));
    if (!port) return { ok: false, error: t("Its plugin isn't in the plugins folder — install it first under Sources.") };
    await port.switch();
    // (packages.json says what this Zeff has: the port and where it comes from — its updates follow)
    await (await import("@/lib/ext/packages-sync")).rememberPort(port.plugin).catch(() => false);
    revalidatePath("/", "layout");
    return { ok: true, message: t("It runs as a plugin now; your settings came along.") };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** The "/" commands of the Code message box (from the plugins that are on). */
export async function listWorkCommandsAction(): Promise<WorkCommand[]> {
  return extWorkCommands();
}
