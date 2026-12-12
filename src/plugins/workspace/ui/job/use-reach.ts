"use client";

import { useCallback, useEffect, useState } from "react";

export type Reach = { ok: boolean; host: string | null; error?: string };

/**
 * Whether a place Zeff needs answers (GitLab behind the VPN): asked when the box shows, and again by itself every few seconds while it
 * doesn't — nobody has to click to get the buttons back. `read(again)`: null — no answer at all.
 */
export function useReach(read: (again: boolean) => Promise<Reach | null>, enabled = true) {
  const [reach, setReach] = useState<Reach | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = useCallback(
    async (again = false) => {
      setAsking(true);
      const r = await read(again).catch(() => null);
      setAsking(false);
      setReach(r ?? { ok: false, host: null, error: "no answer" });
    },
    [read],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the place is asked when the box shows (a network call: not with the page)
    if (enabled) void ask();
  }, [enabled, ask]);
  const down = enabled && !!reach && !reach.ok;
  useEffect(() => {
    if (!down) return;
    const every = setInterval(() => void ask(true), 8000);
    return () => clearInterval(every);
  }, [down, ask]);
  return { reach, asking, down, pending: enabled && asking && !reach, ask };
}
