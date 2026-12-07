"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { deleteEnvLoginAction, deleteRepoEnvironmentAction, findEnvLoginAction, repoAgentDocAction, repoAgentDocsAction, repoBriefingAction, repoEnvironmentsAction, repoTicketStyleAction, saveEnvBasicAuthAction, saveEnvLoginAction, saveRepoBriefingAction, saveRepoEnvironmentAction, saveRepoTicketStyleAction, useFoundLoginAction } from "../actions";
import type { LoginSearch, LoginTarget } from "@/plugins/knowledge/env-logins";
import { WS_CHANGED } from "./ChatPanel";

/**
 * A code project's environments — test, stage, live: each its address, the HTTP basic-auth login in front of it (the password is entered
 * here and kept encrypted; it is never shown again, only that one is kept), its backend and CMS. What the agent board checks a ticket on.
 */

type Login = { id: string; kind: string; label: string; url?: string; user: string; hasPassword: boolean };
type Env = { id: string; kind: string; label: string; url: string; user?: string; backend?: string; backendUser?: string; cms?: string; notes?: string; hasPassword: boolean; hasBackendPassword?: boolean; logins?: Login[] };
const LOGIN_KINDS = ["backend", "frontend", "app", "other"] as const;
const KINDS = ["test", "stage", "prod", "dev", "other"] as const;

/** One environment's form: new or as kept. `onSaved` after it is kept. `rowId`: the card whose check is looked at again with it. */
export function EnvForm({ repoId, env, rowId, compact = false, logins, onSaved, onCancel }: { repoId: number; env?: Partial<Env>; rowId?: number; compact?: boolean; /** What the knowledge already found for its login (the card's check asked in the background). */ logins?: LoginSearch; onSaved?: () => void; onCancel?: () => void }) {
  const t = useT();
  const [v, setV] = useState({ kind: env?.kind ?? "test", label: env?.label ?? "", url: env?.url ?? "", user: env?.user ?? "", backend: env?.backend ?? "", backendUser: env?.backendUser ?? "", cms: env?.cms ?? "", notes: env?.notes ?? "" });
  const [password, setPassword] = useState("");
  const [backendPassword, setBackendPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const save = async () => {
    setBusy(true);
    try {
      // (the short form asks only for the address and its login: the backend, CMS and notes kept stay as they are)
      const fields = compact ? { kind: v.kind, label: v.label, url: v.url, user: v.user } : v;
      const r = await saveRepoEnvironmentAction(repoId, { ...(env?.id ? { id: env.id } : {}), ...fields }, password, false, rowId, backendPassword);
      if (!r.ok) return toast(r.error, { tone: "error" });
      setPassword("");
      setBackendPassword("");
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
          {/^https?:\/\/./.test(v.backend.trim()) && (
            <span className="flex flex-wrap gap-1">
              <input className={`${field} flex-1`} value={v.backendUser} onChange={set("backendUser")} placeholder={t("Backend's own login user (HTTP basic auth) — empty: the one above")} aria-label={t("Backend's login user (HTTP basic auth)")} autoComplete="off" />
              <input className={`${field} flex-1`} type="password" value={backendPassword} onChange={(e) => setBackendPassword(e.target.value)} placeholder={env?.hasBackendPassword ? t("Password kept — type to change") : t("Password")} aria-label={t("Backend's password (HTTP basic auth)")} autoComplete="new-password" disabled={!v.backendUser.trim()} />
            </span>
          )}
          <textarea className="input min-h-12 text-xs" value={v.notes} onChange={set("notes")} placeholder={t("Notes (what agents should know about it)")} aria-label={t("Notes")} />
        </>
      )}
      {/^https?:\/\/./.test(v.url.trim()) && <KnowledgeLogin repoId={repoId} url={v.url.trim()} envId={env?.id ?? null} rowId={rowId} initial={logins} onUsed={onSaved} auto={!!rowId || !env?.hasPassword} />}
      {!compact && env?.id && /^https?:\/\/./.test(v.backend.trim()) && (
        <span className="flex flex-col gap-0.5">
          <span className="text-[11px] text-zinc-500">{t("The backend's login (HTTP basic auth):")}</span>
          <KnowledgeLogin repoId={repoId} url={v.backend.trim()} envId={env.id} target={{ basic: "backend" }} onUsed={onSaved} auto={!env.hasBackendPassword} />
        </span>
      )}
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
  const [loginEdit, setLoginEdit] = useState<string | null>(null);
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
            {e.backend && (
              <span className="min-w-0 truncate text-xs text-zinc-500">
                · {t("Backend")} {e.backend}
                {e.backendUser ? ` 🔐 ${e.backendUser}${e.hasBackendPassword ? "" : ` — ${t("no password")}`}` : ""}
              </span>
            )}
            {e.cms && <span className="text-xs text-zinc-500">· {e.cms}</span>}
            <span className="flex-1" />
            <button type="button" className="btn btn-sm" onClick={() => setEditing(e.id)}>
              {t("Change")}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void remove(e.id)}>
              {t("Remove")}
            </button>
            {/* (its other logins — the CMS backend's, an app's …) */}
            <span className="flex w-full flex-col gap-0.5 pl-2">
              {(e.logins ?? []).map((l) =>
                loginEdit === `${e.id}/${l.id}` ? (
                  <LoginForm key={l.id} repoId={repoId} envId={e.id} login={l} onSaved={() => (setLoginEdit(null), void load())} onCancel={() => setLoginEdit(null)} />
                ) : (
                  <span key={l.id} className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                    <span aria-hidden>🔑</span>
                    <span className="font-medium">{l.label}</span>
                    <span>{l.user}</span>
                    {l.url && <span className="min-w-0 truncate text-zinc-400">{l.url}</span>}
                    {!l.hasPassword && <span className="text-amber-700 dark:text-amber-400">— {t("no password")}</span>}
                    <button type="button" className="cursor-pointer underline" onClick={() => setLoginEdit(`${e.id}/${l.id}`)}>
                      {t("Change")}
                    </button>
                    <button type="button" className="cursor-pointer underline" onClick={() => void deleteEnvLoginAction(repoId, e.id, l.id).then(() => load())}>
                      {t("Remove")}
                    </button>
                  </span>
                ),
              )}
              {loginEdit === `${e.id}/new` ? (
                <LoginForm repoId={repoId} envId={e.id} onSaved={() => (setLoginEdit(null), void load())} onCancel={() => setLoginEdit(null)} />
              ) : (
                <button type="button" className="w-fit cursor-pointer text-xs text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setLoginEdit(`${e.id}/new`)}>
                  + {t("Login (backend, app …)")}
                </button>
              )}
            </span>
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
export function KnowledgeLogin({ repoId, url, envId, rowId, stepKey, initial, onUsed, mode = "basic", target, auto = true }: { repoId: number; url: string; envId: string | null; rowId?: number; /** The card's step that asked for it: it runs again with it. */ stepKey?: string; initial?: LoginSearch; onUsed?: () => void; /** basic: the HTTP basic auth in front of the address (each found one tried); form: a login on a page (a CMS backend's) — found, not tried. */ mode?: "basic" | "form"; /** Where a found login goes (default: the environment's basic auth). */ target?: LoginTarget; /** Asked by itself when it opens (a recent search given again). */ auto?: boolean }) {
  const t = useT();
  const [search, setSearch] = useState<LoginSearch | null>(initial ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const ask = useCallback(
    async (byItself = false) => {
      setBusy("search");
      try {
        const r = await findEnvLoginAction(repoId, url, mode, byItself);
        if (!r.ok) return byItself ? undefined : toast(r.error, { tone: "error" });
        setSearch(r.search);
      } finally {
        setBusy(null);
      }
    },
    [repoId, url, mode],
  );
  // (every login asked for: the knowledge is looked in by itself — once the address is one; again when it changes)
  const [asked, setAsked] = useState<string | null>(initial ? url : null);
  useEffect(() => {
    if (!auto || asked === url) return;
    const at = setTimeout(() => {
      setAsked(url);
      void ask(true);
    }, 600);
    return () => clearTimeout(at);
  }, [auto, asked, url, ask]);
  const use = async (token: string) => {
    setBusy(token);
    try {
      const r = await useFoundLoginAction(token, repoId, envId, rowId, target, stepKey);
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
          <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === "search" || undefined} onClick={(e) => (e.stopPropagation(), void ask(false))}>
            {busy === "search" ? t("Asking the knowledge …") : search ? t("Ask the knowledge again") : `🔎 ${t("Find the login in the knowledge")}`}
          </button>
        </span>
      )}
    </span>
  );
}

/**
 * A login of an environment — the CMS backend's, an app's …: what it is for, where you sign in, the user and its password (kept encrypted, never
 * shown again). `envs`: the environments to keep it in (an agent's step asked for it); `rowId`/`stepKey`: that step runs again with it.
 */
export function LoginForm({ repoId, envId, envs, login, kind, url, rowId, stepKey, onSaved, onCancel }: { repoId: number; envId: string; envs?: { id: string; label: string; kind: string }[]; login?: Login; kind?: string; url?: string; rowId?: number; stepKey?: string; onSaved?: () => void; onCancel?: () => void }) {
  const t = useT();
  const [v, setV] = useState({ env: envId || envs?.[0]?.id || "", kind: login?.kind ?? kind ?? "backend", label: login?.label ?? "", url: login?.url ?? url ?? "", user: login?.user ?? "" });
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const kindLabel = (k: string) => (k === "backend" ? t("Backend (CMS)") : k === "frontend" ? t("Frontend login") : k === "app" ? t("App") : t("Other"));
  const save = async () => {
    setBusy(true);
    try {
      const r = await saveEnvLoginAction(repoId, v.env, { ...(login ? { id: login.id } : {}), kind: v.kind, label: v.label || kindLabel(v.kind), url: v.url, user: v.user }, password, rowId, stepKey);
      if (!r.ok) return toast(r.error, { tone: "error" });
      setPassword("");
      toast(stepKey ? t("Login kept for the project — the step runs again.") : t("Kept for the project."), { tone: "ok" });
      onSaved?.();
      window.dispatchEvent(new Event(WS_CHANGED));
    } finally {
      setBusy(false);
    }
  };
  const field = "input input-sm min-w-0";
  return (
    <span className="mt-1 flex flex-col gap-1 rounded-md bg-zinc-50 p-2 text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800">
      <span className="flex flex-wrap gap-1">
        {envs && envs.length > 0 && (
          <select className={field} value={v.env} onChange={set("env")} aria-label={t("Environment")}>
            {envs.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        )}
        <select className={field} value={v.kind} onChange={set("kind")} aria-label={t("What the login is for")}>
          {LOGIN_KINDS.map((k) => (
            <option key={k} value={k}>
              {kindLabel(k)}
            </option>
          ))}
        </select>
        <input className={`${field} flex-1`} value={v.url} onChange={set("url")} placeholder={t("Where you sign in (e.g. …/typo3)")} aria-label={t("Where you sign in")} />
      </span>
      <span className="flex flex-wrap gap-1">
        <input className={`${field} flex-1`} value={v.user} onChange={set("user")} placeholder={t("User")} aria-label={t("User")} autoComplete="off" />
        <input className={`${field} flex-1`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={login?.hasPassword ? t("Password kept — type to change") : t("Password")} aria-label={t("Password")} autoComplete="new-password" />
      </span>
      {/* (what the knowledge holds for it — looked in by itself) */}
      {v.env && /^https?:\/\/./.test((v.url || url || "").trim()) && (
        <KnowledgeLogin
          repoId={repoId}
          url={(v.url || url || "").trim()}
          envId={v.env}
          rowId={rowId}
          stepKey={stepKey}
          mode="form"
          target={{ login: { ...(login ? { id: login.id } : {}), kind: v.kind, label: v.label || kindLabel(v.kind), url: v.url || url || "" } }}
          onUsed={onSaved}
          auto={!!stepKey || !login?.hasPassword}
        />
      )}
      <span className="flex flex-wrap gap-1">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !v.user.trim() || !v.env} aria-busy={busy || undefined} onClick={() => void save()}>
          {stepKey ? t("Keep and run the step again") : t("Keep")}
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

/**
 * The HTTP basic auth in front of an environment's address (`frontend`) or its backend (`backend`) — a card's step asked for it (missing, or
 * it didn't open the address). The knowledge is looked in by itself; what you enter goes straight into the Secrets store.
 */
export function BasicAuthForm({ repoId, envId, which, url, user, hasPassword, rowId, stepKey }: { repoId: number; envId: string; which: "frontend" | "backend"; url: string; user?: string; hasPassword?: boolean; rowId?: number; stepKey?: string }) {
  const t = useT();
  const [u, setU] = useState(user ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await saveEnvBasicAuthAction(repoId, envId, which, u, password, rowId, stepKey);
      if (!r.ok) return toast(r.error, { tone: "error" });
      setPassword("");
      toast(stepKey ? t("Login kept for the project — the step runs again.") : t("Kept for the project."), { tone: "ok" });
      window.dispatchEvent(new Event(WS_CHANGED));
    } finally {
      setBusy(false);
    }
  };
  const field = "input input-sm min-w-0";
  return (
    <span className="mt-1 flex flex-col gap-1 rounded-md bg-zinc-50 p-2 text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800">
      <span className="text-xs">
        {which === "backend" ? t("HTTP basic auth of the backend") : t("HTTP basic auth of the test system")}:{" "}
        <a href={url} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline dark:text-indigo-400">
          {url}
        </a>
      </span>
      <span className="flex flex-wrap gap-1">
        <input className={`${field} flex-1`} value={u} onChange={(e) => setU(e.target.value)} placeholder={t("Login user (HTTP basic auth)")} aria-label={t("Login user (HTTP basic auth)")} autoComplete="off" />
        <input className={`${field} flex-1`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={hasPassword ? t("Password kept — type to change") : t("Password")} aria-label={t("Password")} autoComplete="new-password" />
      </span>
      <KnowledgeLogin repoId={repoId} url={url} envId={envId} rowId={rowId} stepKey={stepKey} target={{ basic: which }} />
      <span>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !u.trim()} aria-busy={busy || undefined} onClick={() => void save()}>
          {stepKey ? t("Keep and run the step again") : t("Keep and check again")}
        </button>
      </span>
    </span>
  );
}

/**
 * The project's briefing: what the agents are told about it (its stack — TYPO3 GSB 11 …, its environments and logins, how a change is checked
 * there). Written once by the AI from everything the project has configured; yours to change, or to have written anew.
 */
export function RepoBriefing({ repoId }: { repoId: number }) {
  const t = useT();
  const [b, setB] = useState<{ text: string; at: string; by: string } | null | undefined>(undefined);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"save" | "ai" | null>(null);
  useEffect(() => {
    void repoBriefingAction(repoId).then((r) => {
      if (!r.ok) return;
      setB(r.briefing);
      setText(r.briefing?.text ?? "");
    });
  }, [repoId]);
  const go = async (ai: boolean) => {
    setBusy(ai ? "ai" : "save");
    try {
      const r = await saveRepoBriefingAction(repoId, ai ? null : text);
      if (!r.ok) return toast(r.error, { tone: "error" });
      setB(r.briefing);
      setText(r.briefing?.text ?? "");
      toast(ai ? t("The AI wrote the briefing anew.") : t("Kept for the project."), { tone: "ok" });
    } finally {
      setBusy(null);
    }
  };
  if (b === undefined) return null;
  return (
    <div className="space-y-1.5 text-sm">
      <p className="text-xs text-zinc-500">
        {b ? (b.by === "ai" ? t("Written by the AI on {at} from everything the project has configured — change it as you like.", { at: b.at.slice(0, 10) }) : t("Changed by you on {at}.", { at: b.at.slice(0, 10) })) : t("No briefing yet — the AI writes it the first time an agent checks a ticket of the project, or now.")}
      </p>
      <textarea className="input min-h-40 w-full font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("What agents should know about the project: its stack, its environments, how a change is checked there …")} aria-label={t("Briefing")} />
      <span className="flex flex-wrap gap-1">
        <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || text.trim() === (b?.text ?? "")} aria-busy={busy === "save" || undefined} onClick={() => void go(false)}>
          {t("Keep")}
        </button>
        <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === "ai" || undefined} onClick={() => void go(true)}>
          {busy === "ai" ? t("The AI writes it …") : `✨ ${b ? t("Write it anew with the AI") : t("Have the AI write it")}`}
        </button>
      </span>
    </div>
  );
}

/**
 * How the project's new tickets are written — the AI drafts them by it (an auto-action, a todo from Teams, an agent's follow-up): a user
 * story by default; yours to change for the project.
 */
export function TicketStyle({ repoId }: { repoId: number }) {
  const t = useT();
  const [s, setS] = useState<{ text: string; own: boolean } | null>(null);
  const [fallback, setFallback] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void repoTicketStyleAction(repoId).then((r) => {
      if (!r.ok) return;
      setS(r.style);
      setFallback(r.fallback);
      setText(r.style.text);
    });
  }, [repoId]);
  const save = async (v: string) => {
    setBusy(true);
    try {
      const r = await saveRepoTicketStyleAction(repoId, v);
      if (!r.ok) return toast(r.error, { tone: "error" });
      setS(r.style);
      setText(r.style.text);
      toast(t("Kept for the project."), { tone: "ok" });
    } finally {
      setBusy(false);
    }
  };
  if (!s) return null;
  return (
    <div className="space-y-1.5 text-sm">
      <p className="text-xs text-zinc-500">{s.own ? t("The project's own way — new tickets the AI drafts for its board are written like this.") : t("The default: a professional user story. Change it for this project — new tickets the AI drafts for its board are written like this.")}</p>
      <textarea className="input min-h-40 w-full font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} aria-label={t("How new tickets are written")} />
      <span className="flex flex-wrap gap-1">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || text.trim() === s.text.trim()} aria-busy={busy || undefined} onClick={() => void save(text)}>
          {t("Keep")}
        </button>
        {s.own && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => (setText(fallback), void save(""))}>
            {t("Back to the default")}
          </button>
        )}
      </span>
    </div>
  );
}

type AgentDoc = { kind: string; path: string; name: string; description: string; size: number };

/**
 * What the project's codebase tells its agents, at a glance: its instructions, skills, agents and prompts (AGENTS.md, .github/skills …) —
 * each with what it is for; open one to read it. The briefing is written from all of them.
 */
export function AgentDocs({ repoId }: { repoId: number }) {
  const t = useT();
  const [docs, setDocs] = useState<AgentDoc[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState<Record<string, string>>({});
  useEffect(() => {
    void repoAgentDocsAction(repoId).then((r) => r.ok && setDocs(r.docs));
  }, [repoId]);
  const show = async (p: string) => {
    if (open === p) return setOpen(null);
    setOpen(p);
    if (text[p] === undefined) {
      const r = await repoAgentDocAction(repoId, p);
      setText((x) => ({ ...x, [p]: r.ok ? r.text : r.error }));
    }
  };
  if (!docs) return null;
  if (!docs.length) return <p className="text-xs text-zinc-500">{t("The codebase has no instructions or skills for agents (AGENTS.md, CLAUDE.md, .github/skills …).")}</p>;
  const groups: [string, string][] = [
    ["instructions", t("Instructions")],
    ["skill", t("Skills")],
    ["agent", t("Agents")],
    ["prompt", t("Prompts")],
  ];
  return (
    <div className="space-y-2 text-sm">
      {groups.map(([kind, label]) => {
        const list = docs.filter((d) => d.kind === kind);
        if (!list.length) return null;
        return (
          <div key={kind}>
            <div className="mb-0.5 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              {label} <span className="font-normal">({list.length})</span>
            </div>
            <ul className="space-y-0.5">
              {list.map((d) => (
                <li key={d.path}>
                  <button type="button" className="flex w-full cursor-pointer items-baseline gap-2 rounded px-1 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => void show(d.path)} aria-expanded={open === d.path}>
                    <span className="shrink-0 font-medium">{d.name}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-zinc-500" title={d.description}>
                      {d.description}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-zinc-400">{d.path}</span>
                  </button>
                  {open === d.path && <pre className="mt-1 max-h-96 overflow-auto rounded bg-zinc-50 p-2 text-xs whitespace-pre-wrap ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800">{text[d.path] ?? "…"}</pre>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
