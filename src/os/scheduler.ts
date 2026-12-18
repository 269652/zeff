import { clockAccounts, every } from "@/kernel/clock";
import { partWentWell, recordProblem } from "@/kernel/problems";
import { safeMode } from "@/kernel/safe-mode";
import { currentAccountId, reloadAccounts, withAccount } from "@/kernel/storage/accounts";
import { ABORTED } from "@/lib/abort";
import { integrationServer, integrationServerIds } from "@/lib/integrations/server";
import { followChanges, runScheduledTask, runScheduledTasks, scheduledTasks } from "@/lib/plugin-kit/scheduled-tasks";
import { onChange } from "@/kernel/events";
import { syncJobs, type SyncJob } from "@/lib/plugin-kit/sync-jobs";
import { noteSyncResult } from "@/lib/sync/health";
import { stepMinutes, type OwnIntervalKey } from "@/lib/sync/intervals";
import { lastSyncOf, quietAt, runStoppable, startSync } from "@/lib/sync/registry";
import type { SyncKey } from "@/lib/sync/shared";
import { whileChromeRuns } from "@/lib/sync/while-running";
import { stepAvailable } from "@/plugins/state";

/**
 * What runs by itself (docs/kernel-and-os.md): the OS's policy on the kernel's clock (kernel/clock.ts). Once a minute, in every account
 * but the demo's: the plugins' scheduled tasks (lib/plugin-kit/scheduled-tasks.ts), then the periodic syncs that are due — each plugin's
 * sync job (lib/plugin-kit/sync-jobs.ts), the lower order first, while its step is available, not in the quiet hours (19:00–08:00) — and
 * every 5 minutes how the sources hold up. Every few seconds the fast tasks (the flows' watch triggers). Safe mode: what you built
 * doesn't start by itself (the tasks marked safeModeOff sit out). ZEFF_TEAMS_SYNC=off turns it all off for this server (test servers
 * on a database copy).
 */

const state = globalThis as { __zeffSyncScheduler?: boolean };

/** Whether a source is due: syncing every N minutes (0 = only by hand), and the last sync (a sync by hand counts) that long ago. */
const due = (s: { syncMinutes: number; lastSyncAt: string | null }) =>
  s.syncMinutes > 0 && (!s.lastSyncAt || Date.now() - new Date(s.lastSyncAt).getTime() >= s.syncMinutes * 60000);

/** What Zeff itself runs by the clock besides the plugins: the news, the mounted integrations' steps, reminders, calendar todos. */
function contributeOwn(): void {
  // News: public feeds — no Chrome needed; it goes on in the quiet hours too, to be fresh in the morning.
  syncJobs.contribute("core:news", [{ name: "news", order: 60, quietToo: true, settings: () => ({ syncMinutes: stepMinutes("news"), lastSyncAt: lastSyncOf("news") }), run: async () => startSync("news") }]);
  // The mounted integrations' steps (Chrono, Punch): as set on the Sync settings page — while the automation Chrome runs.
  const own: SyncJob[] = [];
  for (const id of integrationServerIds()) {
    const step = integrationServer(id)?.syncStep;
    const key = step?.key as SyncKey | undefined;
    // (its interval as its step says it — the integration keeps its own default — else the Sync settings' row)
    if (key) own.push({ name: key, order: 200 + own.length, settings: () => ({ syncMinutes: step?.step.schedule?.().everyMinutes ?? stepMinutes(key as OwnIntervalKey) ?? 0, lastSyncAt: lastSyncOf(key) }), run: whileChromeRuns(key) });
  }
  syncJobs.contribute("core:integrations", own);
  // Reminders that have fallen due, told to the open pages (a browser notification); today's and tomorrow's appointments as todos
  // (calendars set so) — at any hour.
  scheduledTasks.contribute("core:reminders", [{ id: "reminders", run: async () => (await import("@/lib/reminders")).announceDueReminders() }]);
  scheduledTasks.contribute("core:calendar-todos", [{ id: "calendar-todos", run: async () => (await import("@/lib/calendar/todos")).calendarTodosWhenDue() }]);
}

/** How a job run here (direct) went: its sync health (Heute's "syncs that keep failing"), and a problem of its step while it fails. */
function note(job: SyncJob, ok: boolean, message: string): void {
  if (!job.direct || message.includes(ABORTED)) return;
  noteSyncResult(job.name as "teams" | "mail" | "gitlab", ok, message);
  if (ok) partWentWell("sync", job.name);
  else recordProblem({ kind: "sync", ref: job.name, title: `Sync “${job.name}” failed`, href: `/settings/connections#${job.name}`, error: message || "failed", detail: { via: "the clock", situation: { sync: job.name, settings: (() => { try { return job.settings?.() ?? null; } catch { return null; } })() as never, message } } });
}

/** The syncs due in this account, one after the other. */
async function syncTurn(): Promise<void> {
  const jobs = syncJobs
    .all()
    .flatMap((c) => c.impl)
    .sort((a, b) => a.order - b.order);
  // In the quiet hours (19:00–08:00) only what goes on then (the news): no load on anything, and it is fresh in the morning.
  for (const job of jobs.filter((j) => stepAvailable(j.name) && (!quietAt() || j.quietToo))) {
    try {
      if (!due(job.settings())) continue;
      const r = await runStoppable(job.name, job.run);
      note(job, r.ok, r.message);
      if (!r.ok) console.warn(`[${job.name} sync] ${r.message}`);
    } catch (e) {
      note(job, false, e instanceof Error ? e.message : String(e));
      console.error(`[${job.name} sync]`, e);
    }
  }
}

export function startSyncScheduler(): void {
  if (state.__zeffSyncScheduler || process.env.ZEFF_TEAMS_SYNC === "off") return;
  state.__zeffSyncScheduler = true;
  contributeOwn();
  let lastHealthCheck = 0;
  // The accounts synced since this server started (the first turn of each notes it: its steps weren't due before — the stale check).
  const syncing = new Set<string>();
  // The plugins' clock work, in each account, once a minute from a minute after the start (a task that fails is a problem of its plugin:
  // runScheduledTasks records it) — on a turn of its own: a sync that takes long (the news, the knowledge) doesn't hold it back, so a job
  // whose agent finished is taken in, a reminder told, an automation run on the minute, not when the syncs are through.
  every("os.tasks", { ms: 60000, firstAfterMs: 60000 }, async () => {
    reloadAccounts(); // an account made or changed by the web server
    for (const a of clockAccounts()) await withAccount(a.id, () => runScheduledTasks({ safe: safeMode() }));
  });
  // A task that follows a kind of change (its `after`: an agent board's jobs follow the workers) also runs soon after one, in its account.
  followChanges(onChange, currentAccountId, (account, topic, tasks) => {
    if (!clockAccounts().some((a) => a.id === account)) return;
    void withAccount(account, async () => {
      for (const { plugin, task } of tasks) if (!(safeMode() && task.safeModeOff) && !task.fast) await runScheduledTask(plugin, task, `a change (${topic})`);
    });
  });
  // The syncs once a minute (each when it is due), from a minute after the start.
  every("os.minute", { ms: 60000, firstAfterMs: 60000 }, async () => {
    reloadAccounts(); // an account made or changed by the web server
    const accounts = clockAccounts();
    // The syncs: every account's, one after the other (each in its own database and its own automation Chrome).
    const health = Date.now() - lastHealthCheck >= 5 * 60000;
    if (health) lastHealthCheck = Date.now();
    for (const a of accounts) {
      await withAccount(a.id, async () => {
        if (!syncing.has(a.id)) {
          syncing.add(a.id);
          (await import("@/lib/sync/source-health")).noteSyncingSince();
        }
        await syncTurn();
        // How the sources hold up (failing, not running, silent, their app changed) — every 5 minutes: a new incident is kept, and
        // told once (the attention list: a notification, a toast).
        if (!health) return;
        try {
          await (await import("@/lib/sync/source-health")).sourceHealth({ fresh: true });
        } catch (e) {
          console.error(`[source health${a.name ? ` ${a.name}` : ""}]`, e);
        }
      });
    }
  });
  // Every few seconds the fast tasks (the flows' watch triggers: a sync kept close to live) — from half a minute after the start; not in
  // safe mode.
  every("os.fast", { ms: 5000, firstAfterMs: 30000 }, async () => {
    if (safeMode()) return;
    for (const a of clockAccounts()) await withAccount(a.id, () => runScheduledTasks({ safe: false, fast: true }));
  });
}
