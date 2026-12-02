"use server";

import { run } from "@/lib/action-result";

/** Privacy → What Zeff notes about its use: the switch (lib/usage). Off: nothing more is noted; what was noted stays until you delete it. */
export async function setUsageRecordingAction(on: boolean) {
  return run(async () => {
    (await import("@/lib/usage")).setRecording(on === true);
    return {};
  });
}

/** Privacy → What Zeff notes about its use → Delete: everything noted in this account, gone. */
export async function clearUsageAction() {
  return run(async () => {
    (await import("@/lib/usage")).clearUsage();
    return {};
  });
}
