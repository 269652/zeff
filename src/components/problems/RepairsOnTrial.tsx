"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { keepRepairAction, rollBackRepairAction } from "@/rsi/actions";

/**
 * Today's note on what Zeff repaired by itself (src/rsi/auto-fix.ts): each repair on trial, with Keep and Roll back — kept by itself after
 * a quiet week, rolled back by itself if the problem comes back.
 */
export function RepairsOnTrial({ items }: { items: { id: number; title: string; at: string; reply: string }[] }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!items.length) return null;
  const act = (fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) toast(r.error ?? t("Didn't work."), { tone: "error" });
      else if (r.message) toast(r.message);
      router.refresh();
    });
  return (
    <section className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30" aria-label={t("Repaired on trial")}>
      <div className="font-medium">🧪 {items.length === 1 ? t("Zeff repaired something by itself") : t("Zeff repaired {n} things by itself", { n: items.length })}</div>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">{t("On trial: kept after a quiet week, rolled back if it fails again.")}</p>
      <ul className="space-y-2">
        {items.map((p) => (
          <li key={p.id} className="space-y-1">
            <Link href={`/problems#problem-${p.id}`} className="block font-medium hover:underline">
              {p.title}
            </Link>
            {p.reply && <p className="line-clamp-3 text-xs text-zinc-600 dark:text-zinc-400">{p.reply}</p>}
            <div className="flex gap-1.5">
              <button type="button" className="btn btn-sm btn-primary" disabled={pending} onClick={() => act(() => keepRepairAction(p.id))}>
                {t("Keep it")}
              </button>
              <button type="button" className="btn btn-sm" disabled={pending} onClick={() => act(() => rollBackRepairAction(p.id))}>
                {t("Roll back")}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
