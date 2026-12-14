"use client";

import { useRouter } from "next/navigation";
import { usePagePathname } from "@/lib/use-page-pathname";
import { useEffect } from "react";
import { topicsFor } from "./live-topics";
import { onLiveChange } from "@/lib/live-events";

/**
 * Follows Zeff's changes (/api/events) and refreshes the page when a run starts or ends or a
 * todo changes — also when an agent did it through the MCP. Only on the pages that show them.
 * A burst of changes is one refresh, and refreshes are at least {@link MIN_GAP} apart: a worker that
 * changes things all the time (a run streaming) must not make the page render again and again — each
 * refresh renders the whole page on the server. In a tab nobody looks at, the refresh waits until it is shown.
 */
const MIN_GAP = 3000;

export function LiveRefresh() {
  const router = useRouter();
  const path = usePagePathname();
  const topics = topicsFor(path).join(",");
  useEffect(() => {
    if (!topics) return;
    const wanted = new Set(topics.split(","));
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = 0;
    let stale = false;
    const refresh = () => {
      timer = null;
      if (document.visibilityState === "hidden") {
        stale = true; // when the tab is shown again
        return;
      }
      stale = false;
      last = Date.now();
      router.refresh();
    };
    const schedule = () => {
      if (timer) return; // one is already waiting: it covers this change too
      timer = setTimeout(refresh, Math.max(400, last + MIN_GAP - Date.now()));
    };
    const shown = () => {
      if (document.visibilityState === "visible" && stale) schedule();
    };
    const off = onLiveChange((topic) => {
      if (wanted.has(topic)) schedule();
    });
    document.addEventListener("visibilitychange", shown);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
      off();
    };
  }, [topics, router]);
  return null;
}
