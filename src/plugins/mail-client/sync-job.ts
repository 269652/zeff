import { syncJobs } from "@/lib/plugin-kit/sync-jobs";
import { getMailSettings } from "@/lib/mail/store";
import { isInstalled, onlyThroughPort } from "@/plugins/state";

/**
 * The mailboxes' shared step (Outlook, Gmail, IMAP): run here (direct); none left for it when each is read by its port's flow — this plugin's sync job (lib/plugin-kit/sync-jobs.ts): the clock runs it when due (os/scheduler.ts), while its step is
 * available. Loaded by its server.ts.
 */
syncJobs.contribute("mail-client", [
  {
    name: "mail",
    order: 120,
    direct: true,
    settings: () => (["outlook-mail", "gmail", "imap-mail"].some((p) => isInstalled(p as never) && !onlyThroughPort(p as never)) ? getMailSettings() : { syncMinutes: 0, lastSyncAt: null }),
    run: async () => (await import("@/lib/mail/sync")).syncMail({ background: true }),
  },
]);
