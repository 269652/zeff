"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Markdown } from "@/components/Markdown";
import { toast } from "@/components/Toaster";
import type { JobPanel as JobPanelData } from "../../jobs";
import { testLinks } from "../../test-links";
import { latestLine } from "../../worker-activity";
import { ActivityList } from "../activity-list";
import { FixIt } from "../fix-it";
import { BODY, Notice } from "./notice";
import { postJson } from "./post-json";
import { notifyChanged } from "./use-job-act";

/**
 * A report to read and use: its Markdown (links to click), its text to select — the board's card around it isn't dragged while the
 * mouse is on it —, a command or other code copied by a click, and the whole of it by its button.
 */
function ReportText({ text }: { text: string }) {
  const t = useT();
  const copy = (value: string) =>
    void navigator.clipboard.writeText(value).then(
      () => toast(t("Copied."), { tone: "ok" }),
      () => toast(t("That didn't work."), { tone: "error" }),
    );
  const held = useRef<HTMLElement | null>(null);
  const drag = (on: boolean, from?: HTMLElement) => {
    if (!on) held.current = from?.closest<HTMLElement>('[draggable="true"]') ?? null;
    if (held.current) held.current.draggable = on;
  };
  // (closed or gone while the mouse is on it: the card is draggable again)
  useEffect(() => () => void (held.current && (held.current.draggable = true)), []);
  return (
    <div className="mt-1 cursor-text select-text" onPointerEnter={(e) => drag(false, e.currentTarget)} onPointerLeave={() => drag(true)}>
      <div className="flex justify-end">
        <button type="button" className="btn btn-sm" onClick={() => copy(text)}>
          ⧉ {t("Copy")}
        </button>
      </div>
      <div
        className="max-h-72 overflow-auto [overflow-wrap:anywhere] [&_code]:cursor-copy"
        onClick={(e) => {
          const code = (e.target as HTMLElement).closest("code, pre");
          if (code && !window.getSelection()?.toString()) copy(code.textContent ?? "");
        }}
      >
        <Markdown text={text} className="!text-xs" />
      </div>
    </div>
  );
}

/** The places to test it, taken from the how-to-test text: each link by its name, with what its line says about it — always in view. */
function TestLinks({ rowId, text, outdated }: { rowId: number; text: string; /** From before the work as it stands: grey, not green. */ outdated?: boolean }) {
  const t = useT();
  const links = testLinks(text);
  // Does each page answer now? Asked when shown, every 10 seconds while the tab is looked at, and at once when you come back to it —
  // a server that stopped turns its link red again.
  const [states, setStates] = useState<Record<string, { ok: boolean; status: number | null }>>({});
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let gone = false;
    const ask = async () => {
      if (document.visibilityState === "hidden") return;
      const r = await postJson<{ states: Record<string, { ok: boolean; status: number | null }> }>("/api/workspace/read", { what: "test-links", rowId });
      // (no answer about them: nothing stays green from before)
      if (!gone) setStates(r.ok ? r.states : {});
    };
    void ask();
    const every = setInterval(ask, 10000);
    document.addEventListener("visibilitychange", ask);
    return () => {
      gone = true;
      clearInterval(every);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [rowId, text, again]);
  if (!links.length) return null;
  const down = links.some((l) => states[l.href] && !states[l.href].ok);
  return (
    <Notice tone={outdated ? "zinc" : "emerald"} size="sm" className={`text-inherit ${outdated ? "opacity-75" : ""}`} data-test-links data-outdated={outdated || undefined}>
      <div className="mb-1 font-semibold">
        🔗 {t("Test it here")}
        {outdated && <span className="ml-1.5 font-normal text-zinc-500">· {t("outdated — from before the latest changes")}</span>}
      </div>
      <ul className="space-y-1">
        {links.map((l) => (
          <li key={l.href} className="text-xs [overflow-wrap:anywhere]">
            <div className="flex items-start gap-2">
              <a href={l.href} target="_blank" rel="noreferrer" draggable={false} className="min-w-0 font-medium text-indigo-600 underline decoration-indigo-300 hover:decoration-indigo-600 dark:text-indigo-400" title={l.href}>
                {l.label} ↗
              </a>
              <div className={`ml-auto shrink-0 text-right text-[11px] font-medium ${!states[l.href] ? "text-zinc-400" : states[l.href].ok ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400"}`} role="status" data-link-state={states[l.href] ? (states[l.href].ok ? "up" : "down") : "checking"}>
                {!states[l.href] ? t("checking …") : states[l.href].ok ? `✓ ${t("loads")}` : states[l.href].status ? `✕ ${t("answers with error {status}", { status: states[l.href].status! })}` : `✕ ${t("not reachable — is it started?")}`}
              </div>
            </div>
            {l.note && <div className="text-[11px] text-zinc-500">{l.note}</div>}
          </li>
        ))}
      </ul>
      {down && (
        <div className="mt-1.5">
          <FixIt rowId={rowId} kind="test-links" onCheck={() => setAgain((n) => n + 1)} />
        </div>
      )}
    </Notice>
  );
}

/** A team's reports on the card: each checker's (its verdict; the one at work now), why it came to you as it is, and how you test it yourself. */
/** Your notes for the checkers (how to build the environment, what an earlier run found out): in the task of each of their next rounds. */
function Notes({ rowId, saved }: { rowId: number; saved: string }) {
  const t = useT();
  const [text, setText] = useState(saved);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [kept, setKept] = useState(saved);
  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the server's notes taken over while you don't edit them
      setText(saved);
      setKept(saved);
    }
  }, [saved, open]);
  const save = async () => {
    setSaving(true);
    const r = await postJson("/api/workspace/job-move", { rowId, what: "notes", text });
    setSaving(false);
    if (!r.ok) return toast(r.error, { tone: "error" });
    setKept(text.trim());
    setOpen(false);
    toast(text.trim() ? t("Notes saved — the checkers read them in their next round.") : t("Notes removed."), { tone: "ok" });
    notifyChanged();
  };
  return (
    <div className="text-[11px]">
      <button type="button" className="cursor-pointer text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? "▾" : "▸"} ✎ {t("Notes for the checkers")}{kept ? ` · ${t("saved")}` : ""}
      </button>
      {open && (
        <div className="mt-1 space-y-1">
          <textarea className="input min-h-24 w-full font-mono text-[11px]" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("How to build the environment, what an earlier run found out, what to look at …")} />
          <div className="flex gap-1.5">
            <button type="button" className="btn btn-primary btn-sm" disabled={saving} aria-busy={saving || undefined} onClick={() => void save()}>
              {saving ? t("Saving …") : t("Save")}
            </button>
            <button type="button" className="btn btn-sm" disabled={saving} onClick={() => { setText(kept); setOpen(false); }}>
              {t("Cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function TeamReports({ rowId, team, activity, waiting }: { rowId: number; team: NonNullable<JobPanelData["team"]>; /** What the checker at work does right now, and whether it only waits. */ activity?: JobPanelData["activity"]; waiting?: string }) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  const item = (key: string, head: React.ReactNode, text: string, tone: string, steps?: JobPanelData["activity"]) => (
    <li key={key} className={`min-w-0 overflow-hidden rounded-md p-1.5 ring-1 ${tone}`}>
      <button type="button" className="flex w-full min-w-0 items-center gap-1 text-left text-xs font-semibold" aria-expanded={open === key} onClick={() => setOpen((v) => (v === key ? null : key))}>
        <span aria-hidden>{open === key ? "▾" : "▸"}</span>
        {head}
      </button>
      {open === key && !!steps?.length && (
        <div className="mt-1.5 rounded bg-white/70 p-1.5 dark:bg-zinc-900/60">
          <ActivityList steps={steps} live />
        </div>
      )}
      {open === key && (text || !steps?.length) && <ReportText text={text || t("Nothing yet …")} />}
    </li>
  );
  return (
    <div className="space-y-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {team.note && (
        <Notice tone="amber" size="sm" className={BODY.amber}>
          ⚠ {team.note}
        </Notice>
      )}
      {team.howto && team.reports.some((r) => r.now || r.stale) && <div className="text-[11px] font-medium text-amber-700 dark:text-amber-400">⏳ {t("Being checked again — the links and test instructions may be outdated until it is done.")}</div>}
      {team.howto && <TestLinks rowId={rowId} text={team.howto} outdated={team.howtoOutdated} />}
      <ul className="space-y-1">
        {team.reports.map((r) =>
          item(
            r.name,
            <>
              <span className="shrink-0">{r.name}</span>
              {r.now && !!activity?.length && <span className="min-w-0 truncate font-normal text-indigo-700/80 dark:text-indigo-400/80">{latestLine(activity)}</span>}
              {r.now ? (
                <span className="ml-auto shrink-0 font-normal text-zinc-500">{waiting ? `⏸ ${waiting}` : r.stale ? `⏳ ${t("new report being written …")}` : t("checking …")}</span>
              ) : r.stale ? (
                <span className="ml-auto shrink-0 font-normal text-zinc-500">{t("outdated — to be checked again")}</span>
              ) : r.verdict === "pass" ? (
                <span className="ml-auto shrink-0 text-emerald-700 dark:text-emerald-400">✓ {t("approved")}</span>
              ) : r.verdict === "changes" ? (
                <span className="ml-auto shrink-0 text-rose-700 dark:text-rose-400">✗ {t("changes needed")}</span>
              ) : r.was ? (
                <span className="ml-auto shrink-0 font-normal text-zinc-500" title={t("The work changed since — not checked again.")}>
                  {r.was.verdict === "pass" ? `✓ ${t("approved")}` : `✗ ${t("changes needed")}`}
                  {r.was.at ? ` · ${new Date(r.was.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}` : ""} · {t("changed since")}
                </span>
              ) : null}
            </>,
            r.stale && r.text ? `> ⏳ ${t("Outdated: this is the report of the previous round.")}

${r.text}` : r.text,
            r.now ? "bg-indigo-50 ring-indigo-200 dark:bg-indigo-950/40 dark:ring-indigo-900" : r.stale ? "bg-zinc-50 opacity-60 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-800" : r.verdict === "changes" ? "bg-rose-50 ring-rose-200 dark:bg-rose-950/30 dark:ring-rose-900" : "bg-zinc-50 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-800",
            r.now ? activity : undefined,
          ),
        )}
      </ul>
      <Notes rowId={rowId} saved={team.notes ?? ""} />
      {!!team.rounds && <div className="text-[11px] text-zinc-500">{t("{n} round(s) sent back", { n: team.rounds })}</div>}
      {!!team.checks?.length && (
        <details className="text-[11px] text-zinc-600 dark:text-zinc-400">
          <summary className="cursor-pointer select-none">{t("Check history ({n})", { n: team.checks.length })}</summary>
          <ol className="mt-1 space-y-0.5 pl-1">
            {[...team.checks].reverse().map((c, i) => (
              <li key={`${c.at}-${i}`} className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="tabular-nums text-zinc-500">{new Date(c.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</span>
                <span className="font-medium">{c.name}</span>
                <span className={c.verdict === "pass" ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400"}>{c.verdict === "pass" ? `✓ ${t("approved")}` : `✗ ${t("changes needed")}`}</span>
                {c.commit && <code className="text-zinc-500">{c.commit.slice(0, 8)}</code>}
                {c.run && <span className="text-zinc-500">W-{c.run}</span>}
                {c.answer && <span className="text-zinc-500">{t("with your answer")}</span>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
