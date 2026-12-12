"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { pollWhileVisible } from "@/lib/poll-visible";

/**
 * While workers run (or wait), the page follows them. Their changes (a run starting or ending, todos)
 * refresh it at once (LiveRefresh); this is the fallback for the rest — every 15 s, not every 3: each
 * refresh renders the whole page on the server.
 */
export function WorkFollow({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    // (only in the tab in view — and at once when it comes back into view)
    return pollWhileVisible(() => router.refresh(), 15000);
  }, [active, router]);
  return null;
}
