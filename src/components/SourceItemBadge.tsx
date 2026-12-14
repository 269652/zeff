"use client";

import { useT } from "@/components/I18nProvider";
import { SourceCard } from "@/components/SourceCard";
import { formatDateTime } from "@/lib/format";
import { sourceItemDone, type SourceItemView } from "@/lib/source-items-shared";

/** The round tile's mark: a link. */
function LinkMark() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
      <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
    </svg>
  );
}

const stateClass = (i: SourceItemView) => (sourceItemDone(i) ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : undefined);

/** What a connector made a todo for (a pull request, an issue, a task elsewhere) as a small card: where, its state, title, who, its first lines, a link. */
export function SourceItemBadge({ i, className = "", expanded = false, onToggle }: { i: SourceItemView; className?: string; expanded?: boolean; onToggle?: () => void }) {
  const t = useT();
  return (
    <SourceCard
      tone="zinc"
      icon={<LinkMark />}
      kind={i.site || t("Connector")}
      state={i.state ? { text: i.state, className: stateClass(i) } : undefined}
      title={i.title || i.ref}
      sub={i.author ?? undefined}
      snippet={i.excerpt || undefined}
      when={i.at ? formatDateTime(i.at) : undefined}
      href={i.url ?? undefined}
      hrefTitle={i.url ? t("Open where it lives") : undefined}
      expanded={expanded}
      onToggle={onToggle}
      className={className}
    />
  );
}

/** Its card in full: what the connector said of it, and where it opens. */
export function SourceItemDetails({ i }: { i: SourceItemView }) {
  const t = useT();
  return (
    <div className="space-y-1.5 rounded-lg border border-zinc-200 bg-white p-3 text-sm shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex items-baseline justify-between gap-2">
        <p className="min-w-0 font-medium break-words">{i.title || i.ref}</p>
        <span className="shrink-0 text-xs text-zinc-400">{[i.site, i.state].filter(Boolean).join(" · ")}</span>
      </div>
      {(i.author || i.at) && <p className="text-xs text-zinc-500">{[i.author, i.at ? formatDateTime(i.at) : ""].filter(Boolean).join(" · ")}</p>}
      {i.excerpt && <p className="whitespace-pre-line text-zinc-700 dark:text-zinc-300">{i.excerpt}</p>}
      {i.url && (
        <a href={i.url} target="_blank" rel="noreferrer" className="inline-block text-xs text-indigo-600 hover:underline dark:text-indigo-400">
          {t("Open where it lives")} ↗
        </a>
      )}
    </div>
  );
}
