"use server";

import { revalidatePath } from "next/cache";
import { t } from "@/lib/i18n/server";

/** What the RSI layer's items in the 🔔 and on the Problems page do: keep or roll back a repair on trial, switch automatic repairs, take or put away a plugin's offer. */

type Said = { ok: true; message: string; undoId?: number | null } | { ok: false; error: string };

const said = async (fn: () => Promise<Said>): Promise<Said> => {
  try {
    const r = await fn();
    revalidatePath("/", "layout");
    return r;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

/** What the plugins offer for adaptive slots (contributes.slotItems) — the views draw them (src/rsi/slots.ts). */
export async function slotItemsAction(): Promise<import("./slots").SlotItem[]> {
  try {
    return await (await import("./slots")).slotItems();
  } catch {
    return [];
  }
}

export async function keepRepairAction(problemId: number): Promise<Said> {
  return said(async () => {
    await (await import("./auto-fix")).keepRepair(Number(problemId));
    return { ok: true, message: t("The repair is kept.") };
  });
}

export async function rollBackRepairAction(problemId: number): Promise<Said> {
  return said(async () => {
    await (await import("./auto-fix")).rollBackRepair(Number(problemId), "Taken back by you.");
    return { ok: true, message: t("The repair is rolled back — the problem waits for you.") };
  });
}

/** A plugin's offer taken: its action done as your click (rsi/offers.ts) — what came of it said. */
export async function takeOfferAction(key: string): Promise<Said> {
  return said(async () => ({ ok: true, message: await (await import("./offers")).takeOffer(String(key ?? "")) }));
}

/** A plugin's offer put away ("Not now") — for this account. */
export async function dismissOfferAction(key: string): Promise<Said> {
  return said(async () => {
    (await import("./offers")).dismissOffer(String(key ?? ""));
    return { ok: true, message: "" };
  });
}

/** Automatic repairs on trial on or off (the Problems page). */
export async function setAutoFixAction(on: boolean): Promise<Said> {
  return said(async () => {
    (await import("./auto-fix")).setAutoFix(on === true);
    return { ok: true, message: on ? t("Zeff repairs what it can by itself again — on trial.") : t("Zeff no longer repairs by itself; 🩹 still does.") };
  });
}

/** The fixes kept as patches (the Problems page's Fixes tab) — the repairs from before there were patches taken in first. */
export async function patchesAction(): Promise<{ ok: true; patches: import("./patches").Patch[] } | { ok: false; error: string }> {
  try {
    return { ok: true, patches: await (await import("./patches")).listPatches() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** A fix switched off (what it changed taken back, kept to switch on again) or on again. */
export async function setPatchOnAction(id: number, on: boolean): Promise<Said> {
  return said(async () => {
    await (await import("./patches")).setPatchOn(Number(id), on === true);
    return { ok: true, message: on ? t("The fix is on again.") : t("The fix is off — what it changed is taken back until you switch it on.") };
  });
}

/** A fix removed: switched off when it is on, and forgotten. */
export async function removePatchAction(id: number): Promise<Said> {
  return said(async () => {
    await (await import("./patches")).removePatch(Number(id));
    return { ok: true, message: t("The fix is removed.") };
  });
}
