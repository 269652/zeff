"use client";

import { Suspense, useEffect } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { usePagePathname } from "@/lib/use-page-pathname";
import { MAX_VIEW_MS, routeName } from "@/lib/usage/shared";

/** A page counts as in view while it is visible and you did something in it within this time. */
const IDLE_MS = 2 * 60_000;
const TICK_MS = 5_000;
/** A page is said to be open once it was for this long. */
const OPEN_AFTER_MS = 300;

const post = (body: unknown, keepalive = false): Promise<{ id?: number | null } | null> =>
  fetch("/api/usage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive })
    .then((r) => (r.ok ? (r.json() as Promise<{ id?: number | null }>) : null))
    .catch(() => null);

/** That a page failed while it was drawn (app/error.tsx): its route, nothing of the error. */
export function reportPageFailed(pathname: string, params: Record<string, string | string[] | undefined>): void {
  void post({ failed: routeName(pathname, params).name });
}

/**
 * What Zeff notes about its use, the page's half (lib/usage, docs/usage.md): which page was opened — its route, never what it
 * showed — and how long it was in view (visible, and something done in it in the last two minutes). When the switch is off the
 * server keeps nothing of it (it answers no id, and the page stops saying how long).
 */
function Beacon() {
  const path = usePagePathname();
  const params = useParams();
  const query = useSearchParams();
  const { name, ref, slug = "" } = routeName(path, params ?? {}, query ?? undefined);
  useEffect(() => {
    let id: number | null = null;
    let seen = 0;
    let said = 0;
    let last = performance.now();
    let active = performance.now();
    // (said a moment after it opened: a page passed through on the way to another isn't a use — nor is the first of the two
    // mounts React makes of every component while developing)
    let opened: Promise<void> | null = null;
    const open = window.setTimeout(() => {
      opened = post({ name, ref, ...(slug ? { slug } : {}) }).then((r) => {
        id = typeof r?.id === "number" ? r.id : null;
      });
    }, OPEN_AFTER_MS);
    const touch = () => {
      active = performance.now();
    };
    // (the time since the last look counts when the page is visible and was used lately)
    const count = () => {
      const now = performance.now();
      if (document.visibilityState === "visible" && now - active < IDLE_MS) seen = Math.min(MAX_VIEW_MS, seen + (now - last));
      last = now;
    };
    const say = (keepalive = false) => {
      count();
      if (id === null || seen - said < 1000) return;
      said = seen;
      void post({ seen: id, ms: Math.round(seen) }, keepalive);
    };
    // (a page open for long says so once a minute — a browser closed without a word loses no more than that)
    const tick = window.setInterval(() => {
      count();
      if (seen - said >= 60_000) say();
    }, TICK_MS);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") return say(true);
      last = performance.now();
      touch();
    };
    const onLeave = () => say(true);
    const events = ["pointerdown", "keydown", "wheel", "pointermove"] as const;
    for (const e of events) window.addEventListener(e, touch, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onLeave);
    return () => {
      window.clearTimeout(open);
      window.clearInterval(tick);
      for (const e of events) window.removeEventListener(e, touch);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onLeave);
      // (left for another page of Zeff: said once the opening was answered)
      count();
      const total = Math.round(seen);
      void opened?.then(() => {
        if (id !== null && total - said >= 1000) void post({ seen: id, ms: total }, true);
      });
    };
  }, [name, ref, slug]);
  return null;
}

/** (useSearchParams needs a Suspense boundary of its own: it must never hold back the page.) */
export function UsageBeacon() {
  return (
    <Suspense fallback={null}>
      <Beacon />
    </Suspense>
  );
}
