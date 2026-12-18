import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { t } from "@/lib/i18n/server";
import { FixesView } from "@/components/problems/FixesView";
import { ProblemsTabs } from "@/components/problems/ProblemsTabs";

export async function generateMetadata(): Promise<Metadata> {
  return { title: t("Fixes") };
}

/**
 * Fixes: every repair that changed something, kept as a patch of its own (src/rsi/patches.ts) — switched off and on again, removed;
 * what it changed shown line by line.
 */
export default async function FixesPage() {
  await connection();
  const patches = await (await import("@/rsi/patches")).listPatches();
  return (
    <div className="page">
      <div className="page-aside">
        <Link href="/diagnostics" className="text-sm text-zinc-500 hover:underline">
          ← {t("Diagnostics")}
        </Link>
        <h1 className="text-lg font-semibold">{t("Fixes")}</h1>
        <p className="text-sm text-zinc-500">
          {t("Every repair that changed something is kept here as a patch of its own: switch it off to take what it changed back, on again to bring it back, or remove it. What changed is shown line by line.")}
        </p>
      </div>
      <div className="space-y-4">
        <ProblemsTabs active="fixes" fixes={patches.length} />
        <FixesView initial={patches} />
      </div>
    </div>
  );
}
