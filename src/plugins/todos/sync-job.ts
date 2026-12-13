import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { recapsOf, startRecap } from "@/lib/runs/recap";
import { previousWorkday } from "@/lib/runs/recap-shared";
import { getBoardSettings, latestRun } from "@/lib/runs/store";

/**
 * The Ticket-Lage run (through the AI provider) every N minutes on workdays, and the Recap of the last workday once each workday morning — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("todos", [
  {
    name: "boards",
    order: 140,
    settings: () => {
      const now = new Date();
      const workday = now.getDay() >= 1 && now.getDay() <= 5;
      const last = latestRun();
      return { syncMinutes: workday ? getBoardSettings().autoMinutes : 0, lastSyncAt: last ? `${last.startedAt.replace(" ", "T")}Z` : null };
    },
    run: async () => (await import("@/lib/runs/run")).startBoardRun(),
  },
  // (tried again an hour later if it failed)
  {
    name: "recap",
    order: 150,
    settings: () => {
      const now = new Date();
      if (now.getDay() === 0 || now.getDay() === 6) return { syncMinutes: 0, lastSyncAt: null };
      const { latest, good } = recapsOf(previousWorkday(now));
      if (good || latest?.status === "running") return { syncMinutes: 0, lastSyncAt: null };
      return { syncMinutes: 60, lastSyncAt: latest ? `${latest.startedAt.replace(" ", "T")}Z` : null };
    },
    run: async () => startRecap(previousWorkday()),
  },
]);
