"use client";

import { useState } from "react";
import { useT } from "@/components/I18nProvider";
import type { ComposerItem, DbComposer } from "../db-toggles";

type Drag = { preset: string } | { from: number };

/**
 * A form field put together by dragging (db-toggles.ts DbComposer): the presets on the left — dragged (or clicked) into a slot that takes
 * them —, the slots on the right with their items in order (dragged to reorder, × to take out, opened to change their fields).
 * A slot with room for one: a preset dropped on it replaces what is there.
 */
export function Composer({ spec, value, onChange }: { spec: DbComposer; value: string; onChange: (v: string) => void }) {
  const t = useT();
  const items = parse(value);
  const [open, setOpen] = useState<number | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const set = (next: ComposerItem[]) => onChange(JSON.stringify(next));
  const presetOf = (id: string) => spec.presets.find((p) => p.id === id);
  const slotOf = (id: string) => spec.slots.find((s) => s.id === id);

  /** A preset put into its slot, before the item at `before` (none: at the end) — a slot for one: in place of the one there. */
  const add = (presetId: string, before?: number) => {
    const p = presetOf(presetId);
    if (!p) return;
    const item: ComposerItem = { slot: p.slot, preset: p.id, values: { ...p.values } };
    const slot = slotOf(p.slot);
    if (slot?.max === 1) {
      const at = items.findIndex((x) => x.slot === p.slot);
      if (at >= 0) return set(items.map((x, i) => (i === at ? item : x)));
    } else if (slot?.max && items.filter((x) => x.slot === p.slot).length >= slot.max) return;
    const next = [...items];
    next.splice(before ?? next.length, 0, item);
    set(next);
  };
  /** An item moved before another of its slot (none: to its slot's end). */
  const move = (from: number, before?: number) => {
    const it = items[from];
    if (!it || from === before) return;
    if (before !== undefined && items[before]?.slot !== it.slot) return;
    const next = items.filter((_, i) => i !== from);
    const at = before === undefined ? next.length : before > from ? before - 1 : before;
    next.splice(at, 0, it);
    set(next);
    setOpen(null);
  };
  const dropOn = (slot: string, before?: number) => {
    if (!drag) return;
    if ("preset" in drag) {
      if (presetOf(drag.preset)?.slot === slot) add(drag.preset, before);
    } else if (items[drag.from]?.slot === slot) move(drag.from, before);
    setDrag(null);
    setOver(null);
  };
  const accepts = (slot: string) => !!drag && ("preset" in drag ? presetOf(drag.preset)?.slot === slot : items[drag.from]?.slot === slot);

  return (
    <div className="grid gap-3 sm:grid-cols-[11rem_1fr]">
      <div className="space-y-2">
        {spec.slots.map((s) => {
          const list = spec.presets.filter((p) => p.slot === s.id);
          if (!list.length) return null;
          return (
            <div key={s.id}>
              <div className="mb-1 text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">{s.label}</div>
              <div className="flex flex-wrap gap-1 sm:flex-col">
                {list.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "copy";
                      e.dataTransfer.setData("text/plain", p.id);
                      setDrag({ preset: p.id });
                    }}
                    onDragEnd={() => (setDrag(null), setOver(null))}
                    onClick={() => add(p.id)}
                    title={p.hint ?? t("Drag it into the team — or click")}
                    className="flex cursor-grab items-center gap-1.5 rounded-md bg-white px-2 py-1 text-left text-xs ring-1 ring-zinc-200 hover:ring-violet-400 active:cursor-grabbing dark:bg-zinc-900 dark:ring-zinc-700"
                  >
                    <span aria-hidden>{p.icon}</span>
                    <span className="truncate">{p.label}</span>
                    <span aria-hidden className="ml-auto text-zinc-400">+</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <div className="space-y-3">
        {spec.slots.map((s) => {
          const inSlot = items.map((it, i) => ({ it, i })).filter((x) => x.it.slot === s.id);
          return (
            <div
              key={s.id}
              className={`rounded-lg p-2 ring-1 transition-colors ${accepts(s.id) ? (over === s.id ? "bg-violet-50 ring-violet-400 dark:bg-violet-950/40" : "bg-violet-50/40 ring-violet-300 dark:bg-violet-950/20 dark:ring-violet-700") : "ring-zinc-200 dark:ring-zinc-800"}`}
              onDragOver={(e) => {
                if (!accepts(s.id)) return;
                e.preventDefault();
                setOver(s.id);
              }}
              onDragLeave={() => setOver((o) => (o === s.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                dropOn(s.id);
              }}
            >
              <div className="mb-1.5 flex items-baseline gap-2">
                <span className="text-xs font-semibold">{s.label}</span>
                {s.hint && <span className="text-[11px] text-zinc-500">{s.hint}</span>}
              </div>
              {!inSlot.length && <div className="rounded border border-dashed border-zinc-300 p-2 text-center text-xs text-zinc-400 dark:border-zinc-700">{t("Drag an agent here")}</div>}
              <ol className="space-y-1.5">
                {inSlot.map(({ it, i }, n) => {
                  const p = presetOf(it.preset);
                  const title = it.values.title || p?.label || it.preset;
                  const fields = spec.fields.filter((f) => !f.slots || f.slots.includes(s.id));
                  const isOpen = open === i;
                  return (
                    <li
                      key={`${it.key ?? "new"}-${i}`}
                      draggable={!isOpen}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(i));
                        setDrag({ from: i });
                      }}
                      onDragEnd={() => (setDrag(null), setOver(null))}
                      onDragOver={(e) => {
                        if (!accepts(s.id)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        setOver(s.id);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        dropOn(s.id, i);
                      }}
                      className="rounded-md bg-white ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-700"
                    >
                      <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5 text-sm">
                        <span aria-hidden className={`text-zinc-400 ${isOpen ? "" : "cursor-grab"}`} title={t("Drag to reorder")}>
                          ⠿
                        </span>
                        {inSlot.length > 1 && <span className="text-xs text-zinc-400">{n + 1}.</span>}
                        <span aria-hidden>{p?.icon ?? "🤖"}</span>
                        <button type="button" className="min-w-0 flex-1 truncate text-left font-medium" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : i)}>
                          {title}
                          {it.values.column && <span className="ml-1.5 rounded bg-pink-100 px-1 text-[11px] font-normal text-pink-800 dark:bg-pink-950 dark:text-pink-300">{it.values.column}</span>}
                          {it.values.provider && <span className="ml-1 rounded bg-violet-100 px-1 text-[11px] font-normal text-violet-800 dark:bg-violet-950 dark:text-violet-300">{it.values.provider}</span>}
                        </button>
                        <button type="button" className="text-xs text-zinc-500 hover:underline" onClick={() => setOpen(isOpen ? null : i)}>
                          {isOpen ? t("Done") : t("Edit")}
                        </button>
                        <button
                          type="button"
                          className="rounded px-1 text-zinc-400 hover:bg-zinc-100 hover:text-rose-600 disabled:opacity-30 dark:hover:bg-zinc-800"
                          title={t("Take out of the team")}
                          aria-label={t("Take out of the team")}
                          disabled={!!s.min && inSlot.length <= s.min}
                          onClick={() => (set(items.filter((_, x) => x !== i)), setOpen(null))}
                        >
                          ×
                        </button>
                      </div>
                      {isOpen && (
                        <div className="space-y-2 border-t border-zinc-200 p-2 dark:border-zinc-700">
                          {fields.map((f) => (
                            <label key={f.name} className="block space-y-0.5 text-xs">
                              <span className="font-medium text-zinc-600 dark:text-zinc-300">{f.label}</span>
                              {f.type === "select" ? (
                                <select className="input w-full text-sm" value={it.values[f.name] ?? ""} onChange={(e) => set(items.map((x, k) => (k === i ? { ...x, values: { ...x.values, [f.name]: e.target.value } } : x)))}>
                                  {(f.options ?? []).map((o) => (
                                    <option key={o.value} value={o.value}>
                                      {o.label}
                                    </option>
                                  ))}
                                </select>
                              ) : f.type === "textarea" ? (
                                <textarea className="input min-h-32 w-full font-mono text-xs" rows={8} value={it.values[f.name] ?? ""} placeholder={f.placeholder} onChange={(e) => set(items.map((x, k) => (k === i ? { ...x, values: { ...x.values, [f.name]: e.target.value } } : x)))} />
                              ) : (
                                <input className="input w-full text-sm" value={it.values[f.name] ?? ""} placeholder={f.placeholder} onChange={(e) => set(items.map((x, k) => (k === i ? { ...x, values: { ...x.values, [f.name]: e.target.value } } : x)))} />
                              )}
                            </label>
                          ))}
                          {p && (
                            <button
                              type="button"
                              className="text-[11px] text-zinc-500 hover:underline"
                              onClick={() => set(items.map((x, k) => (k === i ? { ...x, values: { ...x.values, ...p.values, provider: x.values.provider ?? "" } } : x)))}
                            >
                              {t("Back to the preset's words")}
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function parse(v: string): ComposerItem[] {
  try {
    const a = JSON.parse(v || "[]") as unknown;
    return Array.isArray(a) ? (a as ComposerItem[]).filter((x) => x && typeof x.slot === "string" && typeof x.preset === "string").map((x) => ({ ...x, values: x.values ?? {} })) : [];
  } catch {
    return [];
  }
}
