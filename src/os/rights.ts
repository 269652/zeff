import { flowAction, flowActions } from "@/plugins/workspace/flows/actions";
import { demand } from "@/plugins/workspace/flows/needs";
import type { FlowPermissions } from "@/plugins/workspace/flows/types";

/**
 * The one rights gate (docs/kernel-and-os.md, phase 4): whether a caller may do an action, and if not, why — in one sentence for the one
 * who asked. Every action says itself who may call it from a view (its `view`: "auto" a view by itself, "click" on a click); a flow
 * holds what it was granted (its permissions: demand); a lambda names what it calls (lambda.json's "zeff") and only reads. The kernel
 * keeps no list of plugin actions: a plugin's action declares it (a built-in's in its code, an external plugin's in its manifest's
 * flowActions). What a widget's code may reach (its grants) and what a plugin's function may (Settings → Functions) are rights on data
 * and functions, not on actions: they stay with them. Server only.
 */

export type Caller =
  | { kind: "builder"; args?: unknown }
  /** A view by itself, as you: <data do="…">, a setup step's or a Today card's check, a probe. */
  | { kind: "view" }
  /** Your click in a view: <button do="…">, <on do="…">. */
  | { kind: "click" }
  /** A flow, with what it was granted. */
  | { kind: "flow"; perms: FlowPermissions }
  /** A lambda, with what its lambda.json names ("zeff") — `asked`: the name it called the action by, when that is another. */
  | { kind: "lambda"; zeff: readonly string[]; asked?: string };

/** What the gate reads of an action. */
export type Doable = { name: string; writes?: boolean; view?: "auto" | "click"; needs?: readonly string[] };

// Only the built-in Workspace registry is consulted for builds. A plugin's readOnlyHint is not a grant.
const builderWrites = new Set([
  "workspace_create_page", "workspace_write_page", "workspace_update_page", "workspace_append",
  "workspace_create_database", "workspace_update_database", "workspace_set_lifecycle",
  "workspace_save_block", "workspace_save_flow", "workspace_save_lambda", "workspace_save_function",
  "workspace_widget", "workspace_propose_change", "workspace_kit_gap", "workspace_problem_for_developer", "workspace_repro_test",
  // (a plugin's manifest and translations — kit; saved switched off and versioned. Bringing a state back is not a builder's: versions stay out of its hands)
  "workspace_save_plugin",
]);

/** The names of the actions a view may do: by itself ("view") or on a click ("click" — which includes those it may do by itself). */
export function viewActions(how: "view" | "click"): string[] {
  return flowActions()
    .filter((a) => (how === "view" ? a.view === "auto" : !!a.view))
    .map((a) => a.name);
}

/** Why the caller may not do the action (by its name when there is no such action) — null: it may. */
export function whyNot(caller: Caller, a: Doable | string): string | null {
  const name = typeof a === "string" ? a : a.name;
  const action = typeof a === "string" ? undefined : a;
  switch (caller.kind) {
    case "builder":
      if (!action || !name.startsWith("workspace_")) return `Not a Workspace build tool: ${name}.`;
      if (name === "workspace_run_flow") {
        const args = caller.args;
        return args && typeof args === "object" && "dry" in args && args.dry === true ? null : "Builders can only run flows with dry: true.";
      }
      return action.writes === false || builderWrites.has(name) ? null : `Builders may only change kit parts: ${name} is unavailable.`;
    case "view":
      return action?.view === "auto" ? null : `A view can't do “${name}” by itself — only ${viewActions("view").join(", ")}; the rest takes a click (a button's do=).`;
    case "click":
      return action?.view ? null : `A button can't do “${name}” — only ${viewActions("click").join(", ")}.`;
    case "lambda": {
      const asked = caller.asked ?? name;
      if (!caller.zeff.includes(asked)) return `This lambda may not call “${asked}” — name it in lambda.json's "zeff".`;
      return action?.writes ? `“${asked}” changes something — a lambda only reads; a flow can write what it returns.` : null;
    }
    case "flow":
      if (!action) return `There is no action “${name}”.`;
      try {
        demand(action, caller.perms);
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
  }
}

/** Whether the caller may do the action. */
export const may = (caller: Caller, a: Doable | string): boolean => whyNot(caller, a) === null;

/** Whether a view may do the action named (by itself: "view"; on a click: "click") — what a plugin's test asks of its blocks. */
export const viewMay = (name: string, how: "view" | "click"): boolean => may({ kind: how }, flowAction(name) ?? name);
