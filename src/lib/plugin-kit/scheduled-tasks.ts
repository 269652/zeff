import { extensionPoint } from "./extension-point";

/**
 * What runs by the clock, once a minute, in every account (the sync scheduler, lib/sync-scheduler.ts).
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
  run: () => void | Promise<void>;
};

export const scheduledTasks = extensionPoint<ScheduledTask[]>("core.scheduledTasks");

/** " privat" — the account the current task runs in, for a log line ("" when there are no named accounts). */
export async function accountTag(): Promise<string> {
  const { activeAccountId, listAccounts } = await import("@/db/accounts");
  const name = listAccounts().find((a) => a.id === activeAccountId())?.name ?? "";
  return name ? ` ${name}` : "";
}
