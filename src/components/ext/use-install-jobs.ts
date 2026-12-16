"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/Toaster";
import { installJobsAction, startInstallAction, type InstallJobView } from "@/lib/ext/source-actions";

/** How often a page asks while an install or update runs. */
const EVERY_MS = 1500;

/**
 * Installs and updates of plugins as a page shows them (lib/ext/install-jobs.ts): `start` begins one in the background and is answered at
 * once — several side by side, the rest of the page going on working; `running(id)` says whether one runs for a plugin (also one started on
 * another page: it stays "Working …" when you come back). `onEnded` hears how one started here went, once.
 */
export function useInstallJobs(onEnded: (job: InstallJobView) => void) {
  const [jobs, setJobs] = useState<InstallJobView[]>([]);
  // (what this page started: plugin → its start — told when it ended)
  const mine = useRef(new Map<string, number>());
  const told = useRef(onEnded);
  useEffect(() => {
    told.current = onEnded;
  }, [onEnded]);

  const look = useCallback(async () => {
    const r = await installJobsAction().catch(() => null);
    if (!r?.ok) return;
    setJobs(r.jobs);
    for (const j of r.jobs)
      if (!j.running && mine.current.get(j.pluginId) === j.startedAt) {
        mine.current.delete(j.pluginId);
        told.current(j);
      }
  }, []);

  // (a look when the page opens — one may run from before — and every moment while one runs)
  useEffect(() => {
    const first = setTimeout(() => void look(), 0);
    return () => clearTimeout(first);
  }, [look]);
  const anyRunning = jobs.some((j) => j.running);
  useEffect(() => {
    if (!anyRunning) return;
    const every = setInterval(() => void look(), EVERY_MS);
    return () => clearInterval(every);
  }, [anyRunning, look]);

  /** Jobs started elsewhere (Update all): followed as this page's own. */
  const follow = useCallback((started: InstallJobView[]) => {
    for (const j of started) mine.current.set(j.pluginId, j.startedAt);
    setJobs((js) => [...js.filter((x) => !started.some((s) => s.pluginId === x.pluginId)), ...started]);
  }, []);

  const start = useCallback(
    async (sourceId: string, pluginId: string) => {
      // (shown at once as running — before the server's answer)
      setJobs((js) => [...js.filter((x) => x.pluginId !== pluginId), { pluginId, sourceId, startedAt: 0, running: true, ok: false, message: "", conflicts: [] }]);
      const r = await startInstallAction(sourceId, pluginId).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
      if (!r.ok) {
        setJobs((js) => js.filter((x) => x.pluginId !== pluginId));
        return void toast(r.error, { tone: "error", ms: 12000 });
      }
      follow([r.job]);
    },
    [follow],
  );

  const runningIds = useMemo(() => new Set(jobs.filter((j) => j.running).map((j) => j.pluginId)), [jobs]);
  const running = useCallback((pluginId: string) => runningIds.has(pluginId), [runningIds]);
  return { start, running, runningIds, follow };
}
