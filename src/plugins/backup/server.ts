import { accountTag, scheduledTasks } from "@/lib/plugin-kit/scheduled-tasks";

/** What the Backup plugin registers (loaded through plugins/contributions): a backup when it's due, by the clock. */
scheduledTasks.contribute("backup", [
  {
    id: "backup",
    run: async () => {
      const { backupDue, runBackup } = await import("./backup");
      if (!backupDue()) return;
      const r = await runBackup();
      if (!r.ok) console.warn(`[backup${await accountTag()}] ${r.message}`);
    },
  },
]);
