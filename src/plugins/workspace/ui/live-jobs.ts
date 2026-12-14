"use client";

import { useEffect } from "react";
import { onLiveChange } from "@/lib/live-events";

/**
 * Keeps a view of agent jobs current without a reload: read again as soon as Zeff announces a change, and every few seconds
 * besides (a worker that only ends its turn announces nothing — reading is what moves its card on). Not in a hidden tab; read
 * at once when you come back.
 */
export function useLiveJobs(reload: () => unknown, on = true): void {
  useEffect(() => {
    if (!on) return;
    let soon: ReturnType<typeof setTimeout> | null = null;
    const read = () => {
      soon = null;
      if (document.visibilityState !== "hidden") void reload();
    };
    const off = onLiveChange((topic) => {
      if (["workspace", "work", "todos"].includes(topic) && !soon) soon = setTimeout(read, 500);
    });
    document.addEventListener("visibilitychange", read);
    const every = setInterval(read, 8000);
    return () => {
      if (soon) clearTimeout(soon);
      clearInterval(every);
      document.removeEventListener("visibilitychange", read);
      off();
    };
  }, [reload, on]);
}
