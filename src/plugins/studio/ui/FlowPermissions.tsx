"use client";

import { useT } from "@/components/I18nProvider";
import { PERMISSION_KEYS, PERMISSIONS, type PermissionKey, type PermissionSection, type PermissionSpec } from "@/plugins/workspace/flows/permissions";
import type { FlowPermissions } from "@/plugins/workspace/flows/types";

/**
 * A flow's permission tab. Every permission comes from the one registry (flows/permissions.ts): a flag is a tick, a list of names a
 * field, a number a number — a permission added there shows here without a change. The web addresses, the databases, the folders and
 * Zeff's structure have controls of their own.
 */

const spec = (k: PermissionKey): PermissionSpec => PERMISSIONS[k] as PermissionSpec;
const inSection = (section: PermissionSection) =>
  PERMISSION_KEYS.filter((k) => spec(k).section === section).sort((a, b) => (spec(a).order ?? 100) - (spec(b).order ?? 100));

const STRUCTURE = ["read", "pages", "databases", "blocks", "flows", "plugins", "delete"] as const;

export function Permissions({ value, dbs, onChange }: { value: FlowPermissions; dbs: { id: number; title: string; icon: string }[]; onChange: (v: FlowPermissions) => void }) {
  const t = useT();
  const held = value as Record<string, unknown>;
  const write = value.write;
  const writes = (id: number) => write === "all" || (Array.isArray(write) && write.includes(id));
  const toggle = (id: number, on: boolean) => {
    const cur = write === "all" ? dbs.map((d) => d.id) : (write ?? []);
    const next = on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
    onChange({ ...value, write: next.length ? next : undefined });
  };
  const set = (k: PermissionKey, v: unknown) => onChange({ ...value, [k]: v } as FlowPermissions);

  /** One permission as its shape asks: a tick, a list of names, a number. */
  const control = (k: PermissionKey) => {
    const s = spec(k);
    if (s.shape.kind === "flag")
      return (
        <label key={k} className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 accent-indigo-600" checked={!!held[k]} onChange={(e) => set(k, e.target.checked || undefined)} />
          <span>
            <span className="font-medium">{t(s.label)}</span>
            <span className="block text-xs text-zinc-500">{t(s.help)}</span>
          </span>
        </label>
      );
    if (s.shape.kind === "names") {
      const list = Array.isArray(held[k]) ? (held[k] as string[]) : [];
      return (
        <label key={k} className="block space-y-1">
          <span className="text-sm font-medium">{t(s.label)}</span>
          <span className="block text-xs text-zinc-500">{t(s.help)}</span>
          <input
            key={list.join(",")}
            className="input font-mono text-xs"
            placeholder={s.placeholder}
            defaultValue={list.join(", ")}
            onBlur={(e) => {
              const next = [...new Set(e.target.value.split(",").map((x) => x.trim()).filter(Boolean))];
              set(k, next.length ? next : undefined);
            }}
          />
        </label>
      );
    }
    if (s.shape.kind === "number")
      return (
        <label key={k} className="block space-y-1">
          <span className="label mb-0">{t(s.label)}</span>
          <span className="block text-xs text-zinc-500">{t(s.help)}</span>
          <input className="input w-40" type="number" min={1} max={s.shape.max} value={typeof held[k] === "number" ? (held[k] as number) : ""} onChange={(e) => set(k, Number(e.target.value) || undefined)} />
        </label>
      );
    return null;
  };

  const folders = value.fs ?? [];
  const setFolders = (next: NonNullable<FlowPermissions["fs"]>) => onChange({ ...value, fs: next.length ? next : undefined });

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="space-y-3">
        <div>
          <h3 className="font-semibold">{t("The web")}</h3>
          <p className="text-xs text-zinc-500">{t("The addresses it may fetch: domains (their subdomains too), separated by commas — * for any public address. Your own network stays out of reach.")}</p>
          <input className="input mt-1 font-mono text-xs" placeholder="api.themoviedb.org, en.wikipedia.org" value={(value.web ?? []).join(", ")} onChange={(e) => onChange({ ...value, web: e.target.value.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean) })} />
        </div>
        {inSection("zeff").map(control)}
        <div className="space-y-1.5 rounded-lg border border-zinc-200 p-2.5 dark:border-zinc-800">
          <h4 className="text-sm font-semibold">{t("Zeff's structure")}</h4>
          <p className="text-xs text-zinc-500">{t("What the meta actions may read or change of how Zeff is built — each kind apart. What a flow makes stays inert: a flow it saves has no permissions, a plugin stays switched off.")}</p>
          {STRUCTURE.map((k) => {
            const on = (value.meta ?? []).includes(k);
            const label = { read: t("Read the structure"), pages: t("Make and change pages"), databases: t("Make databases"), blocks: t("Make and change blocks"), flows: t("Make and change flows"), plugins: t("Write plugins"), delete: t("Delete for good") }[k];
            return (
              <label key={k} className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="accent-indigo-600" checked={on} onChange={(e) => onChange({ ...value, meta: e.target.checked ? [...(value.meta ?? []), k] : (value.meta ?? []).filter((x) => x !== k) })} />
                <span>{label}</span>
              </label>
            );
          })}
          <label className="block space-y-1 text-sm">
            <span>{t("Functions it may call (plugin.name, separated by commas)")}</span>
            <input
              className="input font-mono text-xs"
              placeholder="my-plugin.summarize"
              defaultValue={(value.meta ?? []).filter((x) => x.startsWith("call:")).map((x) => x.slice(5)).join(", ")}
              onBlur={(e) => {
                const calls = e.target.value.split(",").map((x) => x.trim().toLowerCase()).filter((x) => /^[a-z0-9-]+\.[a-z0-9_-]+$/.test(x)).map((x) => `call:${x}`);
                onChange({ ...value, meta: [...(value.meta ?? []).filter((x) => !x.startsWith("call:")), ...calls] });
              }}
            />
          </label>
          {dbs.slice(0, 40).map((d) => {
            const k = `schema:${d.id}`;
            return (
              <label key={k} className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="accent-indigo-600" checked={(value.meta ?? []).includes(k)} onChange={(e) => onChange({ ...value, meta: e.target.checked ? [...(value.meta ?? []), k] : (value.meta ?? []).filter((x) => x !== k) })} />
                <span>{t("Change the fields and views of „{db}“", { db: d.title })}</span>
              </label>
            );
          })}
        </div>
        <div className="space-y-2 rounded-lg border border-zinc-200 p-2.5 dark:border-zinc-800">
          <h4 className="text-sm font-semibold">{t("What plugins bring")}</h4>
          {inSection("plugins").map(control)}
        </div>
        <div className="space-y-2 rounded-lg border border-zinc-200 p-2.5 dark:border-zinc-800">
          <h4 className="text-sm font-semibold">{t("This computer")}</h4>
          <p className="text-xs text-zinc-500">{t("Folders on this computer")}: {t("The folders it may read — and, ticked, change. Programs it starts work only in these folders, containers mount only these. Zeff's own data folder is never reachable.")}</p>
          {folders.map((f, i) => (
            <div key={`${f.root}-${i}`} className="flex items-center gap-2">
              <input
                className="input flex-1 font-mono text-xs"
                defaultValue={f.root}
                onBlur={(e) => {
                  const root = e.target.value.trim();
                  setFolders(root ? folders.map((x, j) => (j === i ? { ...x, root } : x)) : folders.filter((_, j) => j !== i));
                }}
              />
              <label className="inline-flex items-center gap-1 text-xs">
                <input type="checkbox" className="accent-indigo-600" checked={!!f.write} onChange={(e) => setFolders(folders.map((x, j) => (j === i ? { ...x, write: e.target.checked || undefined } : x)))} />
                {t("may change")}
              </label>
              <button type="button" className="text-xs text-zinc-500 hover:text-red-600" onClick={() => setFolders(folders.filter((_, j) => j !== i))} aria-label={t("Remove")}>
                ✕
              </button>
            </div>
          ))}
          {folders.length < 8 && (
            <input
              key={folders.length}
              className="input font-mono text-xs"
              placeholder={spec("fs").placeholder}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                const root = e.currentTarget.value.trim();
                if (root) setFolders([...folders, { root }]);
              }}
              onBlur={(e) => {
                const root = e.target.value.trim();
                if (root) setFolders([...folders, { root }]);
              }}
            />
          )}
          {inSection("machine").map(control)}
        </div>
        <details className="rounded-lg border border-zinc-200 p-2.5 dark:border-zinc-800">
          <summary className="cursor-pointer text-sm font-semibold">{t("More rights (tables, preferences, secrets, limits)")}</summary>
          <div className="mt-2 space-y-2">{inSection("advanced").map(control)}</div>
        </details>
        <label className="block space-y-1">
          <span className="label mb-0">{t("Most steps per run")}</span>
          <input className="input w-32" type="number" min={10} value={value.maxSteps ?? 500} onChange={(e) => onChange({ ...value, maxSteps: Number(e.target.value) || undefined })} />
        </label>
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">{t("Databases it may write")}</h3>
        <label className="inline-flex items-center gap-1.5 text-sm">
          <input type="checkbox" className="accent-indigo-600" checked={write === "all"} onChange={(e) => onChange({ ...value, write: e.target.checked ? "all" : undefined })} />
          {t("All of them")}
        </label>
        <ul className="max-h-96 space-y-0.5 overflow-y-auto rounded-xl border border-zinc-200 p-2 dark:border-zinc-800">
          {dbs.map((d) => (
            <li key={d.id}>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="accent-indigo-600" disabled={write === "all"} checked={writes(d.id)} onChange={(e) => toggle(d.id, e.target.checked)} />
                <span aria-hidden>{d.icon}</span>
                {d.title || `#${d.id}`}
              </label>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
