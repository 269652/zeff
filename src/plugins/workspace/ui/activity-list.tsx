"use client";

import { useState } from "react";
import { useT } from "@/components/I18nProvider";
import { useFollowEnd } from "@/lib/use-follow-end";
import type { ActivityStep } from "../worker-activity";

/** A shell command lightly coloured: strings, flags, variables, keywords and the command itself — enough to read it at a glance. */
function Shell({ code }: { code: string }) {
  const parts: React.ReactNode[] = [];
  const re = /('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`)|(\s--?[\w-]+)|(\$[\w:.]+)|\b(if|else|then|fi|for|foreach|in|do|done|function|return|const|let|await|async|new|throw|try|catch|import|from|export)\b|(^|[;|&]\s*)([\w.-]+(?:-[A-Z]\w+)?)/gm;
  let at = 0;
  let k = 0;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (m.index > at) parts.push(code.slice(at, m.index));
    if (m[1]) parts.push(<span key={k++} className="text-emerald-600 dark:text-emerald-400">{m[1]}</span>);
    else if (m[2]) parts.push(<span key={k++} className="text-violet-600 dark:text-violet-400">{m[2]}</span>);
    else if (m[3]) parts.push(<span key={k++} className="text-sky-600 dark:text-sky-400">{m[3]}</span>);
    else if (m[4]) parts.push(<span key={k++} className="text-rose-600 dark:text-rose-400">{m[4]}</span>);
    else {
      parts.push(m[5]);
      parts.push(<span key={k++} className="font-semibold text-amber-700 dark:text-amber-300">{m[6]}</span>);
    }
    at = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  if (at < code.length) parts.push(code.slice(at));
  return <>{parts}</>;
}

/** A worker's steps on a job's card: commands as code, files read and edited, tools, its thoughts and what it said — newest last. */
export function ActivityList({ steps, live }: { steps: ActivityStep[]; /** The worker is at work: the newest command without output is still running. */ live?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  // (the commands whose output you opened; the newest running one shows its output as it arrives)
  const [shown, setShown] = useState<number[]>([]);
  // (the newest step in sight as they come, like a tailed log — unless you scrolled up to read)
  const { attach, onScroll } = useFollowEnd<HTMLOListElement>();
  if (!steps.length) return <div className="text-xs text-zinc-500">{t("Nothing yet …")}</div>;
  const fail = <span className="ml-1 shrink-0 text-rose-600 dark:text-rose-400" title={t("failed")}>✗</span>;
  return (
    <ol ref={attach} onScroll={onScroll} className="max-h-72 space-y-1 overflow-auto pr-0.5 text-xs" onClick={(e) => e.stopPropagation()}>
      {steps.map((s, i) => {
        switch (s.kind) {
          case "shell": {
            const long = s.code.includes("\n") || s.code.length > 90;
            return (
              <li key={i} className="min-w-0">
                <div className="flex items-center gap-1 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                  <span aria-hidden className="text-zinc-400">●</span> Shell {s.failed && fail}
                </div>
                <pre
                  className={`mt-0.5 cursor-pointer overflow-hidden rounded bg-zinc-900/[0.04] px-1.5 py-1 font-mono text-[11px] leading-snug whitespace-pre-wrap text-zinc-800 ring-1 ring-zinc-900/10 [overflow-wrap:anywhere] dark:bg-black/40 dark:text-zinc-200 dark:ring-white/10 ${open === i ? "" : "line-clamp-3"}`}
                  title={long ? (open === i ? t("Shorter") : t("The whole command")) : undefined}
                  onClick={() => long && setOpen((v) => (v === i ? null : i))}
                >
                  <Shell code={s.code} />
                </pre>
                {s.output ? (
                  <div className="mt-0.5">
                    <button type="button" className="cursor-pointer text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200" aria-expanded={shown.includes(i)} onClick={() => setShown((v) => (v.includes(i) ? v.filter((x) => x !== i) : [...v, i]))}>
                      {shown.includes(i) ? "▾" : "▸"} {t("Output")} · {t("{n} lines", { n: s.output.split("\n").length })}
                    </button>
                    {shown.includes(i) && <pre className="mt-0.5 max-h-48 overflow-auto rounded bg-zinc-900/[0.04] px-1.5 py-1 font-mono text-[11px] leading-snug whitespace-pre-wrap text-zinc-700 ring-1 ring-zinc-900/10 [overflow-wrap:anywhere] dark:bg-black/40 dark:text-zinc-300 dark:ring-white/10">{s.output}</pre>}
                  </div>
                ) : live && i === steps.length - 1 ? (
                  <div className="mt-0.5 text-[11px] text-zinc-500">⏳ {t("running — its output shows when it has finished")}</div>
                ) : null}
              </li>
            );
          }
          case "file":
            return (
              <li key={i} className="flex min-w-0 items-baseline gap-1">
                <span aria-hidden className="shrink-0 text-zinc-400">●</span>
                <span className="shrink-0 font-semibold">{t(s.verb)}</span>
                <code className="min-w-0 truncate font-mono text-[11px] text-zinc-600 dark:text-zinc-400" title={s.target}>
                  {s.target}
                </code>
                {s.failed && fail}
              </li>
            );
          case "tool":
            return (
              <li key={i} className="flex min-w-0 items-baseline gap-1">
                <span aria-hidden className="shrink-0 text-zinc-400">●</span>
                <span className="shrink-0 font-semibold">{s.name}</span>
                {s.detail && <span className="min-w-0 truncate text-zinc-500">{s.detail}</span>}
                {s.failed && fail}
              </li>
            );
          case "thought":
            return (
              <li key={i} className={`cursor-pointer text-zinc-500 italic [overflow-wrap:anywhere] dark:text-zinc-400 ${open === i ? "" : "line-clamp-3"}`} onClick={() => setOpen((v) => (v === i ? null : i))}>
                ✻ {s.text}
              </li>
            );
          case "said":
            return (
              <li key={i} className={`cursor-pointer text-zinc-800 [overflow-wrap:anywhere] dark:text-zinc-200 ${open === i ? "" : "line-clamp-4"}`} onClick={() => setOpen((v) => (v === i ? null : i))}>
                {s.text}
              </li>
            );
          default:
            return (
              <li key={i} className="truncate text-[11px] text-zinc-500" title={s.text}>
                {s.text}
              </li>
            );
        }
      })}
    </ol>
  );
}
