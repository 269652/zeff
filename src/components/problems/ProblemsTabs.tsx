"use client";

import Link from "next/link";
import { useT } from "@/components/I18nProvider";

/** The Problems page's two tabs: what went wrong, and the fixes kept as patches (switched off and on, sent back to the plugin). */
export function ProblemsTabs({ active, fixes }: { active: "problems" | "fixes"; /** How many fixes there are (shown on its tab). */ fixes?: number }) {
  const t = useT();
  const tab = (href: string, on: boolean, label: string) => (
    <Link href={href} aria-current={on ? "page" : undefined} className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${on ? "border-indigo-600 font-medium text-indigo-700 dark:border-indigo-400 dark:text-indigo-300" : "border-transparent text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"}`}>
      {label}
    </Link>
  );
  return (
    <nav className="flex gap-1 border-b border-zinc-200 dark:border-zinc-800" aria-label={t("Problems")}>
      {tab("/problems", active === "problems", t("Problems"))}
      {tab("/problems/fixes", active === "fixes", fixes ? `${t("Fixes")} · ${fixes}` : t("Fixes"))}
    </nav>
  );
}
