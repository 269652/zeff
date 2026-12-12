"use client";

import { useState, useTransition } from "react";
import { chooseSetupKindAction } from "@/app/actions/setup-templates";
import { useT } from "@/components/I18nProvider";
import type { SetupKind as Kind } from "@/lib/setup/templates";
import { toast } from "./Toaster";

export type KindTemplate = { id: string; name: string; description?: string };

/**
 * The setup's first question: is this account for work or private life? The answer sets the plugins that are installed to
 * begin with (the next step changes any of them). Templates a company or a dev made for that answer are offered under it,
 * beside Zeff's standard.
 */
export function SetupKind({ templates, chosen }: { templates: Record<Kind, KindTemplate[]>; chosen: Kind | null }) {
  const t = useT();
  const [pending, start] = useTransition();
  const [kind, setKind] = useState<Kind | null>(chosen);
  const go = (k: Kind, id?: string) =>
    start(async () => {
      const r = await chooseSetupKindAction(k, id);
      if (r && !r.ok) toast(r.error ?? t("Didn't work."), { tone: "error" });
    });
  const answers: { k: Kind; label: string; hint: string }[] = [
    { k: "work", label: t("Work"), hint: t("Mail, chat, tickets and time tracking of a job.") },
    { k: "private", label: t("Private"), hint: t("Your own mail, calendar, people, letters and money.") },
  ];
  const own = kind ? templates[kind] : [];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t("Work or private")}>
        {answers.map((o) => (
          <button
            key={o.k}
            type="button"
            role="radio"
            aria-checked={kind === o.k}
            disabled={pending} aria-busy={!!pending || undefined}
            // With templates to choose from, the choice comes first; else straight on with the standard.
            onClick={() => (templates[o.k].length ? setKind(o.k) : go(o.k))}
            className={`card flex flex-col items-start gap-1 p-4 text-left transition ${kind === o.k ? "border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500 dark:bg-indigo-950/40" : "hover:border-zinc-400"}`}
          >
            <span className="text-base font-semibold">{o.label}</span>
            <span className="text-sm text-zinc-600 dark:text-zinc-400">{o.hint}</span>
          </button>
        ))}
      </div>
      {kind && own.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-zinc-500 uppercase">{t("Start from")}</h2>
          <ul className="card divide-y divide-zinc-100 dark:divide-zinc-800">
            {own.map((x) => (
              <li key={x.id} className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{x.name}</div>
                  {x.description && <p className="text-sm text-zinc-500">{x.description}</p>}
                </div>
                <button type="button" className="btn btn-primary btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={() => go(kind, x.id)}>
                  {t("Use")}
                </button>
              </li>
            ))}
            <li className="flex items-center gap-4 px-4 py-3">
              <div className="min-w-0 flex-1 text-sm text-zinc-500">{t("Zeff's standard for this — without a template.")}</div>
              <button type="button" className="btn btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={() => go(kind)}>
                {t("Standard")}
              </button>
            </li>
          </ul>
        </section>
      )}
    </div>
  );
}
