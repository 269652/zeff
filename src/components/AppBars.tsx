"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { Bar } from "@/os/bars";
import { useT } from "./I18nProvider";

// (the view language's engine only when a plugin brings a strip)
const PageBlock = dynamic(() => import("@/plugins/workspace/ui/page-block").then((m) => m.PageBlock), { ssr: false, loading: () => null });

const closedKey = (b: Bar) => `zeff.bar.closed:${b.plugin}.${b.id}`;
const DAY = 864e5;

/**
 * The plugins' strips under the header (manifest bars, os/bars.ts): each a block drawn with the address you are at (param path), drawn
 * again when you go elsewhere. × closes one for a day (in this browser).
 */
export function AppBars({ bars }: { bars: Bar[] }) {
  const path = usePathname() ?? "/";
  const [closed, setClosed] = useState<Record<string, number>>({});
  useEffect(() => {
    const now = Date.now();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- what was closed is read from this browser once it is there
    setClosed(Object.fromEntries(bars.map((b) => [closedKey(b), Number(localStorage.getItem(closedKey(b)) ?? 0)]).filter(([, at]) => now - Number(at) < DAY)));
  }, [bars]);
  const open = bars.filter((b) => !closed[closedKey(b)]);
  if (!open.length) return null;
  return (
    <>
      {open.map((b) => (
        <BarStrip key={`${b.plugin}.${b.id}`} bar={b} path={path} onClose={() => {
          localStorage.setItem(closedKey(b), String(Date.now()));
          setClosed((c) => ({ ...c, [closedKey(b)]: Date.now() }));
        }} />
      ))}
    </>
  );
}

function BarStrip({ bar, path, onClose }: { bar: Bar; path: string; onClose: () => void }) {
  const t = useT();
  return (
    <div className="flex items-center gap-2 border-b border-zinc-200 bg-zinc-50/80 px-3 py-1 text-xs dark:border-zinc-800 dark:bg-zinc-900/60" role="region" aria-label={t("Quick steps")}>
      <div className="min-w-0 flex-1 overflow-x-auto">
        <PageBlock key={path} block={bar.block} params={{ path }} pageId={0} />
      </div>
      <button type="button" className="shrink-0 rounded px-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-800" onClick={onClose} title={t("Hide for a day")} aria-label={t("Hide for a day")}>
        ×
      </button>
    </div>
  );
}
