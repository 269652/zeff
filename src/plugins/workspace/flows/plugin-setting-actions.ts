import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * A plugin's own settings from its pages: a setup wizard asks which are set (`plugin.settings-state`, a view by itself) and keeps
 * what you paste into it (`plugin.save-setting`, your click) — a token, an address — without the Plugins page. Only settings the
 * plugin's manifest declares; a secret is kept sealed as on the Plugins page and never said back (nor is it noted: a view's action
 * is noted by its name only). The kernel's own, for every plugin. Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const text = (v: unknown, max = 200): string => (v == null ? "" : String(v)).trim().slice(0, max);

async function pluginOf(id: unknown) {
  const { getPlugin } = await import("@/lib/ext/registry");
  const name = text(id, 80);
  const p = name ? getPlugin(name) : null;
  if (!p) throw new Error(`There is no plugin “${name}”.`);
  return p;
}

export const PLUGIN_SETTING_ACTIONS: FlowAction[] = [
  {
    name: "plugin.settings-state",
    view: "auto",
    group: "plugins",
    label: "Which of a plugin's settings are set",
    summary:
      "For a plugin's setup wizard: per setting the manifest declares, whether it is set (never its value), the required ones still missing (their labels) and whether all of those are there. { set: { KEY: true|false }, missing: [label], complete }",
    input: [f("plugin", "text", { required: true, help: "The plugin's id: github-ext" })],
    output: "{ set, missing, complete }",
    run: async (i) => {
      const p = await pluginOf(i.plugin);
      // (whether each is stored — a secret isn't unsealed to tell)
      const { missingSettings, settingsView } = await import("@/lib/ext/plugin-settings");
      const set = Object.fromEntries(settingsView(p.id, p.manifest).map((s) => [s.key, s.isSet]));
      const missing = missingSettings(p.id, p.manifest);
      return { set, missing, complete: missing.length === 0 };
    },
  },
  {
    name: "plugin.save-setting",
    view: "click",
    group: "plugins",
    label: "Keep a plugin's setting",
    summary:
      "What you pasted into a plugin's page — a token, an address — kept as that plugin's setting (one its manifest declares), as on the Plugins page: a secret sealed, never said back. clear=true takes it away. { what, key }",
    input: [
      f("plugin", "text", { required: true, help: "The plugin's id: github-ext" }),
      f("key", "text", { required: true, help: "The setting's key: GITHUB_TOKEN" }),
      f("value", "text", { help: "What to keep (a secret is never said back)" }),
      f("clear", "boolean", { help: "Take the setting away instead" }),
    ],
    output: "{ what, key }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      const p = await pluginOf(i.plugin);
      const key = text(i.key, 80);
      const s = (p.manifest.contributes.settings ?? []).find((x) => x.key === key);
      const { t } = await import("@/lib/i18n/server");
      if (!s) throw new Error(t("The plugin “{plugin}” has no setting “{key}”.", { plugin: p.manifest.name, key }));
      const clear = i.clear === true || i.clear === "true";
      const value = i.value == null ? "" : String(i.value).trim();
      if (!clear && !value) throw new Error(t("Nothing to keep: paste it first."));
      if (value.length > 4000) throw new Error(t("That is too long for a setting."));
      if (ctx.dryRun) return { what: t("Saved."), key };
      const { saveSettings } = await import("@/lib/ext/plugin-settings");
      if (clear) saveSettings(p.id, p.manifest, {}, [key]);
      else saveSettings(p.id, p.manifest, { [key]: value });
      return { what: clear ? t("Removed.") : t("Saved."), key };
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:plugin-settings", PLUGIN_SETTING_ACTIONS);
