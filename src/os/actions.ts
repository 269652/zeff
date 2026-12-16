"use server";

import { revalidatePath } from "next/cache";
import { t } from "@/lib/i18n/server";

/** What the header's 🔔 does: grant the flows what they ask for, keep or roll back a repair on trial, switch automatic repairs, take or put away a plugin's offer. */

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

/** Every flow that waits gets what it asked for (or those named) — one undo entry. */
export async function grantAllAskedAction(pageIds?: number[]): Promise<Said> {
  return said(async () => {
    const { grantAllAsked } = await import("./flow-permissions");
    const ids = Array.isArray(pageIds) ? pageIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : undefined;
    const { granted, undoId } = await grantAllAsked(ids);
    if (!granted.length) return { ok: true, message: t("No flow waits for permissions.") };
    return { ok: true, undoId, message: granted.length === 1 ? t("“{name}” has what it asked for.", { name: granted[0].title }) : t("{n} flows have what they asked for — Undo in the history takes it back.", { n: granted.length }) };
  });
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

/** A plugin's offer taken: its action done as your click (os/offers.ts) — what came of it said. */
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
