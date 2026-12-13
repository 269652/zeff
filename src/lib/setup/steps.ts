import { enabledPlugins } from "@/lib/ext/registry";
import { t } from "@/lib/i18n/server";

/**
 * Guided setup steps: what a plugin brings into the setup assistant for what only it knows how to set up — Jira's sign-in and its
 * boards, GitLab's projects, the agents board. Each step is a block of the plugin's package (the view language: what it shows, and
 * which of the kernel's actions its buttons do), declared in its manifest (contributes.setupSteps) with the kernel action that says
 * when it is done. A template names the ones it wants, in its order (guide: ["jira-connect", …]); the assistant shows them right after
 * its first question, each a step of its own. The kernel knows none of them, and a step of a plugin that is off is left out — so a
 * step is changed where it is kept (the block, by you or the AI), never in Zeff's code. Server only.
 */

export type StepCheck = { do: string; with: Record<string, string | number | boolean>; is: string };

export type GuidedStep = {
  /** The plugin that brings it. */
  plugin: string;
  /** How a template names it ("jira-connect"). */
  id: string;
  /** Its name and what it is for — in the account's language. */
  label: string;
  intro: string;
  /** The block that is the step. */
  block: string;
  done?: StepCheck;
  start?: { do: string; with: Record<string, string | number | boolean> };
  next?: { label: string; href?: string; from?: StepCheck };
};

/** Every step the plugins that are on bring. */
export function allSetupSteps(): GuidedStep[] {
  return enabledPlugins().flatMap((p) => p.manifest.contributes.setupSteps.map((s): GuidedStep => ({ plugin: p.id, ...s, label: t(s.label), intro: s.intro ? t(s.intro) : "", ...(s.next ? { next: { ...s.next, label: t(s.next.label) } } : {}) })));
}

/** The steps a template names whose plugin is on, in its order; a name nobody brings is skipped. */
export function guidedSteps(ids: readonly string[]): GuidedStep[] {
  const all = allSetupSteps();
  return ids.flatMap((id) => all.filter((s) => s.id === id).slice(0, 1));
}

/** Done (✓ in the list of steps): its check holds. A step without one never counts as done. */
export async function stepDone(step: GuidedStep): Promise<boolean> {
  if (!step.done) return false;
  const { checkHolds } = await import("@/plugins/workspace/flows/view-actions");
  return checkHolds(step.done, `setup step ${step.id}`, step.plugin);
}

/** Where the last step leads on once this one is done: its address, or the one in its action's answer (inside Zeff only). */
export async function stepNext(step: GuidedStep): Promise<{ href: string; label: string } | null> {
  if (!step.next || !(await stepDone(step))) return null;
  if (step.next.href) return { href: step.next.href, label: step.next.label };
  const from = step.next.from!;
  try {
    const { doViewAction, valueAt } = await import("@/plugins/workspace/flows/view-actions");
    const href = valueAt(await doViewAction(from.do, from.with, { auto: true }), from.is);
    return typeof href === "string" && /^\/(?!\/)\S*$/.test(href) ? { href, label: step.next.label } : null;
  } catch {
    return null;
  }
}

/** What the steps set up at once when their template is taken (the agents board made): what failed, in words — the rest is done. */
export async function startSteps(steps: GuidedStep[]): Promise<string[]> {
  const { doViewAction } = await import("@/plugins/workspace/flows/view-actions");
  const failed: string[] = [];
  for (const s of steps) {
    if (!s.start) continue;
    try {
      await doViewAction(s.start.do, s.start.with);
    } catch (e) {
      failed.push(t("{name} could not be set up: {why}", { name: s.label, why: e instanceof Error ? e.message : String(e) }));
    }
  }
  return failed;
}
