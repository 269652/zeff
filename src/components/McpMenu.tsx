"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Spinner } from "@/components/Spinner";
import { useDismiss } from "@/components/useDismiss";
import { useT } from "./I18nProvider";
import { mcpAddAction, mcpDoAction, mcpNeedAction, mcpOverviewAction } from "@/plugins/work/mcp-actions";
import { MCP_PRESETS, presetFor, type McpEntry, type McpHostView, type McpOverview, type McpSpec, type McpStatus } from "@/plugins/work/mcp-shared";

/**
 * The MCP popover (beside Sync): the MCP servers each worker program has for a project, how each stands, the buttons to sign in, check
 * again, switch on and off, remove and add — and which ones the project needs for its tickets (a worker is told about them and the links
 * on its ticket they read).
 */

const REPO_KEY = "zeff.mcp.repo";
const DOT: Record<McpStatus, string> = {
  connected: "bg-emerald-500",
  "needs-auth": "bg-amber-500",
  failed: "bg-rose-500",
  pending: "bg-amber-400",
  disabled: "bg-zinc-300 dark:bg-zinc-600",
  unchecked: "bg-zinc-300 dark:bg-zinc-600",
};

function PlugIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M7 2.5v4M13 2.5v4M5 6.5h10v3a5 5 0 0 1-10 0z M10 14.5v3" />
    </svg>
  );
}

const btn = "cursor-pointer rounded border border-zinc-200 px-1.5 py-0.5 text-xs text-zinc-700 hover:bg-zinc-100 disabled:cursor-default disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800";

export function McpMenu() {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [repoId, setRepoId] = useState<number | null | undefined>(undefined);
  const [data, setData] = useState<McpOverview | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  useDismiss(root, open, () => setOpen(false));

  const load = useCallback(async (repo: number | null, check: boolean) => {
    if (check) setChecking(true);
    const r = await mcpOverviewAction(repo, check);
    if (check) setChecking(false);
    if (r.ok) setData(r.overview);
    else setSaid({ ok: false, text: r.error });
  }, []);

  // Opened: the project last looked at (else the first), read at once — then each server connected to, which takes a while.
  useEffect(() => {
    if (!open) return;
    let repo = repoId;
    if (repo === undefined) {
      const kept = window.localStorage.getItem(REPO_KEY);
      repo = kept === "none" ? null : kept ? Number(kept) : null;
    }
    void (async () => {
      await load(repo ?? null, false);
      await load(repo ?? null, true);
    })();
    // (once per opening and per project)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, repoId]);

  // (the project is the one the answer is for: none chosen yet, the first one there is)
  const repo = data?.repo?.id ?? null;
  const pickRepo = (id: number | null) => {
    window.localStorage.setItem(REPO_KEY, id == null ? "none" : String(id));
    setData(null);
    setRepoId(id);
  };

  const act = async (key: string, fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, recheck = true) => {
    setBusy(key);
    setSaid(null);
    const r = await fn();
    setBusy(null);
    setSaid(r.ok ? (r.message ? { ok: true, text: r.message } : null) : { ok: false, text: r.error });
    if (r.ok) await load(repo, recheck);
  };

  const needsWarn = !!data?.needs.some((n) => data.hosts.some((h) => h.available && h.servers.find((s) => s.name === n.name)?.status !== "connected" && h.servers.find((s) => s.name === n.name)?.status !== "unchecked"));
  const unwell = !!data?.hosts.some((h) => h.servers.some((s) => s.status === "needs-auth" || s.status === "failed")) || needsWarn;

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        className="relative inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm font-medium text-zinc-600 transition hover:bg-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 dark:text-zinc-300 dark:hover:bg-zinc-800"
        aria-expanded={open}
        aria-controls="mcp-menu"
        title={t("MCP servers: what the workers can use, and what a project needs")}
        onClick={() => setOpen((o) => !o)}
      >
        <PlugIcon />
        <span className="hidden lg:inline">MCP</span>
        {unwell && <span className="absolute top-1.5 right-1 size-1.5 rounded-full bg-amber-500" aria-hidden />}
      </button>
      {open && (
        <div id="mcp-menu" role="dialog" aria-label={t("MCP servers")} className="absolute right-0 z-50 mt-2 flex max-h-[calc(100dvh-5rem)] w-[26rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex items-center gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
            <span className="text-sm font-semibold">{t("MCP servers")}</span>
            <select
              className="ml-auto max-w-[11rem] truncate rounded border border-zinc-200 bg-transparent px-1 py-0.5 text-xs dark:border-zinc-700"
              aria-label={t("Project")}
              value={repo ?? "none"}
              onChange={(e) => pickRepo(e.target.value === "none" ? null : Number(e.target.value))}
            >
              <option value="none">{t("No project (yours)")}</option>
              {data?.repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <button type="button" className={btn} disabled={checking || !data} onClick={() => void load(repo, true)} title={t("Connect to each server again")}>
              {checking ? <Spinner tone="indigo" label={t("Checking")} className="inline-block size-3" /> : t("Check")}
            </button>
          </div>
          <div className="space-y-3 overflow-y-auto px-3 py-2 text-sm">
            {!data && (
              <p className="flex items-center gap-2 text-xs text-zinc-500">
                <Spinner tone="indigo" label={t("Loading")} className="inline-block size-3" /> {t("Reading the servers …")}
              </p>
            )}
            {said && <p className={`rounded px-2 py-1 text-xs ${said.ok ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : "bg-rose-50 text-rose-800 dark:bg-rose-950 dark:text-rose-200"}`}>{said.text}</p>}
            {data && data.repo && <Needs data={data} busy={busy} act={act} />}
            {data?.hosts.map((h) => <Host key={h.id} h={h} data={data} repo={repo} checking={checking} busy={busy} act={act} />)}
            {data && <Add data={data} busy={busy} act={act} />}
          </div>
        </div>
      )}
    </div>
  );
}

type Act = (key: string, fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, recheck?: boolean) => Promise<void>;

/** A server added to a program in one click — one the presets know (its address with it); for the project (else yours) as the Add below does. */
function addPreset(h: McpHostView, name: string, repo: number | null) {
  const p = presetFor(name)!;
  return mcpAddAction(h.id, { ...p.spec, scope: "local" }, repo);
}

/**
 * The servers the other programs have and this one lacks (the ones you set up yourself — not Zeff's, a program's built-in ones or claude.ai's
 * connectors): each with who has it, and added here in one click when the presets know its address.
 */
function elsewhere(h: McpHostView, data: McpOverview): { name: string; by: string[] }[] {
  const out: { name: string; by: string[] }[] = [];
  for (const o of data.hosts)
    if (o.id !== h.id && o.available)
      for (const s of o.servers) {
        if (s.kind === "connector" || ["Zeff", "Zeff plugin", "builtin", "claude.ai"].includes(s.scope ?? "") || h.servers.some((x) => x.name === s.name)) continue;
        const e = out.find((x) => x.name === s.name);
        if (e) e.by.push(o.name);
        else out.push({ name: s.name, by: [o.name] });
      }
  return out;
}

function Host({ h, data, repo, checking, busy, act }: { h: McpHostView; data: McpOverview; repo: number | null; checking: boolean; busy: string | null; act: Act }) {
  const t = useT();
  const missing = h.available && !h.error ? elsewhere(h, data) : [];
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">{h.name}</h3>
      {!h.available && <p className="text-xs text-zinc-500">{t("Not installed here.")}</p>}
      {h.error && <p className="text-xs text-rose-600">{h.error}</p>}
      {h.available && !h.error && !h.servers.length && <p className="text-xs text-zinc-500">{t("No MCP servers yet.")}</p>}
      <ul className="space-y-1">
        {h.servers.map((s) => (
          <Server key={s.name} s={s} h={h} repo={repo} checking={checking} busy={busy} act={act} />
        ))}
        {missing.map((m) => (
          <li key={`missing:${m.name}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="size-2 shrink-0 rounded-full border border-dashed border-zinc-400" aria-hidden />
            <span className="font-medium text-zinc-500">{m.name}</span>
            <span className="text-[11px] text-zinc-500">{t("not here — {programs} has it", { programs: m.by.join(", ") })}</span>
            <span className="ml-auto flex gap-1">
              {h.canAdd && presetFor(m.name) ? (
                <button type="button" className={btn} disabled={!!busy} onClick={() => void act(`${h.id}:${m.name}:add`, async () => { const r = await addPreset(h, m.name, repo); return r.ok ? { ok: true as const, message: t("{name} added to {program} — sign in if it asks you to.", { name: m.name, program: h.name }) } : r; })}>
                  {busy === `${h.id}:${m.name}:add` ? "…" : t("Add to {program}", { program: h.name })}
                </button>
              ) : (
                <span className="text-[11px] text-zinc-500">{t("add it below, with its address")}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {h.available && h.signInNote && <p className="mt-1 text-[11px] text-zinc-500">{h.signInNote}</p>}
    </section>
  );
}

function Server({ s, h, repo, checking, busy, act }: { s: McpEntry; h: McpHostView; repo: number | null; checking: boolean; busy: string | null; act: Act }) {
  const t = useT();
  const key = (op: string) => `${h.id}:${s.name}:${op}`;
  const run = (op: "login" | "logout" | "remove" | "enable" | "disable") => act(key(op), () => mcpDoAction(h.id, op, s.name, repo), op !== "login");
  const label: Record<McpStatus, string> = { connected: t("connected"), "needs-auth": t("needs sign-in"), failed: t("failed"), pending: t("waits for approval"), disabled: t("off"), unchecked: checking ? t("checking …") : t("not checked") };
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className={`size-2 shrink-0 rounded-full ${DOT[s.status]}`} aria-hidden />
      <span className="font-medium">{s.name}</span>
      <span className="text-[11px] text-zinc-500">
        {[s.kind, s.scope].filter(Boolean).join(" · ")} · {label[s.status]}
      </span>
      <span className="ml-auto flex gap-1">
        {s.can.login && s.status !== "connected" && (
          <button type="button" className={btn} disabled={!!busy} onClick={() => void run("login")}>
            {busy === key("login") ? "…" : t("Sign in")}
          </button>
        )}
        {s.can.logout && s.status === "connected" && (
          <button type="button" className={btn} disabled={!!busy} onClick={() => void run("logout")}>
            {t("Sign out")}
          </button>
        )}
        {s.can.enable && (
          <button type="button" className={btn} disabled={!!busy} onClick={() => void run("enable")}>
            {t("Turn on")}
          </button>
        )}
        {s.can.disable && s.scope !== "builtin" && (
          <button type="button" className={btn} disabled={!!busy} onClick={() => void run("disable")}>
            {t("Turn off")}
          </button>
        )}
        {s.can.remove && (
          <button type="button" className={btn} disabled={!!busy} onClick={() => window.confirm(t("Remove {name} from {program}?", { name: s.name, program: h.name })) && void run("remove")}>
            {t("Remove")}
          </button>
        )}
      </span>
      {s.note && s.status !== "connected" && <span className="w-full pl-4 text-[11px] text-zinc-500">{s.note}</span>}
    </li>
  );
}

/** What the project needs for its tickets: per server, which programs have it — and what a worker is told to do with it. */
function Needs({ data, busy, act }: { data: McpOverview; busy: string | null; act: Act }) {
  const t = useT();
  const [editing, setEditing] = useState<string | null>(null);
  const [hint, setHint] = useState("");
  const repo = data.repo!;
  const usable = data.hosts.filter((h) => h.available);
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">{t("Needed for {project}'s tickets", { project: repo.name })}</h3>
      {!data.needs.length && <p className="text-xs text-zinc-500">{t("None set — add one below. Workers are also told about servers they have whose links are on their ticket.")}</p>}
      <ul className="space-y-1.5">
        {data.needs.map((n) => (
          <li key={n.name} className="text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-medium">{n.name}</span>
              {usable.map((h) => {
                const s = h.servers.find((x) => x.name === n.name);
                const ok = s?.status === "connected" || (s && s.status === "unchecked");
                if (!s && h.canAdd && presetFor(n.name))
                  return (
                    <button key={h.id} type="button" className="cursor-pointer rounded bg-rose-50 px-1 text-rose-700 hover:bg-rose-100 disabled:cursor-default disabled:opacity-50 dark:bg-rose-950 dark:text-rose-300" disabled={!!busy} title={t("{program} doesn't have it — add it", { program: h.name })} onClick={() => void act(`${h.id}:${n.name}:add`, () => addPreset(h, n.name, repo.id))}>
                      {h.id} ✗ · {busy === `${h.id}:${n.name}:add` ? "…" : t("add")}
                    </button>
                  );
                return (
                  <span key={h.id} className={`rounded px-1 ${!s ? "bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300" : ok ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300"}`} title={!s ? t("{program} doesn't have it — add it below", { program: h.name }) : undefined}>
                    {h.id} {!s ? "✗" : ok ? "✓" : "!"}
                  </span>
                );
              })}
              <span className="ml-auto flex gap-1">
                <button type="button" className={btn} disabled={!!busy} onClick={() => (editing === n.name ? setEditing(null) : (setEditing(n.name), setHint(n.hint)))}>
                  {t("Instruction")}
                </button>
                <button type="button" className={btn} disabled={!!busy} onClick={() => void act(`need:${n.name}`, () => mcpNeedAction(repo.id, n.name, null), false)}>
                  {t("Not needed")}
                </button>
              </span>
            </div>
            {editing === n.name && (
              <div className="mt-1 space-y-1">
                <textarea className="w-full rounded border border-zinc-200 bg-transparent p-1 text-xs dark:border-zinc-700" rows={4} value={hint} onChange={(e) => setHint(e.target.value)} aria-label={t("What a worker does with it")} />
                <button type="button" className={btn} disabled={!!busy} onClick={() => void act(`need:${n.name}`, () => mcpNeedAction(repo.id, n.name, { hint, links: n.links }), false).then(() => setEditing(null))}>
                  {t("Save")}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A server added: one the presets know, or your own (URL or command) — to the programs ticked, and for the project as needed. */
function Add({ data, busy, act }: { data: McpOverview; busy: string | null; act: Act }) {
  const t = useT();
  const usable = data.hosts.filter((h) => h.available);
  const [preset, setPreset] = useState(MCP_PRESETS[0].id);
  const [to, setTo] = useState<string[]>(usable.map((h) => h.id));
  const [need, setNeed] = useState(true);
  const [own, setOwn] = useState({ name: "", target: "", transport: "http" as McpSpec["transport"] });
  const p = MCP_PRESETS.find((x) => x.id === preset);
  const add = () => {
    const spec: McpSpec = p
      ? { ...p.spec, scope: "local" }
      : own.transport === "stdio"
        ? { name: own.name.trim(), transport: "stdio", command: own.target.trim().split(/\s+/)[0], args: own.target.trim().split(/\s+/).slice(1), scope: "local" }
        : { name: own.name.trim(), transport: own.transport, url: own.target.trim(), scope: "local" };
    const needed = data.repo && need ? (p ? { hint: p.hint, links: p.links } : { hint: "", links: null }) : null;
    void act(`add:${spec.name}`, async () => {
      // (to each program ticked that doesn't have it yet — one that has it already only gets it as needed)
      const missing = to.filter((id) => !data.hosts.find((h) => h.id === id)?.servers.some((s) => s.name === spec.name));
      for (const id of missing) {
        const r = await mcpAddAction(id, spec, data.repo?.id ?? null, needed);
        if (!r.ok) return r;
      }
      if (!missing.length && data.repo && needed) return mcpNeedAction(data.repo.id, spec.name, needed);
      return { ok: true as const, message: missing.length ? t("{name} added — sign in if it asks you to.", { name: spec.name }) : t("{name} is needed for {project}'s tickets now.", { name: spec.name, project: data.repo?.name ?? "" }) };
    });
  };
  return (
    <section className="border-t border-zinc-200 pt-2 dark:border-zinc-800">
      <h3 className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">{t("Add a server")}</h3>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <select className="rounded border border-zinc-200 bg-transparent px-1 py-0.5 dark:border-zinc-700" value={preset} onChange={(e) => setPreset(e.target.value)} aria-label={t("Server")}>
          {MCP_PRESETS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
          <option value="own">{t("Your own …")}</option>
        </select>
        {usable.map((h) => (
          <label key={h.id} className="inline-flex items-center gap-1">
            <input type="checkbox" checked={to.includes(h.id)} onChange={(e) => setTo((v) => (e.target.checked ? [...v, h.id] : v.filter((x) => x !== h.id)))} />
            {h.id}
          </label>
        ))}
        {data.repo && (
          <label className="inline-flex items-center gap-1" title={t("Workers on this project's tickets are told to use it")}>
            <input type="checkbox" checked={need} onChange={(e) => setNeed(e.target.checked)} />
            {t("needed here")}
          </label>
        )}
      </div>
      {!p && (
        <div className="mt-1 flex flex-wrap gap-1 text-xs">
          <input className="w-24 rounded border border-zinc-200 bg-transparent px-1 py-0.5 dark:border-zinc-700" placeholder={t("name")} value={own.name} onChange={(e) => setOwn({ ...own, name: e.target.value })} />
          <select className="rounded border border-zinc-200 bg-transparent px-1 py-0.5 dark:border-zinc-700" value={own.transport} onChange={(e) => setOwn({ ...own, transport: e.target.value as McpSpec["transport"] })} aria-label={t("Kind")}>
            <option value="http">http</option>
            <option value="sse">sse</option>
            <option value="stdio">{t("command")}</option>
          </select>
          <input className="min-w-0 flex-1 rounded border border-zinc-200 bg-transparent px-1 py-0.5 dark:border-zinc-700" placeholder={own.transport === "stdio" ? "npx -y some-mcp" : "https://…/mcp"} value={own.target} onChange={(e) => setOwn({ ...own, target: e.target.value })} />
        </div>
      )}
      <button type="button" className={`${btn} mt-1.5`} disabled={!!busy || !to.length || (!p && (!own.name.trim() || !own.target.trim()))} onClick={add}>
        {busy?.startsWith("add:") ? t("Adding …") : t("Add")}
      </button>
    </section>
  );
}
