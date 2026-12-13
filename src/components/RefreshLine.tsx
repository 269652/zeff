"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Something on the page shows its last answer while a newer one loads (a view's <data>): one thin line that runs along the header's
 * lower edge — where the page begins, not below its margin, and one for the page however many views are at it. It takes no room, so
 * nothing jumps. A view says so with useReportRefreshing; the header draws <RefreshLine/>.
 */

let count = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** While `on`: the header's line runs (until every view that said so is done). */
export function useReportRefreshing(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    count++;
    emit();
    return () => {
      count--;
      emit();
    };
  }, [on]);
}

/** The line, on the lower edge of what it stands in (the header: relative). */
export function RefreshLine() {
  const on = useSyncExternalStore(subscribe, () => count > 0, () => false);
  if (!on) return null;
  return (
    <div aria-hidden className="ws-refresh pointer-events-none absolute inset-x-0 -bottom-px z-10 h-0.5 overflow-hidden bg-indigo-500/10 print:hidden">
      <div className="ws-refresh-bar h-full w-1/3 rounded-full bg-indigo-500/60" />
    </div>
  );
}
