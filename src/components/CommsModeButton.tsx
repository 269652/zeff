"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setCommsModeAction } from "@/app/actions/comms-mode";
import { toast } from "./Toaster";
import { useT } from "./I18nProvider";

/**
 * The header's small circle: communications mode on (filled, green) or off (hollow). While it is on this computer doesn't go to sleep by
 * itself (lib/keep-awake.ts) — Teams, mail, the automation Chrome and the syncs keep running. One for the whole computer.
 */
export function CommsModeButton({ on: initial }: { on: boolean }) {
  const t = useT();
  const router = useRouter();
  const [on, setOn] = useState(initial);
  const [pending, start] = useTransition();
  const toggle = () => {
    const next = !on;
    setOn(next);
    start(async () => {
      const r = await setCommsModeAction(next).catch(() => ({ ok: false as const, error: t("Didn't work.") }));
      if (!r.ok) {
        setOn(!next);
        toast(r.error, { tone: "error" });
        return;
      }
      setOn(r.on);
      toast(r.message);
      router.refresh();
    });
  };
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={t("Communications mode")}
      title={on ? t("Communications mode is on: this computer stays awake (Teams, mail and the syncs keep running). Click to turn it off.") : t("Communications mode is off: this computer may go to sleep. Click to keep it awake.")}
      disabled={pending}
      onClick={toggle}
      className="inline-flex h-9 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition hover:bg-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 disabled:cursor-wait dark:hover:bg-zinc-800"
    >
      <span className={`block size-3 rounded-full border-2 transition ${on ? "border-emerald-500 bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.2)]" : "border-zinc-400 bg-transparent dark:border-zinc-500"}`} aria-hidden />
    </button>
  );
}
