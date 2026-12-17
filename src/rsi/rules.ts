import { getPref, setPref } from "@/lib/prefs";
import { compile, type Compiled } from "./language";

/**
 * The rules in force (docs/rsi.md): yours first (Settings, or a view with rsi.rules.save), then the plugins' (a manifest's
 * contributes.rules), then Zeff's own below — the first rule that says an intent for a situation is the one that counts.
 */

export const DEFAULT_RULES = `# What Zeff does about itself unless a rule of yours or of a plugin says otherwise.
when fails => repair, look
when hangs => repair
when tool-fails 2 times => make-it-work
when step-failed => repair
when facing obstacle => build-tool
when slow over 3s 3 times => look, propose
when routine 4 times => automate
when back-and-forth 3 times => propose
when undone 2 times => learn
when retried 2 times => repair, look
when off-goal => repair
# Adaptive slots (docs/adaptive-slots.md): what is never used moves down, what is used nearly always moves up.
when slot:* ignored 10 times => demote
when slot:* favoured => promote
when slot:* closed 2 times => demote`;

export const RULES_PREF = "rsi.rules";

export const ownRules = (): string => String(getPref<string>(RULES_PREF, "") ?? "");

/** Your rules, saved — only when they compile (else what is wrong where, nothing saved). */
export function saveOwnRules(text: string): Compiled {
  const c = compile(String(text ?? "").slice(0, 20_000), "you");
  if (!c.errors.length) setPref(RULES_PREF, String(text ?? "").slice(0, 20_000));
  return c;
}

/** The rules plugins bring (contributes.rules), each compiled as its own: a wrong line of one is its problem, not the others'. */
async function pluginRules(): Promise<Compiled[]> {
  try {
    const { enabledPlugins } = await import("@/lib/ext/registry");
    return enabledPlugins()
      .filter((p) => (p.manifest.contributes.rules ?? []).length)
      .map((p) => compile((p.manifest.contributes.rules ?? []).join("\n"), `plugin:${p.id}`));
  } catch {
    return [];
  }
}

/** Every rule and goal in force, in order (yours, the plugins', Zeff's), with what didn't compile. */
export async function rulesInForce(): Promise<Compiled> {
  const parts = [compile(ownRules(), "you"), ...(await pluginRules()), compile(DEFAULT_RULES, "zeff")];
  return { rules: parts.flatMap((p) => p.rules), goals: parts.flatMap((p) => p.goals), errors: parts.flatMap((p) => p.errors) };
}
