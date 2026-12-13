import { extensionPoint } from "./extension-point";

/**
 * What runs by the clock, once a minute, in every account (os/scheduler.ts, on the kernel's clock) — or, `fast`, every few seconds.
 * A plugin contributes its periodic work from its server.ts — its automations due, its folders read,
 * its snapshots taken — instead of the scheduler knowing and calling each plugin's function itself.
 * A task runs only while its plugin is installed (the point's list() says so), each in its own try:
 * one failing task never stops the others.
 */
export type ScheduledTask = {
  /** Its name in the server's log when it fails ("pipelines"). */
  id: string;
  /** True: not started by the clock in safe mode (Zeff's own automations don't run by themselves then). */
  safeModeOff?: boolean;
  /** True: every few seconds (from half a minute after the start), not once a minute — work kept close to live (the flows' watches). */
  fast?: boolean;
  run: () => void | Promise<void>;
};

export const scheduledTasks = extensionPoint<ScheduledTask[]>("core.scheduledTasks");

/** The tasks that ran well since this process started, by account (and not failed since): their problem is ended already. */
const wentWell = ((globalThis as { __zeffTasksWentWell?: Set<string> }).__zeffTasksWentWell ??= new Set<string>());

/** " privat" — the account the current task runs in, for a log line ("" when there are no named accounts). */
export async function accountTag(): Promise<string> {
  const { activeAccountId, listAccounts } = await import("@/db/accounts");
  const name = listAccounts().find((a) => a.id === activeAccountId())?.name ?? "";
  return name ? ` ${name}` : "";
}

/**
 * One turn of the clock's tasks in the current account: each installed plugin's, in its own try. A task that fails is a problem of its
 * plugin (lib/problems, kind task: `<plugin>:<task>`), with its stack; one that runs well again ends it. Safe mode: the tasks marked
 * safeModeOff sit out. `fast`: the fast tasks' turn, else the minute's.
 */
export async function runScheduledTasks(opts: { safe?: boolean; fast?: boolean } = {}): Promise<{ ran: number; failed: number }> {
  const { recordProblem, partWentWell } = await import("@/kernel/problems");
  const { currentAccountId } = await import("@/kernel/storage/accounts");
  const account = currentAccountId();
  let ran = 0;
  let failed = 0;
  for (const { plugin, impl: tasks } of scheduledTasks.list()) {
    for (const task of tasks) {
      if (opts.safe && task.safeModeOff) continue;
      if (!!task.fast !== !!opts.fast) continue;
      const ref = `${plugin}:${task.id}`;
      ran++;
      try {
        await task.run();
        // (ended once, the first time it runs well in this process or after it failed — not a write each turn: fast tasks turn every 5 s)
        if (!wentWell.has(`${account} ${ref}`)) partWentWell("task", ref);
        wentWell.add(`${account} ${ref}`);
      } catch (e) {
        wentWell.delete(`${account} ${ref}`);
        failed++;
        console.error(`[${task.id}]`, e);
        recordProblem({ kind: "task", ref, title: `The job “${task.id}” of ${plugin} failed`, error: e instanceof Error ? e.message : String(e), detail: { via: "the clock", ...(e instanceof Error && e.stack ? { stack: e.stack } : {}) }, owner: { layer: plugin === "workspace" || plugin === "core" || plugin.startsWith("core:") ? "os" : "app", plugin, part: `task ${task.id}` } });
      }
    }
  }
  return { ran, failed };
}
