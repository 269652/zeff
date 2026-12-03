import { flowActions } from "./actions";
import { commandGranted, namedActions } from "./needs";
import type { FlowPermissions } from "./types";

/**
 * What a flow asks for that nobody has to write down: the commands its steps name (needs.ts — the actions that need `api`). Whoever
 * saves a flow from outside — the assistant, a package being installed, the Studio — puts them into its `requested`, so its page says
 * "it asks for: commands: time.entry-add" with the button that grants it, and a package says so before it is installed. Server only.
 */

/** The names of the commands: the actions that always need `api` — granted by name, or with every command. */
export function commandNames(): Set<string> {
  return new Set(
    flowActions()
      .filter((a) => (a.needs ?? []).includes("api"))
      .map((a) => a.name),
  );
}

/** The commands a flow's steps name that its permissions don't cover (permissions: what it holds — none: every command it names). */
export function askedCommands(nodes: unknown, permissions: FlowPermissions = {}): string[] {
  if (permissions.api) return [];
  const commands = commandNames();
  return namedActions(nodes).filter((a) => commands.has(a) && !commandGranted(permissions.commands, a));
}

/** A flow as it is saved from outside: what it asks for with the commands its steps name and it doesn't hold. */
export function withAskedCommands<T extends { nodes?: unknown; permissions?: FlowPermissions; requested?: FlowPermissions }>(
  def: T,
): T & { requested?: FlowPermissions } {
  const missing = askedCommands(def.nodes, def.permissions ?? {});
  // (what it asked for before and holds by now stays asked for: its page shows what was granted against what was asked)
  const asked = [...new Set([...(def.requested?.commands ?? []), ...missing])].sort();
  if (!asked.length) return def;
  return { ...def, requested: { ...(def.requested ?? {}), commands: asked } };
}
