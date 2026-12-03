import type { FlowPermissions } from "./types";

/**
 * What an action asks of the flow that runs it, and how the flow's permissions answer — the one place that says it (the engine and the
 * capabilities run every action through actions.ts runAction, which asks here before the action's code runs).
 *
 * A FLAG is held or not: ai, send, create, money, todos, hints, assistant. `api` is a COMMAND — something of Zeff's apps that changes
 * what they keep (a booking of time, the bank's settings, a code session): a flow may run it when it was granted by its name
 * (permissions.commands: "time.entry-add", or its family "time.*") or holds `api` (every command). The needs with a name of their
 * own — a web address, a database, a store, a sign-in, a driver, a source, a part of Zeff's structure — the action asks itself, with
 * its input: only it knows which one. Client-safe.
 */

/** The needs a flow holds or doesn't — asked before the action's code runs. */
export const FLAG_NEEDS = ["ai", "send", "create", "money", "todos", "hints", "assistant"] as const;
export type FlagNeed = (typeof FLAG_NEEDS)[number];
const isFlag = (n: string): n is FlagNeed => (FLAG_NEEDS as readonly string[]).includes(n);

const MAY_NOT: Record<FlagNeed | "api", string> = {
  ai: "use the AI",
  send: "send anything out",
  create: "make databases",
  money: "book money",
  todos: "change todos",
  hints: "leave hints on pages",
  assistant: "hand requests to the assistant",
  api: "call that plugin method",
};

/** What a flow is told when it lacks a flag (or `api`, asked by an action for a part of what it does). */
export const refusal = (need: FlagNeed | "api"): string => `This flow may not ${MAY_NOT[need]} — grant it under the flow's permissions (${need}).`;

/** What a flow is told when it wasn't granted a command. */
export const commandRefusal = (name: string): string => `This flow may not run “${name}” — grant it under the flow's permissions (commands: ${name} — or api, for every command).`;

/** How a command is named in permissions.commands: its name, or its family with ".*". */
export const COMMAND_GRANT = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*(\.\*)?$/;

/** Whether a command was granted by its name ("time.entry-add") or by its family ("time.*": the names that start with "time."). */
export function commandGranted(commands: readonly string[] | undefined, name: string): boolean {
  const dot = name.indexOf(".");
  const family = dot > 0 ? `${name.slice(0, dot)}.*` : null;
  return (commands ?? []).some((c) => c === name || (family !== null && c === family));
}

/** What an action always needs, asked of the flow's permissions: throws what is missing (the first of it). */
export function demand(action: { name: string; needs?: readonly string[] }, perms: FlowPermissions): void {
  for (const need of action.needs ?? []) {
    if (need === "api") {
      if (!perms.api && !commandGranted(perms.commands, action.name)) throw new Error(commandRefusal(action.name));
    } else if (isFlag(need) && !perms[need]) throw new Error(refusal(need));
  }
}

/** What was asked for, granted: lists joined (nothing granted before is lost), the rest taken over. */
export function grantRequested(perms: FlowPermissions, requested: FlowPermissions | undefined): FlowPermissions {
  const out: Record<string, unknown> = { ...perms };
  for (const [k, v] of Object.entries(requested ?? {})) {
    const had = out[k];
    if (had === "all") continue;
    out[k] = Array.isArray(v) && Array.isArray(had) && k !== "fs" ? [...new Set([...had, ...v])] : v;
  }
  return out as FlowPermissions;
}

/** What was asked for and isn't held: a list's entries that are missing, a flag not held, anything else that differs. Empty: nothing is open. */
export function stillAsked(perms: FlowPermissions, requested: FlowPermissions | undefined): FlowPermissions {
  const out: Record<string, unknown> = {};
  const held = perms as Record<string, unknown>;
  for (const [k, v] of Object.entries(requested ?? {})) {
    const h = held[k];
    if (v === undefined || v === null || v === false || h === "all") continue;
    if (k === "commands" && Array.isArray(v)) {
      const open = perms.api ? [] : v.filter((c) => typeof c === "string" && !commandGranted(perms.commands, c) && !(perms.commands ?? []).includes(c));
      if (open.length) out[k] = open;
    } else if (Array.isArray(v) && k !== "fs") {
      const have = new Set((Array.isArray(h) ? h : []).map((x) => JSON.stringify(x)));
      const open = v.filter((x) => !have.has(JSON.stringify(x)));
      if (open.length) out[k] = open;
    } else if (JSON.stringify(v) !== JSON.stringify(h)) out[k] = v;
  }
  return out as FlowPermissions;
}

/** What an action needs, in a line for whoever writes a flow (the AI's catalog): a command says how it is granted. */
export function needsLine(a: { name: string; needs?: readonly string[]; mayNeed?: readonly string[] }): string {
  const always = (a.needs ?? []).map((n) => (n === "api" ? `commands: ["${a.name}"] (a command — granted by its name, or with api)` : n));
  const some = a.mayNeed ?? [];
  return [always.length ? `Needs: ${always.join(", ")}.` : "", some.length ? `For a part of what it does: ${some.join(", ")}.` : ""].filter(Boolean).join(" ");
}

type AnyNode = { kind?: unknown; action?: unknown; [k: string]: unknown };

/** The actions a flow's steps name, nested ones too — read off the steps as they are written (a package's, before it is installed, too). */
export function namedActions(nodes: unknown): string[] {
  const out = new Set<string>();
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      if (Array.isArray(raw)) {
        walk(raw);
        continue;
      }
      const n = raw as AnyNode;
      if (n.kind === "action" && typeof n.action === "string" && n.action.trim()) out.add(n.action.trim());
      // (every place a kind keeps steps of its own: then / else, a switch's cases and default, a loop's, a try's, a function's, branches)
      for (const k of ["nodes", "then", "else", "default", "catch", "finally", "branches"]) walk(n[k]);
      if (Array.isArray(n.cases)) for (const c of n.cases) walk((c as AnyNode | null)?.nodes);
    }
  };
  walk(nodes);
  return [...out].sort();
}

/**
 * The commands every flow could run before commands were granted by name — nothing asked. A flow that was there then keeps the ones
 * its steps name (flows/store.ts, once per account): what it could do, it can still do, and it shows on its page. Frozen: a new
 * command is never added here.
 */
export const OPEN_BEFORE: readonly string[] = [
  "ai.memo-set",
  "bank.auth",
  "bank.import",
  "bank.save",
  "bank.sync",
  "files.drop",
  "files.take",
  "gitlab.sync",
  "jira.sync",
  "knowledge.sync",
  "learning.feedback",
  "localai.save",
  "login.notice",
  "oauth.disconnect",
  "people.after-briefing",
  "people.after-extraction",
  "people.claim-close",
  "people.claim-review",
  "people.classify-save",
  "people.compile-save",
  "people.derive-links",
  "people.extract-save",
  "people.loop-decide",
  "people.maintain",
  "people.normalize-apply",
  "people.review-act",
  "people.run-op",
  "people.run-tool",
  "people.widget-act",
  "pref.set",
  "signal.send",
  "time.absence",
  "time.absence-book",
  "time.book-days",
  "time.day-book",
  "time.day-undo",
  "time.done-today",
  "time.entry-add",
  "time.entry-delete",
  "time.entry-hours",
  "time.entry-op",
  "time.flex-book",
  "time.job-delete",
  "time.job-save",
  "time.project-save",
  "time.rule-op",
  "time.schedule-save",
  "time.slot-run",
  "time.suggestion",
  "todo.add",
  "todos.drop-ref",
  "todos.set-actions",
  "todos.set-doc-related",
  "workspace.after-sync",
  "workspace.ensure-reviews",
  "workspace.refresh-databases",
];

/** A flow's permissions with the commands of OPEN_BEFORE its steps name — null when it holds them all already. */
export function grandfathered(perms: FlowPermissions, nodes: unknown): FlowPermissions | null {
  if (perms.api) return null;
  const open = new Set(OPEN_BEFORE);
  const missing = namedActions(nodes).filter((a) => open.has(a) && !commandGranted(perms.commands, a));
  return missing.length ? { ...perms, commands: [...(perms.commands ?? []), ...missing].sort() } : null;
}
