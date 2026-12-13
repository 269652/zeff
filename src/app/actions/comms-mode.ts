"use server";

import { t } from "@/lib/i18n/server";

/** Communications mode on or off (the header's circle): this computer kept awake while it is on (lib/keep-awake.ts). */
export async function setCommsModeAction(on: boolean): Promise<{ ok: true; on: boolean; awake: boolean; message: string } | { ok: false; error: string }> {
  try {
    const { setCommsMode } = await import("@/lib/keep-awake");
    const m = setCommsMode(on === true);
    if (m.on && !m.supported) return { ok: false, error: t("This computer can't be kept awake from Zeff.") };
    return { ok: true, on: m.on, awake: m.awake, message: m.on ? t("Communications mode is on — this computer stays awake.") : t("Communications mode is off — this computer may sleep again.") };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
