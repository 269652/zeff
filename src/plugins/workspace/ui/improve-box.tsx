"use client";

import { useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { clickRun, runFlowShared } from "./view-flows";

type OfferView = { key: string; kind: string; subject: string; title: string; intent: string; safety: string; label: string; href?: string; rule: string };

const SAFETY_TIP: Record<string, string> = {
  none: "Shows only",
  trial: "Changes what was built in Zeff, as one Undo",
  review: "A proposal — nothing changes until you apply it",
  click: "Only on your click",
};

/**
 * A view's <improve>: what can be done about a part now (the RSI layer's offers, rsi.offers — read by itself), each with its button
 * (rsi.act — your click, within the offer's safety). Nothing is going on: nothing shown (or empty= when given).
 */
export function ImproveBox({ subject, title, empty, limit }: { subject?: string; title?: string; empty?: string; limit: number }) {
  const t = useT();
  const [list, setList] = useState<OfferView[] | null>(null);
  const [said, setSaid] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [round, setRound] = useState(0);
  useEffect(() => {
    let on = true;
    void runFlowShared("rsi.offers", subject ? { subject } : {}, { user: true }).then((r) => {
      if (!on) return;
      const out = r.ok ? ((r.output as { offers?: OfferView[] } | null)?.offers ?? []) : [];
      setList(out);
    });
    return () => void (on = false);
  }, [subject, round]);
  if (!list) return null;
  if (!list.length) return empty ? <p className="text-xs text-zinc-500">{empty}</p> : null;
  return (
    <div className="space-y-1 rounded-md p-2 text-sm ring-1 ring-amber-200 dark:ring-amber-900" data-improve>
      <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">{title || t("✨ Improve")}</div>
      <ul className="space-y-1">
        {list.slice(0, limit).map((o) => (
          <li key={o.key} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate" title={o.rule}>
              {o.href ? (
                <a href={o.href} className="hover:underline">
                  {o.title}
                </a>
              ) : (
                o.title
              )}
            </span>
            {said[o.key] ? (
              <span className="text-xs text-zinc-500">{said[o.key]}</span>
            ) : (
              <button
                type="button"
                className="btn-secondary px-2 py-0.5 text-xs"
                disabled={!!busy}
                title={t(SAFETY_TIP[o.safety] ?? o.safety)}
                onClick={async () => {
                  setBusy(o.key);
                  const r = await clickRun("do", "rsi.act", { key: o.key });
                  setBusy("");
                  const out = (r.ok ? r.output : null) as { message?: string; href?: string } | null;
                  setSaid((s) => ({ ...s, [o.key]: r.ok ? (out?.message ?? t("Done.")) : r.error }));
                  if (r.ok && out?.href && o.intent === "look") window.location.assign(out.href);
                  if (r.ok) setTimeout(() => setRound((n) => n + 1), 1500);
                }}
              >
                {busy === o.key ? "…" : o.label}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
