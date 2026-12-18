"use client";

import { useCallback, useEffect, useState } from "react";
import { confirmAction } from "@/components/confirm";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { EditDiff } from "@/components/work/Diff";
import { setLambdaHeldAction, undoAction, undoChangesAction } from "../actions";
import type { LambdaEmbed } from "../chat-embed";
import type { Change, ChangeSet } from "../undo-changes";

/**
 * The change card: what one action that can be undone changed — an answer of the assistant, a build — to read before you keep it. Each
 * page, view, flow and function it made or changed, what it was and what it is line by line, the code among it that is still switched
 * off with its switch, and one button that takes all of it back. Under an answer in the chat, after a view's assistant button, and in
 * a view as <changes undo="…"/>.
 */

const ICON: Record<Change["kind"], string> = { page: "📄", database: "🗂", rows: "▤", flow: "⚡", fields: "▦", routine: "⏱", form: "📝", function: "ƒ", lambda: "ƒ", block: "▣", mod: "🧩", plugin: "🔌" };

/** A function the AI wrote: what it may reach, and the switch that lets it run. */
export function HeldLambda({ name, reach, onChange }: { name: string; reach: string[]; onChange?: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [on, setOn] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 pt-0.5">
      <span className="text-amber-700 dark:text-amber-400">{on ? t("Switched on.") : t("Switched off — the AI wrote it. It runs once you switch it on.")}</span>
      {!on && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={async () => {
            if (!confirmAction(`${t("Switch on the function “{name}”?", { name })}\n\n${reach.length ? t("It may reach: {reach}", { reach: reach.join("; ") }) : t("It reaches nothing but its own files.")}`)) return;
            setBusy(true);
            const r = await setLambdaHeldAction(name, false);
            setBusy(false);
            if (!r.ok) return void toast(r.error, { tone: "error" });
            setOn(true);
            onChange?.();
          }}
        >
          {busy ? "…" : t("Switch on")}
        </button>
      )}
      <a className="text-zinc-500 hover:underline" href="/studio">
        {"</>"} {t("Look at it in the Studio")}
      </a>
    </div>
  );
}

/** A lambda the assistant wrote, under its answer. */
export function LambdaEmbedCard({ embed }: { embed: LambdaEmbed }) {
  const t = useT();
  return (
    <div className="space-y-1 rounded-lg border border-violet-200 p-2 text-xs dark:border-violet-900/60">
      <p className="font-medium">
        <span aria-hidden>ƒ</span> {embed.label || embed.name} <span className="font-normal text-zinc-400">· {embed.isNew ? t("new function") : t("function changed")}</span>
      </p>
      {embed.what && <p className="text-zinc-600 dark:text-zinc-300">{embed.what}</p>}
      <p className="text-zinc-400">{embed.reach.length ? t("It may reach: {reach}", { reach: embed.reach.join("; ") }) : t("It reaches nothing but its own files.")}</p>
      <HeldLambda name={embed.name} reach={embed.reach} />
    </div>
  );
}

function ChangeLine({ c, onChange }: { c: Change; onChange: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const how = c.how === "made" ? t("new") : c.how === "removed" ? t("removed") : t("changed");
  return (
    <li className="space-y-1">
      <div className="flex items-start gap-1.5">
        <span aria-hidden className="w-4 shrink-0 text-center">
          {ICON[c.kind]}
        </span>
        <div className="min-w-0 flex-1">
          <span className="font-medium">{c.href && c.how !== "removed" ? <a className="hover:underline" href={c.href}>{c.title}</a> : c.title}</span>{" "}
          <span className={c.how === "made" ? "text-emerald-700 dark:text-emerald-400" : c.how === "removed" ? "text-red-600 dark:text-red-400" : "text-zinc-500"}>· {how}</span>
          {c.parts.length > 0 && <span className="text-zinc-500"> — {c.parts.join(" · ")}</span>}
          {c.asks && c.asks.length > 0 && <div className="text-amber-700 dark:text-amber-400">{t("It asks to be allowed: {asks}. It has none of it until you grant it on its page.", { asks: c.asks.join("; ") })}</div>}
          {c.held && <HeldLambda name={c.held.name} reach={c.held.reach} onChange={onChange} />}
        </div>
        {c.diffs.length > 0 && (
          <button type="button" className="shrink-0 text-zinc-500 hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("Hide") : t("Show")}
          </button>
        )}
      </div>
      {open &&
        c.diffs.map((d, i) => (
          <div key={i} className="ml-5 space-y-0.5">
            {c.diffs.length > 1 && <div className="text-zinc-500">{d.label}</div>}
            <EditDiff old={d.before} new={d.after} max={300} />
          </div>
        ))}
    </li>
  );
}

export function ChangeCard({ undoId, title, undoLabel, open = true, onUndone, viewOnly = false }: { undoId: number; title?: string; /** What the button that takes it back says. */ undoLabel?: string; /** The list shown at once (else behind its heading). */ open?: boolean; onUndone?: () => void; /** Only what changed, no Undo: something else switches it (a fix's patch, the Fixes tab). */ viewOnly?: boolean }) {
  const t = useT();
  const [set, setSet] = useState<ChangeSet | null>(null);
  const [gone, setGone] = useState(false);
  const [shown, setShown] = useState(open);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await undoChangesAction(undoId);
    if (!r.ok) return setGone(true);
    setSet(r.set);
  }, [undoId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the server when the card comes up
    void load();
  }, [load]);
  if (gone) return <p className="text-xs text-zinc-500">{t("What this changed is no longer in the history (it keeps the last 40 actions of 30 days).")}</p>;
  if (!set) return <p className="text-xs text-zinc-400">…</p>;
  const n = set.changes.length + set.more;
  const undo = async () => {
    const warn = set.newerEdits ? `\n\n${t("{n} of its pages were changed again since — that goes too.", { n: set.newerEdits })}` : "";
    if (!confirmAction(`${t("Take back everything this changed?")}${warn}`)) return;
    setBusy(true);
    const r = await undoAction(undoId);
    setBusy(false);
    if (!r.ok) toast(r.error, { tone: "error", ms: 12000 });
    await load();
    onUndone?.();
  };
  return (
    <div className="space-y-1.5 rounded-lg border border-zinc-200 p-2 text-xs dark:border-zinc-700" aria-label={t("What changed")}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="font-medium hover:underline" aria-expanded={shown} onClick={() => setShown(!shown)}>
          {shown ? "▾" : "▸"} {title || t("What changed")} {!set.undone && <span className="font-normal text-zinc-500">· {n}</span>}
        </button>
        <span className="grow" />
        {viewOnly ? null : set.undone ? (
          <span className="text-zinc-500">↩ {t("undone")}</span>
        ) : set.undoable ? (
          <button type="button" className="text-zinc-600 hover:underline disabled:opacity-50 dark:text-zinc-300" disabled={busy} aria-busy={busy || undefined} onClick={() => void undo()}>
            ↩ {undoLabel || t("Undo all of it")}
          </button>
        ) : (
          <span className="text-zinc-500">{t("Too much changed to take it back in one go.")}</span>
        )}
      </div>
      {shown && (
        <>
          {set.undone ? (
            <p className="text-zinc-500">{t("All of it was taken back: the pages are as they were, what it made is in the trash.")}</p>
          ) : (
            <>
              {n === 0 && <p className="text-zinc-500">{t("Nothing was changed.")}</p>}
              <ul className="space-y-1.5">
                {set.changes.map((c, i) => (
                  <ChangeLine key={i} c={c} onChange={() => void load()} />
                ))}
              </ul>
              {set.more > 0 && <p className="text-zinc-500">{t("… and {n} more.", { n: set.more })}</p>}
            </>
          )}
        </>
      )}
    </div>
  );
}
