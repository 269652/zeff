import type { SetupStep } from "@/lib/setup/steps";
import type { PluginId } from "./catalog";
import { isInstalled } from "./state";
import { GITLAB_SETUP_STEPS } from "./gitlab/setup-steps";
import { JIRA_SETUP_STEPS } from "./jira/setup-steps";
import { AGENTS_BOARD_STEP } from "./workspace/agents-board-setup";

/**
 * Each plugin's guided setup steps (lib/setup/steps.ts) — add a plugin's here (one line) when it brings one; a template names them in
 * its `guide`. Imported by the setup page and the setup's start (lib/setup/choose.ts), never at the server's start: a step's
 * components are drawn by the page that imports them.
 */
const modules = (): Partial<Record<PluginId, SetupStep[]>> => ({
  jira: JIRA_SETUP_STEPS,
  gitlab: GITLAB_SETUP_STEPS,
  workspace: [AGENTS_BOARD_STEP],
});

/** The steps a template names whose plugin is installed, in its order; a name nobody brings is skipped. */
export function guidedSteps(ids: readonly string[]): SetupStep[] {
  const all = Object.entries(modules()).flatMap(([plugin, steps]) => (isInstalled(plugin as PluginId) ? (steps ?? []) : []));
  return ids.flatMap((id) => all.filter((s) => s.id === id).slice(0, 1));
}

/** Every step there is, by its plugin (for the docs and the template check). */
export const allSetupSteps = (): { plugin: PluginId; id: string }[] => Object.entries(modules()).flatMap(([plugin, steps]) => (steps ?? []).map((s) => ({ plugin: plugin as PluginId, id: s.id })));
