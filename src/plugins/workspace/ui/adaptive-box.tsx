"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useT } from "@/components/I18nProvider";
import { slotItemsAction } from "@/rsi/actions";
import type { SlotItemDef } from "../view-template";
import { clickRun, runFlowShared } from "./view-flows";

/**
 * An adaptive slot on the page (<adaptive>, docs/adaptive-slots.md): its relevant candidates ranked — your 📌 first, what you hid
 * never, then weight × what it learned (rsi.slot) — up to max, as its layout says; each says why it is there. What it shows, what you
 * use in it and what you close is noted (names only) for the RSI layer, which moves candidates up or down by its rules.
 */

export type Candidate = { id: string; weight: number; why: string; from?: string; body: ReactNode };
type SlotView = { pinned: string[]; hidden: string[]; learned: Record<string, number>; why: Record<string, string[]> };

const note = (slot: string, id: string, via: "shown" | "used" | "closed") => {
  if (typeof fetch === "undefined") return;
  void fetch("/api/usage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slot, id, via }), keepalive: true }).catch(() => undefined);
};

/** The order: pinned first (in the order pinned), then by weight × learned; hidden never. Pure (tests). */
export function rankCandidates(list: { id: string; weight: number }[], v: Pick<SlotView, "pinned" | "hidden" | "learned">): string[] {
  const score = (c: { id: string; weight: number }) => c.weight * (v.learned[c.id] ?? 1);
  const shown = list.filter((c) => !v.hidden.includes(c.id));
  const pinned = v.pinned.filter((id) => shown.some((c) => c.id === id));
  const rest = shown
    .filter((c) => !pinned.includes(c.id))
    .map((c, i) => ({ c, i }))
    .sort((a, b) => score(b.c) - score(a.c) || a.i - b.i)
    .map((x) => x.c.id);
  return [...pinned, ...rest];
}

export function AdaptiveBox({ name, layout, max, empty, title, items }: { name: string; layout: string; max: number; empty?: string; title?: string; items: Candidate[] }) {
  const t = useT();
  const [view, setView] = useState<SlotView>({ pinned: [], hidden: [], learned: {}, why: {} });
  const [round, setRound] = useState(0);
  const [open, setOpen] = useState(0);
  const [more, setMore] = useState(false);
  const [whyOf, setWhyOf] = useState("");
  useEffect(() => {
    let on = true;
    void runFlowShared("rsi.slot", { name }, { user: true }).then((r) => {
      if (on && r.ok && r.output && typeof r.output === "object") setView({ pinned: [], hidden: [], learned: {}, why: {}, ...(r.output as Partial<SlotView>) });
    });
    return () => void (on = false);
  }, [name, round]);
  const order = useMemo(() => rankCandidates(items, view), [items, view]);
  // (rotate: another one each visit — counted in this browser)
  const turn = useMemo(() => {
    if (layout !== "rotate" || typeof localStorage === "undefined") return 0;
    const k = `zeff.adaptive.${name}`;
    const n = Number(localStorage.getItem(k) ?? 0);
    localStorage.setItem(k, String(n + 1));
    return n;
  }, [layout, name]);
  const limit = layout === "one" && !more ? 1 : Math.max(1, max);
  const visible = useMemo(() => (layout === "rotate" && order.length ? [order[turn % order.length]] : order.slice(0, limit)), [layout, order, turn, limit]);
  // What is on screen a moment: noted once per visit.
  const noted = useRef(new Set<string>());
  useEffect(() => {
    const timer = setTimeout(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const now = layout === "tabs" ? visible.slice(open, open + 1) : visible;
      for (const id of now)
        if (!noted.current.has(`s:${id}`)) {
          noted.current.add(`s:${id}`);
          note(name, id, "shown");
        }
    }, 1500);
    return () => clearTimeout(timer);
  }, [visible, open, layout, name]);
  const used = (id: string) => {
    if (noted.current.has(`u:${id}`)) return;
    noted.current.add(`u:${id}`);
    note(name, id, "used");
  };
  const act = async (what: "pin" | "hide", id: string, on = true) => {
    if (what === "hide") note(name, id, "closed");
    await clickRun("do", `rsi.slot.${what}`, { name, id, on });
    setRound((n) => n + 1);
  };
  const byId = new Map(items.map((c) => [c.id, c]));
  if (!visible.length) return empty ? <p className="text-xs text-zinc-500" data-adaptive={name}>{empty}</p> : null;
  const tools = (c: Candidate) => {
    const pinned = view.pinned.includes(c.id);
    const reasons = [c.why ? t(c.why) : "", ...(view.why[c.id] ?? []), pinned ? t("📌 You pinned it.") : "", c.from ? t("Offered by {plugin}.", { plugin: c.from }) : ""].filter(Boolean);
    return (
      <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-zinc-400 opacity-60 group-hover:opacity-100">
        <button type="button" className="hover:text-zinc-700" title={t("Why here?")} aria-label={t("Why here?")} onClick={() => setWhyOf(whyOf === c.id ? "" : c.id)}>
          ⓘ
        </button>
        <button type="button" className={pinned ? "text-amber-600" : "hover:text-zinc-700"} title={pinned ? t("Unpin") : t("Pin — always first")} aria-label={pinned ? t("Unpin") : t("Pin — always first")} onClick={() => void act("pin", c.id, !pinned)}>
          📌
        </button>
        <button type="button" className="hover:text-zinc-700" title={t("Hide here")} aria-label={t("Hide here")} onClick={() => void act("hide", c.id)}>
          ✕
        </button>
        {whyOf === c.id && (
          <span className="absolute right-0 top-5 z-10 w-72 rounded-md bg-white p-2 text-xs text-zinc-700 shadow ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-200 dark:ring-zinc-700" role="note">
            {reasons.length ? reasons.map((r) => <span key={r} className="block">{r}</span>) : t("It fits here now.")}
          </span>
        )}
      </span>
    );
  };
  const card = (id: string) => {
    const c = byId.get(id)!;
    return (
      <div key={id} className="group relative" data-candidate={id} onClickCapture={() => used(id)}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">{c.body}</div>
          {tools(c)}
        </div>
      </div>
    );
  };
  return (
    <section className="space-y-2" data-adaptive={name} aria-label={title || name}>
      {title && <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">{title}</div>}
      {layout === "tabs" ? (
        <>
          <div className="flex gap-1 text-xs" role="tablist">
            {visible.map((id, i) => (
              <button key={id} type="button" role="tab" aria-selected={i === open} className={`rounded px-2 py-0.5 ${i === open ? "bg-zinc-200 dark:bg-zinc-800" : "hover:bg-zinc-100 dark:hover:bg-zinc-900"}`} onClick={() => setOpen(i)}>
                {byId.get(id)!.why ? t(byId.get(id)!.why) : id}
              </button>
            ))}
          </div>
          {card(visible[Math.min(open, visible.length - 1)])}
        </>
      ) : layout === "grid" ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">{visible.map(card)}</div>
      ) : (
        visible.map(card)
      )}
      {layout === "one" && order.length > 1 && (
        <button type="button" className="text-xs text-zinc-500 hover:underline" onClick={() => setMore(!more)}>
          {more ? t("Less") : t("{n} more", { n: order.length - 1 })}
        </button>
      )}
    </section>
  );
}

// ---- what the plugins offer for the slots, once per page (and again after a plugin changed)

let cache: SlotItemDef[] | null = null;
let loading: Promise<SlotItemDef[]> | null = null;

export function useSlotItems(): SlotItemDef[] {
  const [items, setItems] = useState<SlotItemDef[]>(cache ?? []);
  useEffect(() => {
    let on = true;
    loading ??= slotItemsAction()
      .then((x) => (cache = Array.isArray(x) ? x : []))
      .catch(() => (cache = []));
    void loading.then((x) => on && setItems(x));
    return () => void (on = false);
  }, []);
  return items;
}
