"use client";

import { useEffect } from "react";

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
    const source = new EventSource("/api/events");
    const changed = (e: Event) => {
      if (["workspace", "work", "todos"].includes((e as MessageEvent<string>).data) && !soon) soon = setTimeout(read, 500);
    };
    source.addEventListener("change", changed);
    document.addEventListener("visibilitychange", read);
    const every = setInterval(read, 8000);
    return () => {
      if (soon) clearTimeout(soon);
      clearInterval(every);
      document.removeEventListener("visibilitychange", read);
      source.close();
    };
  }, [reload, on]);
}
