import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { t } from "@/lib/i18n/server";
import { ProblemsView } from "@/components/problems/ProblemsView";
import { ProblemsTabs } from "@/components/problems/ProblemsTabs";

export async function generateMetadata(): Promise<Metadata> {
  return { title: t("Problems") };
}

/**
 * Problems: whatever went wrong in this Zeff (lib/problems) — a flow, a function, a view, a widget, a sync, a page, a server call —
 * each with 🩹 Fix with AI. For everyone who uses this Zeff: what the AI repairs is in what was built in Zeff and can be taken back;
 * what only Zeff's own code can repair waits for the developer, with a report to copy.
 */
export default async function ProblemsPage() {
  await connection();
  const { listProblems } = await import("@/lib/problems");
  return (
    <div className="page">
      <div className="page-aside">
        <Link href="/diagnostics" className="text-sm text-zinc-500 hover:underline">
          ← {t("Diagnostics")}
        </Link>
        <h1 className="text-lg font-semibold">{t("Problems")}</h1>
        <p className="text-sm text-zinc-500">
          {t("What went wrong in Zeff, kept with what is needed to repair it. 🩹 hands one to the AI: it repairs the smallest thing in what was built in Zeff — a view, a flow, a function, a prompt — and shows you what it changed, to keep or take back. What only a change to Zeff's own code can repair waits here for the developer.")}
        </p>
      </div>
      <div className="space-y-4">
        <ProblemsTabs active="problems" fixes={(await (await import("@/rsi/patches")).listPatches()).length} />
        <ProblemsView initial={listProblems({ all: true, limit: 300 })} autoFix={(await import("@/rsi/auto-fix")).autoFixOn()} />
      </div>
    </div>
  );
}
