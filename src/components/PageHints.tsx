"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useT } from "@/components/I18nProvider";
import { usePagePathname } from "@/lib/use-page-pathname";
import { routeName } from "@/lib/usage/shared";

type PageHint = { id: number; text: string; href: string | null; label: string | null };

const post = (body: unknown): Promise<{ hints?: PageHint[] } | null> =>
  fetch("/api/hints", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    .then((r) => (r.ok ? (r.json() as Promise<{ hints?: PageHint[] }>) : null))
    .catch(() => null);

/**
 * The hints flows left for you on this page (lib/hints, docs/hints.md): a short note each, with at most one link, in the corner
 * until you close it. A hint never does anything by itself. Asked for once per page you open.
 */
function Hints() {
  const t = useT();
  const path = usePagePathname();
  const params = useParams();
  const query = useSearchParams();
  const { name, ref, slug = "" } = routeName(path, params ?? {}, query ?? undefined);
  // (the hints, with the page they are of: those of the page before are never shown on the next)
  const [got, setGot] = useState<{ of: string; hints: PageHint[] }>({ of: "", hints: [] });
  const of = `${name}|${ref}|${slug}`;
  useEffect(() => {
    let over = false;
    void post({ page: name, ref, ...(slug ? { slug } : {}) }).then((r) => {
      if (!over) setGot({ of: `${name}|${ref}|${slug}`, hints: Array.isArray(r?.hints) ? r.hints : [] });
    });
    return () => {
      over = true;
    };
  }, [name, ref, slug]);
  const hints = got.of === of ? got.hints : [];
  if (!hints.length) return null;
  const close = (id: number) => {
    setGot((g) => ({ ...g, hints: g.hints.filter((h) => h.id !== id) }));
    void post({ dismiss: id });
  };
  return (
    // (above the corner itself: the Workspace sidebar's assistant button stays reachable under it)
    <div className="fixed bottom-20 left-4 z-40 flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col gap-2 print:hidden">
      {hints.map((h) => (
        <div key={h.id} role="note" className="card flex items-start gap-2 p-3 shadow-xl">
          <span aria-hidden className="text-lg">
            💡
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm text-zinc-700 dark:text-zinc-300">{h.text}</p>
            {h.href && (
              <Link href={h.href} className="text-sm text-indigo-600 hover:underline dark:text-indigo-400">
                {h.label || t("Show me")} →
              </Link>
            )}
          </div>
          <button type="button" className="icon-btn size-6" title={t("Close — don't show this again")} aria-label={t("Close — don't show this again")} onClick={() => close(h.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

/** (useSearchParams needs a Suspense boundary of its own: it must never hold back the page.) */
export function PageHints() {
  return (
    <Suspense fallback={null}>
      <Hints />
    </Suspense>
  );
}
