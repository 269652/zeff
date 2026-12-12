"use client";

import { useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import type { PipelineView } from "@/lib/gitlab/reply";

const RUNNING = /^(created|waiting_for_resource|preparing|pending|running|scheduled)$/;

const dot = (s: string) =>
  s === "success"
    ? "bg-emerald-500"
    : s === "failed"
      ? "bg-rose-500"
      : RUNNING.test(s)
        ? s === "running"
          ? "bg-sky-500 animate-pulse"
          : "bg-sky-300"
        : s === "canceled"
          ? "bg-zinc-500"
          : s === "manual"
            ? "bg-amber-400"
            : "bg-zinc-300 dark:bg-zinc-600";

/**
 * A merge request's pipeline, live: its stages in order with their jobs (a dot each — through, failed, running, waiting), what is done of
 * it, a link to it. While it runs (or a merge waits for its pipeline to start) it reads itself again every few seconds — from GitLab or GitHub
 * (GitHub Actions' runs as its stages). Wherever a branch is merged: the stage's test check, the job's delivery.
 */
export function PipelineProgress({ host, project, iid, initial, merged = false, head }: { host: "gitlab" | "github"; project: string; iid: number; initial?: PipelineView | null; /** Just merged: its pipeline is waited for until it shows. */ merged?: boolean; /** The newest local commit: a pipeline of another one is stale (grey), and after a push the new one is waited for. */ head?: string }) {
  const t = useT();
  const [p, setP] = useState<PipelineView | null>(initial ?? null);
  const [mrState, setMrState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // (a pipeline handed in anew — another one, or its status changed — replaces what was read)
  const initialKey = `${initial?.id ?? ""}:${initial?.status ?? ""}`;
  const [seenInitial, setSeenInitial] = useState(initialKey);
  if (seenInitial !== initialKey) {
    setSeenInitial(initialKey);
    setP(initial ?? null);
  }
  // (a pipeline of another commit than the newest: stale — after a push the new one is asked for every few seconds until it shows)
  const stale = !!head && !!p?.sha && p.sha.slice(0, 8) !== head.slice(0, 8);
  const [expectNew, setExpectNew] = useState(false);
  useEffect(() => {
    const on = () => setExpectNew(true);
    window.addEventListener("ws-pipeline-wait", on);
    return () => window.removeEventListener("ws-pipeline-wait", on);
  }, []);
  if (expectNew && !stale && p) setExpectNew(false); // (the new pipeline is here)
  const waitNew = expectNew && (stale || !p);
  const live = !p ? merged || mrState === "merged" || waitNew : RUNNING.test(p.status) || waitNew;
  // (awaited — after a merge or a push: asked more often until it shows)
  const soon = waitNew || (live && !p);
  useEffect(() => {
    let gone = false;
    let tries = 0;
    const read = async () => {
      if (document.visibilityState !== "visible") return;
      const r = (await fetch("/api/workspace/deploy-state", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ host, project, iid }) }).then((x) => x.json()).catch(() => null)) as Awaited<ReturnType<typeof import("../actions").deployStateAction>> | null;
      if (gone || !r) return;
      if (!r.ok) return setError(r.error ?? null);
      setError(null);
      setMrState(r.mr?.state ?? null);
      if (r.pipeline) setP(r.pipeline);
    };
    if (!initial) void read();
    if (!live) return () => void (gone = true);
    void (waitNew && read());
    const id = setInterval(() => {
      // (a pipeline that doesn't start: asked for ten minutes, then left to the step's own check)
      if (++tries > (soon ? 200 : 75)) return clearInterval(id);
      void read();
    }, soon ? 3000 : 8000);
    return () => {
      gone = true;
      clearInterval(id);
    };
  }, [host, project, iid, live, waitNew, soon]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p)
    return live ? (
      <span className="mt-1 flex items-center gap-1.5 text-xs text-zinc-500">
        <span className="zeff-spinner zeff-spinner-sweep inline-block size-3 rounded-full border-2 border-current border-t-transparent" />
        {t("Waiting for the pipeline to start …")}
      </span>
    ) : error ? (
      <span className="mt-1 block text-xs text-rose-600">{error}</span>
    ) : null;
  const stages: { name: string; jobs: PipelineView["jobs"] }[] = [];
  for (const j of p.jobs) {
    const s = stages.find((x) => x.name === j.stage);
    if (s) s.jobs.push(j);
    else stages.push({ name: j.stage, jobs: [j] });
  }
  const done = p.jobs.filter((j) => !RUNNING.test(j.status) && j.status !== "manual").length;
  const tone = stale ? "text-zinc-500" : p.status === "success" ? "text-emerald-700 dark:text-emerald-400" : p.status === "failed" ? "text-rose-700 dark:text-rose-400" : "text-sky-700 dark:text-sky-300";
  return (
    <span className={`mt-1 block rounded-md bg-zinc-50 px-2 py-1.5 text-xs ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800 ${stale ? "opacity-60 grayscale" : ""}`} title={stale ? t("Not the newest commit — this pipeline is stale") : undefined}>
      <span className="flex items-center gap-1.5">
        {(RUNNING.test(p.status) || waitNew) && <span className="zeff-spinner zeff-spinner-sweep inline-block size-3 rounded-full border-2 border-current border-t-transparent text-sky-600" />}
        <span className={`font-medium ${tone}`}>
          {t("Pipeline")} · {p.status === "success" ? t("through") : p.status === "failed" ? t("failed") : p.status === "running" ? t("running") : p.status === "canceled" ? t("canceled") : t("waiting")}
        </span>
        {stale && <span className="text-amber-700 dark:text-amber-400">{waitNew ? t("waiting for the new pipeline …") : t("stale — a newer commit")}</span>}
        <span className="text-zinc-500">
          {p.ref} · {t("{done} of {all} jobs", { done, all: p.jobs.length })}
        </span>
        <a href={p.url} target="_blank" rel="noreferrer" className="ml-auto text-zinc-500 underline">
          {host === "github" ? "GitHub" : "GitLab"} ↗
        </a>
      </span>
      {/* (the bar: what is done of it) */}
      <span className="mt-1 block h-1 overflow-hidden rounded bg-zinc-200 dark:bg-zinc-800">
        <span className={`block h-full ${p.status === "failed" ? "bg-rose-500" : p.status === "success" ? "bg-emerald-500" : "bg-sky-500"}`} style={{ width: `${p.jobs.length ? Math.round((done / p.jobs.length) * 100) : 0}%` }} />
      </span>
      <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
        {stages.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1" title={s.jobs.map((j) => `${j.name}: ${j.status}${j.allowFailure && j.status === "failed" ? " (allowed to fail)" : ""}`).join("\n")}>
            <span className="text-zinc-500">{s.name}</span>
            {s.jobs.map((j) => (
              <a key={j.url || j.name} href={j.url} target="_blank" rel="noreferrer" aria-label={`${j.name}: ${j.status}`} className={`inline-block size-2 rounded-full ${dot(j.status)} ${j.allowFailure && j.status === "failed" ? "opacity-50" : ""}`} />
            ))}
          </span>
        ))}
      </span>
    </span>
  );
}
