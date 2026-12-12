import { t } from "@/lib/i18n/server";
import { setPref } from "@/lib/prefs";
import { applyTemplate, bringExtPlugins, setupTemplateChosen, type SetupKind, type SetupTemplate } from "./templates";

/**
 * A template taken for the account this runs for — from the setup's first question, or when an account is made from it (Accounts →
 * New account): its plugins in and out, its plugins from the sources on with their apps, the company's code it mounts. What didn't
 * work is said above the steps (the template's welcome). Server only.
 */
export async function startFromTemplate(tpl: SetupTemplate, kind: SetupKind): Promise<void> {
  applyTemplate(tpl, kind);
  // Its plugins from the plugin sources, on with their apps (one that can't be had is said above the steps).
  const ext = await bringExtPlugins(tpl);
  // What the template mounts (a company's own code, cloned once) — said above the steps, since Zeff starts again to load it.
  const { mountIntegrations } = await import("./integrations");
  const mounted = mountIntegrations(tpl);
  // What its guided steps set up at once (the agents board) — their plugins are in now.
  const started: string[] = [];
  const { guidedSteps } = await import("@/plugins/setup-steps-modules");
  for (const step of guidedSteps(tpl.guide ?? []))
    try {
      await step.start?.();
    } catch (e) {
      started.push(t("{name} could not be set up: {why}", { name: step.label(), why: e instanceof Error ? e.message : String(e) }));
    }
  const note = [
    ...ext.filter((x) => x.state === "failed").map((x) => t("{name} could not be switched on: {why}", { name: x.id, why: x.message ?? "" })),
    ...started,
    ...mounted.map((m) =>
      m.state === "mounted"
        ? t("{name} was downloaded — restart Zeff once to use it.", { name: m.name })
        : m.state === "failed"
          ? t("{name} could not be downloaded: {why}", { name: m.name, why: m.message ?? "" })
          : m.state === "skipped"
            ? t("{name} was not downloaded: {why}", { name: m.name, why: m.message ?? "" })
            : "",
    ),
  ]
    .filter(Boolean)
    .join(" ");
  if (note) {
    const chosen = setupTemplateChosen();
    if (chosen) setPref("setup:template", { ...chosen, welcome: [chosen.welcome, note].filter(Boolean).join("\n\n") });
  }
  (await import("@/plugins/knowledge/instances")).writeKnowledgeInstances();
}

/** The answer a template stands for: its own, or work for one that is for both. */
export const kindOf = (tpl: SetupTemplate): SetupKind => (tpl.kind === "private" ? "private" : "work");
