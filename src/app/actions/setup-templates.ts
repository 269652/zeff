"use server";

import { redirect } from "@/lib/redirect";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { revalidateAll, type ActionState } from "@/app/action-helpers";

/** The setup's first question: work or private — and, for a company's template, which one. Applies it, then on to the next step. */
export async function chooseSetupKindAction(kind: string, templateId?: string): Promise<ActionState> {
  try {
    const { applyTemplate, asSetupKind, standardTemplate, templateById } = await import("@/lib/setup/templates");
    const k = asSetupKind(kind);
    if (!k) return { ok: false, error: t("Choose work or private.") };
    const tpl = templateId ? templateById(templateId) : standardTemplate(k);
    if (!tpl) return { ok: false, error: t("Unknown template.") };
    applyTemplate(tpl, k);
    // What the template mounts (a company's own code, cloned once) — said above the steps, since Zeff starts again to load it.
    const { mountIntegrations } = await import("@/lib/setup/integrations");
    const mounted = mountIntegrations(tpl);
    const note = mounted
      .map((m) => (m.state === "mounted" ? t("{name} was downloaded — restart Zeff once to use it.", { name: m.name }) : m.state === "failed" ? t("{name} could not be downloaded: {why}", { name: m.name, why: m.message ?? "" }) : m.state === "skipped" ? t("{name} was not downloaded: {why}", { name: m.name, why: m.message ?? "" }) : ""))
      .filter(Boolean)
      .join(" ");
    if (note) {
      const { setPref } = await import("@/lib/prefs");
      const { setupTemplateChosen } = await import("@/lib/setup/templates");
      const chosen = setupTemplateChosen();
      if (chosen) setPref("setup:template", { ...chosen, welcome: [chosen.welcome, note].filter(Boolean).join("\n\n") });
    }
    (await import("@/plugins/knowledge/instances")).writeKnowledgeInstances();
    revalidateAll();
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  redirect("/setup?step=start");
}

/** A template pasted (or dropped as a file) in the setup: kept in the data folder, offered from then on. */
export async function importSetupTemplateAction(json: string): Promise<ActionState> {
  try {
    const { parseTemplate, saveTemplate, unknownPlugins } = await import("@/lib/setup/templates");
    const tpl = parseTemplate(String(json ?? ""));
    saveTemplate(tpl);
    revalidateAll();
    const unknown = unknownPlugins(tpl);
    return {
      ok: true,
      message: unknown.length ? t("Template “{name}” saved — plugins this Zeff doesn't know are left out: {ids}.", { name: tpl.name, ids: unknown.join(", ") }) : t("Template “{name}” saved.", { name: tpl.name }),
    };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** This account as a template (its plugins, configuration, sync intervals) — kept in the data folder; its JSON comes back to hand on. */
export async function saveSetupTemplateAction(v: { name: string; kind: string; description?: string }): Promise<ActionState & { json?: string; file?: string }> {
  try {
    const { asSetupKind, saveTemplate, templateFromAccount } = await import("@/lib/setup/templates");
    const tpl = templateFromAccount({ name: String(v.name ?? ""), kind: asSetupKind(v.kind) ?? "any", description: v.description ? String(v.description) : undefined });
    const file = saveTemplate(tpl);
    return { ok: true, message: t("Template “{name}” saved.", { name: tpl.name }), json: JSON.stringify(tpl, null, 2), file };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
