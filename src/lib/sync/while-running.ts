import { automationUp } from "@/kernel/connections/chrome";
import { startSync } from "./registry";
import type { SyncKey } from "./shared";

/** A step through the sync menu's registry — only while the automation Chrome runs (nothing is started for it): a plugin's sync job. */
export const whileChromeRuns = (key: SyncKey) => async (): Promise<{ ok: boolean; message: string }> =>
  (await automationUp(undefined, 2000)) ? startSync(key) : { ok: true, message: "the automation Chrome isn't running — later" };
