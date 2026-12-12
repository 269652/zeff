"use client";

import { useEffect } from "react";
import { notifyChanged } from "./use-job-act";

/** While an agent works the board reads itself again every few seconds (its progress, its questions, its next column) — not while the tab is hidden. */
export function useWorkingPulse(working: boolean, everyMs = 5000): void {
  useEffect(() => {
    if (!working) return;
    const id = setInterval(() => document.visibilityState === "visible" && notifyChanged(), everyMs);
    return () => clearInterval(id);
  }, [working, everyMs]);
}
