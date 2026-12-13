"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { HeaderItem } from "@/os/header-items";
import dynamic from "next/dynamic";
import { useDismiss } from "@/components/useDismiss";
import { useT } from "./I18nProvider";

/**
 * The plugins' buttons in the header (manifest headerItems, os/header-items.ts): an emoji each, its block opening under it — drawn by
 * the view language as anywhere else, read when it opens. A red dot while its alert holds.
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

const NO_PARAMS: Record<string, string> = {};

function HeaderItemButton({ item }: { item: HeaderItem }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const [open, setOpen] = useState(false);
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
        aria-label={item.alert ? t("{label}: needs you", { label }) : label}
        title={label}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span aria-hidden>{item.icon}</span>
        {item.alert && <span className="absolute top-1 right-1 size-2 rounded-full bg-rose-500" aria-hidden />}
      </button>
      {open && (
        <div id={id} role="dialog" aria-label={label} className="absolute right-0 z-50 mt-2 flex max-h-[calc(100dvh-5rem)] w-[28rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
          <div className="min-h-0 flex-1 overflow-y-auto p-3 text-sm">
            <PageBlock block={item.block} params={NO_PARAMS} pageId={0} />
          </div>
        </div>
      )}
    </div>
  );
}
