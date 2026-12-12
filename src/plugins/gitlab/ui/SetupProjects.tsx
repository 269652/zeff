"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import type { GitlabProject } from "@/lib/gitlab/reply";
import { addGitlabProjectAction, openGitlabSignInAction, saveGitlabAddressAction, searchGitlabProjectsAction } from "../setup-actions";
import type { GitlabSetupState } from "../setup";

type Status = { state: "busy" | "ok" | "failed"; text: string };

/**
 * The setup's "GitLab projects" step: your GitLab's address and the sign-in there, then the projects your team works on — each cloned
 * into a folder next to Zeff and added to Repos with the Jira board whose tickets go to it, which is where the agents do a ticket's work.
 */
export function SetupProjects({ state }: { state: GitlabSetupState }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [base, setBase] = useState(state.base);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<GitlabProject[] | null>(null);
  const [ticked, setTicked] = useState<Map<string, GitlabProject>>(new Map());
  const only = state.boards.length === 1 ? state.boards[0].id : null;
  const [boardOf, setBoardOf] = useState<Record<string, number | null>>({});
  const [folder, setFolder] = useState(state.folder);
  const [status, setStatus] = useState<Record<string, Status>>({});
  const saved = state.from === "account" || state.from === "default";
  const inRepos = new Set(state.repos.filter((r) => r.ok && r.project).map((r) => r.project!));

  const say = (r: { ok: boolean; message?: string; error?: string }) => toast(r.ok ? (r.message ?? t("Done.")) : (r.error ?? t("Didn't work.")), { tone: r.ok ? "ok" : "error", ms: 9000 });
  const search = (text: string) =>
    start(async () => {
      const r = await searchGitlabProjectsAction(text);
      if (!r.ok) return say(r);
      setHits(r.projects ?? []);
    });
  const toggle = (p: GitlabProject) =>
    setTicked((m) => {
      const n = new Map(m);
      if (n.has(p.path)) n.delete(p.path);
      else n.set(p.path, p);
      return n;
    });
  const cloneAll = () =>
    start(async () => {
      for (const p of ticked.values()) {
        setStatus((s) => ({ ...s, [p.path]: { state: "busy", text: t("cloning …") } }));
        const board = p.path in boardOf ? boardOf[p.path] : only;
        const r = await addGitlabProjectAction({ project: p.path, ssh: p.ssh, http: p.http, board, folder });
        setStatus((s) => ({ ...s, [p.path]: r.ok ? { state: "ok", text: r.message ?? "" } : { state: "failed", text: r.error ?? t("Didn't work.") } }));
      }
      router.refresh();
    });
  const fromNote: Record<GitlabSetupState["from"], string> = {
    account: t("This account's."),
    "env-file": t("From the .env file — save it to use it."),
    env: t("From Zeff's environment — save it to use it."),
    example: t("The example from .env.example — change it to yours, then save it."),
    default: t("GitLab.com — change it if your company has its own GitLab."),
  };

  return (
    <div className="space-y-4">
      <section className="card space-y-3 p-4">
        <h3 className="font-semibold">{t("Your GitLab")}</h3>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await saveGitlabAddressAction(base);
              say(r);
              if (r.ok) router.refresh();
            });
          }}
        >
          <input className="input min-w-0 flex-1" value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://git.example.com" aria-label={t("GitLab's address")} />
          <button type="submit" className="btn btn-sm" disabled={pending}>
            {t("Save the address")}
          </button>
        </form>
        <p className="text-xs text-zinc-500">{fromNote[state.from]}</p>
        {state.api ? (
          <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("Zeff reaches GitLab with a token (GitLab page) — no sign-in needed here.")}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-600 dark:text-zinc-300">
            <span>{t("Zeff reads GitLab in its own browser window: sign in there once, with your company login.")}</span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={pending || !saved}
              onClick={() =>
                start(async () => {
                  say(await openGitlabSignInAction());
                })
              }
            >
              {t("Open GitLab to sign in")}
            </button>
          </div>
        )}
      </section>

      <section className="card space-y-3 p-4">
        <h3 className="font-semibold">{t("Your projects")}</h3>
        {!saved ? (
          <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("Save GitLab's address first — then your projects are listed here.")}</p>
        ) : (
          <>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                search(q);
              }}
            >
              <input className="input min-w-0 flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("A part of the project's name — empty: the ones you worked on last")} aria-label={t("Project name")} />
              <button type="submit" className="btn btn-sm" disabled={pending} aria-busy={pending || undefined}>
                {hits ? t("Search") : t("List my projects")}
              </button>
            </form>
            {hits && (
              <ul className="max-h-[24rem] divide-y divide-zinc-100 overflow-y-auto rounded border border-zinc-100 dark:divide-zinc-800 dark:border-zinc-800">
                {hits.length === 0 && <li className="px-4 py-3 text-sm text-zinc-500">{t("No project with that name.")}</li>}
                {hits.map((p) => (
                  <li key={p.path} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <input type="checkbox" checked={ticked.has(p.path)} onChange={() => toggle(p)} disabled={inRepos.has(p.path)} />
                      <span className="min-w-0 truncate">
                        {p.name}
                        <span className="ml-2 text-xs text-zinc-400">{p.path}</span>
                      </span>
                    </label>
                    {inRepos.has(p.path) && <span className="text-xs text-emerald-600">✓ {t("in Repos")}</span>}
                    {ticked.has(p.path) && state.boards.length > 0 && (
                      <select
                        className="input w-auto py-1 text-xs"
                        aria-label={t("Its Jira board")}
                        value={String((p.path in boardOf ? boardOf[p.path] : only) ?? "")}
                        onChange={(e) => setBoardOf((m) => ({ ...m, [p.path]: e.target.value ? Number(e.target.value) : null }))}
                      >
                        <option value="">{t("— no Jira board —")}</option>
                        {state.boards.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {status[p.path] && (
                      <span className={`w-full text-xs ${status[p.path].state === "failed" ? "text-red-600" : status[p.path].state === "ok" ? "text-emerald-600" : "text-zinc-500"}`}>
                        {status[p.path].state === "ok" ? "✓ " : status[p.path].state === "failed" ? "✗ " : ""}
                        {status[p.path].text}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {ticked.size > 0 && (
              <div className="space-y-2">
                <label className="block text-sm">
                  <span className="text-zinc-600 dark:text-zinc-300">{t("Cloned into (each project in a folder of its name; one there already is used as it is)")}</span>
                  <input className="input mt-1 w-full" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label={t("Folder")} />
                </label>
                {state.boards.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-400">{t("No Jira board followed yet — the agents then find a ticket's repo only by its merge requests. Follow your boards in the step before.")}</p>}
                <button type="button" className="btn btn-primary btn-sm" disabled={pending || !folder.trim()} aria-busy={pending || undefined} onClick={cloneAll}>
                  {ticked.size === 1 ? t("Clone 1 project") : t("Clone {n} projects", { n: ticked.size })}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {state.repos.length > 0 && (
        <p className="text-sm text-zinc-600 dark:text-zinc-300">
          {t("In Repos now:")}{" "}
          {state.repos.map((r, i) => (
            <span key={r.id}>
              {i > 0 && ", "}
              {r.name}
              {r.boards.length > 0 && <span className="text-zinc-400"> ({r.boards.map((id) => state.boards.find((b) => b.id === id)?.name ?? `#${id}`).join(", ")})</span>}
              {!r.ok && <span className="text-red-600"> {t("(folder missing)")}</span>}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
