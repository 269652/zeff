"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import type { ActionState } from "@/app/action-helpers";
import { importSetupTemplateAction, saveSetupTemplateAction } from "@/app/actions/setup-templates";
import { useT } from "@/components/I18nProvider";
import type { SetupKind } from "@/lib/setup/templates";
import { toast } from "./Toaster";

/*
 * For a company or a dev: a setup template pasted in, or this account's setup saved as one (its plugins, configuration
 * and sync intervals — no sign-ins, no data). The JSON is handed back to pass on; the file is also in the data folder.
 */

function useSay() {
  const t = useT();
  return (r: ActionState | undefined) => toast(r?.ok ? (r.message ?? t("Done.")) : (r?.error ?? t("Didn't work.")), { tone: r?.ok ? "ok" : "error" });
}

function Tool({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <details className="card p-4 text-sm">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <div className="mt-3 space-y-2">
        <p className="text-zinc-600 dark:text-zinc-300">{intro}</p>
        {children}
      </div>
    </details>
  );
}

/** A template's JSON pasted in: kept here, offered in the first step from then on. */
export function ImportSetupTemplate() {
  const t = useT();
  const say = useSay();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [text, setText] = useState("");
  const add = () =>
    start(async () => {
      const r = await importSetupTemplateAction(text);
      say(r);
      if (r?.ok) {
        setText("");
        router.refresh();
      }
    });
  return (
    <Tool title={t("Have a setup template? Add it")} intro={t("Paste the template's JSON. It is kept here and offered above (a file in the folder setup-templates works too).")}>
      <textarea className="input h-32 w-full font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} aria-label={t("Template JSON")} />
      <button type="button" className="btn btn-sm" disabled={pending || !text.trim()} aria-busy={!!pending || undefined} onClick={add}>
        {t("Add template")}
      </button>
    </Tool>
  );
}

/** This account's setup as a template, for the next person at the same company. */
export function SaveSetupTemplate({ kind }: { kind: SetupKind | null }) {
  const t = useT();
  const say = useSay();
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [out, setOut] = useState<{ json: string; file: string } | null>(null);
  const save = () =>
    start(async () => {
      const r = await saveSetupTemplateAction({ name, description, kind: kind ?? "any" });
      say(r);
      if (r?.ok && r.json) setOut({ json: r.json, file: r.file ?? "" });
    });
  return (
    <Tool title={t("Save this setup as a template")} intro={t("The plugins, the settings of the plugins and the sync intervals of this account — a new account for the same company then starts with them.")}>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input className="input w-full" placeholder={t("Name, e.g. the company")} value={name} onChange={(e) => setName(e.target.value)} required />
        <input className="input w-full" placeholder={t("What it is for (optional)")} value={description} onChange={(e) => setDescription(e.target.value)} />
        <button type="submit" className="btn btn-sm" disabled={pending || !name.trim()} aria-busy={!!pending || undefined}>
          {t("Save template")}
        </button>
      </form>
      {out && (
        <div className="space-y-1">
          <p className="text-xs text-zinc-500">{out.file}</p>
          <textarea className="input h-40 w-full font-mono text-xs" readOnly value={out.json} aria-label={t("Template JSON")} />
        </div>
      )}
    </Tool>
  );
}
