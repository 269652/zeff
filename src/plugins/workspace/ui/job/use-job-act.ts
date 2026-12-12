"use client";

import { useCallback, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { WS_CHANGED } from "../ws-events";

/** Tells the board to read itself again now (a job changed). */
export const notifyChanged = (): boolean => window.dispatchEvent(new Event(WS_CHANGED));

export type ActResult = { ok: true } | { ok: false; error: string };
/** `okText`: what the toast says — a function when it depends on the answer. Resolves to whether it worked. */
export type Act = <R extends ActResult>(fn: () => Promise<R>, okText: string | ((r: Extract<R, { ok: true }>) => string)) => Promise<boolean>;
export type JobAct = { busy: boolean; act: Act };

/**
 * What every button of a job's card does when it is clicked: busy while it runs, a toast that says how it went, the board read again.
 * A call that can't reach Zeff says so and gives the button back — it doesn't turn for good.
 */
export function useJobAct(): JobAct {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const act: Act = useCallback(
    async (fn, okText) => {
      setBusy(true);
      try {
        const r = await fn();
        if (!r.ok) {
          toast(r.error, { tone: "error" });
          return false;
        }
        toast(typeof okText === "string" ? okText : okText(r as never), { tone: "ok" });
        return true;
      } catch (e) {
        toast(e instanceof Error && e.message ? e.message : t("That didn't reach Zeff — try again."), { tone: "error" });
        return false;
      } finally {
        setBusy(false);
        notifyChanged();
      }
    },
    [t],
  );
  return { busy, act };
}
