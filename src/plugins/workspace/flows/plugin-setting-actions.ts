import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * A plugin's own settings from its pages: a setup wizard asks which are set (`plugin.settings-state`, a view by itself) and keeps
 * what you paste into it (`plugin.save-setting`, your click) — a token, an address — without the Plugins page. Only settings the
 * plugin's manifest declares; a secret is kept sealed as on the Plugins page and never said back (nor is it noted: a view's action
 * is noted by its name only). A setting may hold a list, one per line (feeds, addresses): `add` puts a line to it, `drop` takes line n
 * away — the page never needs to read it back. The kernel's own, for every plugin. Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const text = (v: unknown, max = 200): string => (v == null ? "" : String(v)).trim().slice(0, max);
/** A setting's lines (a list kept one per line): the non-empty ones, trimmed. */
const linesOf = (v: unknown): string[] => (v == null ? "" : String(v)).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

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
      "For a plugin's setup wizard: per setting the manifest declares, whether it is set (never its value) and how many lines it holds (a list kept one per line), the required ones still missing (their labels) and whether all of those are there. { set: { KEY: true|false }, lines: { KEY: n }, missing: [label], complete }",
    input: [f("plugin", "text", { required: true, help: "The plugin's id: github-ext" })],
    output: "{ set, lines, missing, complete }",
    run: async (i) => {
      const p = await pluginOf(i.plugin);
      // (whether each is stored; how many lines — counted, never said)
      const { missingSettings, pluginSettings, settingsView } = await import("@/lib/ext/plugin-settings");
      const set = Object.fromEntries(settingsView(p.id, p.manifest).map((s) => [s.key, s.isSet]));
      const values = pluginSettings(p.id, p.manifest);
      const lines = Object.fromEntries(Object.keys(set).map((k) => [k, set[k] ? linesOf(values[k]).length : 0]));
      const missing = missingSettings(p.id, p.manifest);
      return { set, lines, missing, complete: missing.length === 0 };
    },
  },
  {
    name: "plugin.save-setting",
    view: "click",
    group: "plugins",
    label: "Keep a plugin's setting",
    summary:
      "What you pasted into a plugin's page — a token, an address — kept as that plugin's setting (one its manifest declares), as on the Plugins page: a secret sealed, never said back. clear=true takes it away. A list kept one per line: add=true puts the value to it as a line of its own (once), drop=n takes its line n away (1 the first — the plugin's lambda numbers them). { what, key, lines }",
    input: [
      f("plugin", "text", { required: true, help: "The plugin's id: github-ext" }),
      f("key", "text", { required: true, help: "The setting's key: GITHUB_TOKEN" }),
      f("value", "text", { help: "What to keep (a secret is never said back)" }),
      f("clear", "boolean", { help: "Take the setting away instead" }),
      f("add", "boolean", { help: "Add the value as one more line of a list" }),
      f("drop", "number", { help: "Take this line of a list away (1 the first)" }),
    ],
    output: "{ what, key, lines }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      const p = await pluginOf(i.plugin);
      const key = text(i.key, 80);
      const s = (p.manifest.contributes.settings ?? []).find((x) => x.key === key);
      const { t } = await import("@/lib/i18n/server");
      if (!s) throw new Error(t("The plugin “{plugin}” has no setting “{key}”.", { plugin: p.manifest.name, key }));
      const clear = i.clear === true || i.clear === "true";
      const add = i.add === true || i.add === "true";
      const dropping = i.drop != null && i.drop !== "";
      const drop = dropping ? Number(i.drop) : 0;
      if (dropping && (!Number.isInteger(drop) || drop < 1)) throw new Error(t("Which line? (1 the first)"));
      // (a line of a list is one line)
      const value = i.value == null ? "" : add ? String(i.value).replace(/[\r\n]+/g, " ").trim() : String(i.value).trim();
      if (!clear && !drop && !value) throw new Error(t("Nothing to keep: paste it first."));
      const { pluginSettings, saveSettings } = await import("@/lib/ext/plugin-settings");
      const had = add || drop ? linesOf(pluginSettings(p.id, p.manifest)[key]) : [];
      if (drop && drop > had.length) throw new Error(t("There is no line {n}.", { n: drop }));
      const next = clear ? "" : drop ? had.filter((_, n) => n !== drop - 1).join("\n") : add ? (had.includes(value) ? had : [...had, value]).join("\n") : value;
      if (next.length > 4000) throw new Error(t("That is too long for a setting."));
      const lines = linesOf(next).length;
      if (ctx.dryRun) return { what: t("Saved."), key, lines };
      if (clear || !next) saveSettings(p.id, p.manifest, {}, [key]);
      else saveSettings(p.id, p.manifest, { [key]: next });
      return { what: clear || drop ? t("Removed.") : t("Saved."), key, lines };
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:plugin-settings", PLUGIN_SETTING_ACTIONS);
