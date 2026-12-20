"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { headerStatus, type HeaderStatus } from "@/os/header-status";
import { pollWhileVisible } from "@/lib/poll-visible";
import type { HeaderItem } from "@/os/header-items";
import dynamic from "next/dynamic";
import { useDismiss } from "@/components/useDismiss";
import { useT } from "./I18nProvider";

/**
 * The plugins' buttons in the header (manifest headerItems, os/header-items.ts): an emoji each, its block opening under it — drawn by
 * the view language as anywhere else, read when it opens, with the page you are at (param path). A red dot while its alert holds. One with a
 * status asks its flow or action with that page — when you go elsewhere and every two minutes — for another emoji, a dot, a tooltip.
 */
export function HeaderItems({ items }: { items: HeaderItem[] }) {
  return (
    <>
      {items.map((i) => (
        <HeaderItemButton key={`${i.plugin}.${i.id}`} item={i} />
      ))}
    </>
  );
}

// (the view language's engine only once a button is opened — not in every page's header)
const PageBlock = dynamic(() => import("@/plugins/workspace/ui/page-block").then((m) => m.PageBlock), { ssr: false, loading: () => <div className="h-16 animate-pulse rounded bg-zinc-100 dark:bg-zinc-900" /> });

function HeaderItemButton({ item }: { item: HeaderItem }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const path = usePathname() ?? "/";
  const status = useStatus(item, path);
  // (closed: the header asked again — a rule ticked in it takes its dot away at once)
  const close = () => {
    setOpen(false);
    router.refresh();
  };
  useDismiss(root, open, close);
  const id = `header-item-${item.plugin}-${item.id}`;
  const label = t(item.label);
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        className="relative inline-flex h-9 cursor-pointer items-center rounded-md px-2 text-base transition hover:bg-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 dark:hover:bg-zinc-800"
        aria-expanded={open}
        aria-controls={id}
        aria-label={item.alert || status?.dot ? t("{label}: needs you", { label }) : label}
        title={status?.tip ? `${label}: ${status.tip}` : label}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span aria-hidden>{status?.icon ?? item.icon}</span>
        {(item.alert || status?.dot) && <span className="absolute top-1 right-1 size-2 rounded-full bg-rose-500" aria-hidden />}
      </button>
      {open && (
        <div id={id} role="dialog" aria-label={label} className="absolute right-0 z-50 mt-2 flex max-h-[calc(100dvh-5rem)] w-[28rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
          <div className="min-h-0 flex-1 overflow-y-auto p-3 text-sm">
            <PageBlock key={path} block={item.block} params={{ path }} pageId={0} />
          </div>
        </div>
      )}
    </div>
  );
}

/** What the button's status flow or action says now about the page you are at (none: the button as declared). */
function useStatus(item: HeaderItem, path: string): HeaderStatus | null {
  const [s, setS] = useState<{ path: string; status: HeaderStatus } | null>(null);
  const flow = item.status?.flow ?? item.status?.do ?? null;
  const user = !item.status?.flow;
  useEffect(() => {
    if (!flow) return;
    let gone = false;
    const ask = async () => {
      // (the view language's flow runner only for a button that has a status — not in every page's header)
      const { runFlowShared } = await import("@/plugins/workspace/ui/view-flows");
      const r = await runFlowShared(flow, { path }, user ? { user: true } : {}).catch(() => null);
      if (!gone && r && r.ok && r.status === "done") setS({ path, status: headerStatus(r.output) });
    };
    void ask();
    const stop = pollWhileVisible(() => void ask(), 120000);
    return () => {
      gone = true;
      stop();
    };
  }, [flow, user, path]);
  return s && s.path === path ? s.status : null;
}
