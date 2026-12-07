"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { deleteRepoEnvironmentAction, findEnvLoginAction, repoEnvironmentsAction, saveRepoEnvironmentAction, useFoundLoginAction } from "../actions";
import type { LoginSearch } from "@/plugins/knowledge/env-logins";
import { WS_CHANGED } from "./ChatPanel";

/**
 * A code project's environments — test, stage, live: each its address, the HTTP basic-auth login in front of it (the password is entered
 * here and kept encrypted; it is never shown again, only that one is kept), its backend and CMS. What the agent board checks a ticket on.
 */

type Env = { id: string; kind: string; label: string; url: string; user?: string; backend?: string; cms?: string; notes?: string; hasPassword: boolean };
const KINDS = ["test", "stage", "prod", "dev", "other"] as const;

/** One environment's form: new or as kept. `onSaved` after it is kept. `rowId`: the card whose check is looked at again with it. */
export function EnvForm({ repoId, env, rowId, compact = false, logins, onSaved, onCancel }: { repoId: number; env?: Partial<Env>; rowId?: number; compact?: boolean; /** What the knowledge already found for its login (the card's check asked in the background). */ logins?: LoginSearch; onSaved?: () => void; onCancel?: () => void }) {
  const t = useT();
  const [v, setV] = useState({ kind: env?.kind ?? "test", label: env?.label ?? "", url: env?.url ?? "", user: env?.user ?? "", backend: env?.backend ?? "", cms: env?.cms ?? "", notes: env?.notes ?? "" });
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const save = async () => {
    setBusy(true);
    try {
      const r = await saveRepoEnvironmentAction(repoId, { ...(env?.id ? { id: env.id } : {}), ...v }, password, false, rowId);
      if (!r.ok) return toast(r.error, { tone: "error" });
      setPassword("");
      toast(rowId ? t("Kept for the project — checking again …") : t("Kept for the project."), { tone: "ok" });
      onSaved?.();
      window.dispatchEvent(new Event(WS_CHANGED));
    } finally {
      setBusy(false);
    }
  };
  const field = "input input-sm min-w-0";
  return (
    <span className="mt-1 flex flex-col gap-1 rounded-md bg-zinc-50 p-2 text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800">
      {!compact && (
        <span className="flex flex-wrap gap-1">
          <select className={field} value={v.kind} onChange={set("kind")} aria-label={t("Environment")}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {k === "test" ? t("Test") : k === "stage" ? t("Stage") : k === "prod" ? t("Live") : k === "dev" ? t("Dev") : t("Other")}
              </option>
            ))}
          </select>
          <input className={`${field} flex-1`} value={v.label} onChange={set("label")} placeholder={t("Name (e.g. Test server)")} aria-label={t("Name")} />
        </span>
      )}
      <input className={field} value={v.url} onChange={set("url")} placeholder="https://test.example.org" aria-label={t("Address")} />
      <span className="flex flex-wrap gap-1">
        <input className={`${field} flex-1`} value={v.user} onChange={set("user")} placeholder={t("Login user (HTTP basic auth)")} aria-label={t("Login user (HTTP basic auth)")} autoComplete="off" />
        <input className={`${field} flex-1`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={env?.hasPassword ? t("Password kept — type to change") : t("Password")} aria-label={t("Password")} autoComplete="new-password" />
      </span>
      {!compact && (
        <>
          <span className="flex flex-wrap gap-1">
            <input className={`${field} flex-1`} value={v.backend} onChange={set("backend")} placeholder={t("Backend (address)")} aria-label={t("Backend (address)")} />
            <input className={`${field} flex-1`} value={v.cms} onChange={set("cms")} placeholder={t("CMS (e.g. TYPO3)")} aria-label={t("CMS (e.g. TYPO3)")} />
          </span>
          <textarea className="input min-h-12 text-xs" value={v.notes} onChange={set("notes")} placeholder={t("Notes (what agents should know about it)")} aria-label={t("Notes")} />
        </>
      )}
      {/^https?:\/\/./.test(v.url.trim()) && <KnowledgeLogin repoId={repoId} url={v.url.trim()} envId={env?.id ?? null} rowId={rowId} initial={logins} onUsed={onSaved} />}
      <span className="flex flex-wrap gap-1">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !v.url.trim()} aria-busy={busy || undefined} onClick={() => void save()}>
          {rowId ? t("Keep and check again") : t("Keep")}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
            {t("Cancel")}
          </button>
        )}
      </span>
    </span>
  );
}

/** The project's environments, each to change or remove — and a new one. */
export function RepoEnvironments({ repoId }: { repoId: number }) {
  const t = useT();
  const [data, setData] = useState<{ repo: { id: number; name: string }; envs: Env[] } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await repoEnvironmentsAction(repoId);
    if (r.ok) setData({ repo: r.repo, envs: r.envs });
  }, [repoId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read when shown
    void load();
  }, [load]);
  if (!data) return null;
  const remove = async (id: string) => {
    const r = await deleteRepoEnvironmentAction(repoId, id);
    if (!r.ok) toast(r.error, { tone: "error" });
    void load();
  };
  return (
    <div className="space-y-1.5 text-sm">
      <p className="text-xs text-zinc-500">{t("The environments of {project} — every ticket of the project is checked on them; the agents get the test login to look at it.", { project: data.repo.name })}</p>
      {data.envs.map((e) =>
        editing === e.id ? (
          <EnvForm key={e.id} repoId={repoId} env={e} onSaved={() => (setEditing(null), void load())} onCancel={() => setEditing(null)} />
        ) : (
          <div key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md px-2 py-1 ring-1 ring-zinc-200 dark:ring-zinc-800">
            <span className="rounded bg-zinc-100 px-1.5 text-[11px] font-semibold text-zinc-600 uppercase dark:bg-zinc-800 dark:text-zinc-300">{e.kind}</span>
            <span className="font-medium">{e.label}</span>
            <a href={e.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-xs text-indigo-600 hover:underline dark:text-indigo-400">
              {e.url}
            </a>
            {e.user && <span className="text-xs text-zinc-500">🔐 {e.user}{e.hasPassword ? "" : ` — ${t("no password")}`}</span>}
            {e.cms && <span className="text-xs text-zinc-500">· {e.cms}</span>}
            <span className="flex-1" />
            <button type="button" className="btn btn-sm" onClick={() => setEditing(e.id)}>
              {t("Change")}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void remove(e.id)}>
              {t("Remove")}
            </button>
          </div>
        ),
      )}
      {editing === "new" ? (
        <EnvForm repoId={repoId} onSaved={() => (setEditing(null), void load())} onCancel={() => setEditing(null)} />
      ) : (
        <button type="button" className="btn btn-sm" onClick={() => setEditing("new")}>
          + {t("Environment")}
        </button>
      )}
    </div>
  );
}

/**
 * The login of an environment from the knowledge: what it holds for the address (any source compiled into it), each login tried against it —
 * "Use it" takes it into the project (the password goes straight into the Secrets store on the server; this page never has it).
 */
export function KnowledgeLogin({ repoId, url, envId, rowId, initial, onUsed }: { repoId: number; url: string; envId: string | null; rowId?: number; initial?: LoginSearch; onUsed?: () => void }) {
  const t = useT();
  const [search, setSearch] = useState<LoginSearch | null>(initial ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const ask = async () => {
    setBusy("search");
    try {
      const r = await findEnvLoginAction(repoId, url);
      if (!r.ok) return toast(r.error, { tone: "error" });
      setSearch(r.search);
    } finally {
      setBusy(null);
    }
  };
  const use = async (token: string) => {
    setBusy(token);
    try {
      const r = await useFoundLoginAction(token, repoId, envId, rowId);
      if (!r.ok) return toast(r.error, { tone: "error" });
      toast(rowId ? t("Login taken from the knowledge — checking again …") : t("Login taken from the knowledge."), { tone: "ok" });
      setSearch(null);
      onUsed?.();
      window.dispatchEvent(new Event(WS_CHANGED));
    } finally {
      setBusy(null);
    }
  };
  const found = search?.found ?? [];
  return (
    <span className="flex flex-col gap-1 text-xs">
      {found.map((f) => (
        <span key={f.token} className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded px-1.5 py-1 ring-1 ${f.works ? "bg-emerald-50 ring-emerald-300 dark:bg-emerald-950/40 dark:ring-emerald-800" : "bg-zinc-50 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800"}`}>
          <span aria-hidden>🔎</span>
          <span className="font-medium">{f.user}</span>
          <span className="text-zinc-500">
            {t("from")}{" "}
            {f.sourceUrl ? (
              <a href={f.sourceUrl} target="_blank" rel="noreferrer" className="hover:underline" onClick={(e) => e.stopPropagation()}>
                „{f.source}“
              </a>
            ) : (
              <>„{f.source}“</>
            )}
          </span>
          <span className={f.works ? "text-emerald-700 dark:text-emerald-400" : f.works === false ? "text-rose-700 dark:text-rose-400" : "text-zinc-500"}>{f.works ? `✓ ${t("tried — it opens the address")}` : f.works === false ? `✗ ${t("tried — it doesn't open it")}` : t("couldn't be tried")}</span>
          <span className="flex-1" />
          <button type="button" className={`btn btn-sm ${f.works ? "btn-primary" : ""}`} disabled={!!busy} aria-busy={busy === f.token || undefined} onClick={(e) => (e.stopPropagation(), void use(f.token))}>
            {t("Use it")}
          </button>
        </span>
      ))}
      {search?.note && !found.some((f) => f.works) && <span className="text-zinc-500">{search.note}</span>}
      {!found.some((f) => f.works) && (
        <span>
          <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === "search" || undefined} onClick={(e) => (e.stopPropagation(), void ask())}>
            {busy === "search" ? t("Asking the knowledge …") : search ? t("Ask the knowledge again") : `🔎 ${t("Find the login in the knowledge")}`}
          </button>
        </span>
      )}
    </span>
  );
}
