"use client";

import { FormError } from "@/components/FormError";
import Link from "next/link";
import { useState, useTransition } from "react";
import { rich } from "@/lib/i18n/rich";
import { createContextAction } from "@/app/actions/contexts";
import { setTeamsResolvedAction } from "@/plugins/teams/server-actions";
import { teamsDay, teamsKindLabel, teamsMarkdown, type TeamsMessageView } from "@/lib/teams/shared";
import { CONTEXT_KIND_STYLE } from "./contextKindStyle";
import { Markdown } from "./Markdown";
import { ResolveToggle } from "./ResolveToggle";
import { useIsClient } from "./useIsClient";
import { formatDayTime, formatFull } from "@/lib/format";
import { useT } from "@/components/I18nProvider";


/** One message: who, where, when, what — the text as Markdown (long ones fold) — and what to do with it. */
function TeamsMessageCard({ m }: { m: TeamsMessageView }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // The HTML → Markdown conversion needs the browser (DOMParser): plain text until then.
  const client = useIsClient();
  const { markdown, pictures } = client ? teamsMarkdown(m.html) : { markdown: m.text, pictures: 0 };
  const long = markdown.length > 600 || markdown.split("\n").length > 10;

  /** A context item (from Teams) with the message — to link to entries from there. */
  const addAsContext = () =>
    start(async () => {
      const fd = new FormData();
      fd.set("kind", "teams");
      fd.set("author", m.senderName ?? "");
      fd.set("date", teamsDay(m.sentAt));
      fd.set("title", m.subject ?? "");
      fd.set("body", markdown + (pictures ? `\n\n_(${pictures === 1 ? "A picture" : `${pictures} pictures`} — see the message in Teams)_` : ""));
      fd.set("linkCount", "1");
      fd.set("link-url-0", m.link);
      const r = await createContextAction(null, null, fd);
      setAdded(r?.ok ? "ok" : (r?.error ?? t("Couldn't add it.")));
    });

  return (
    <article className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500">
        <span className={`rounded px-1.5 py-0.5 font-medium ${CONTEXT_KIND_STYLE.teams}`}>{teamsKindLabel(m, t)}</span>
        {m.senderName && <span className="font-medium text-zinc-700 dark:text-zinc-200">{m.senderName}</span>}
        {m.place && <span>{t("in {place}", { place: m.place })}</span>}
        <span title={formatFull(m.sentAt)}>{formatDayTime(m.sentAt)}</span>
        {m.kind === "mention" && m.isRead === false && <span className="rounded bg-violet-600 px-1.5 py-0.5 text-xs font-semibold text-white">{t("unread")}</span>}
        <span className="ml-auto flex items-center gap-2">
          {m.inContext && <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">✓ {t("in Context")}</span>}
          <ResolveToggle done={!!m.resolvedAt} onChange={(next) => setTeamsResolvedAction(m.key, next)} />
          <a href={m.link} target="_blank" rel="noreferrer" className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
            {t("Open in Teams")} ↗
          </a>
        </span>
      </header>
      {m.subject && <h2 className="mt-1.5 text-sm font-semibold">{m.subject}</h2>}
      <div className="mt-1">
        <div className={`relative ${long && !open ? "max-h-48 overflow-hidden" : ""}`}>
          {markdown ? <Markdown text={markdown} className="text-zinc-700 dark:text-zinc-300" /> : <p className="text-sm text-zinc-400">{t("(no text)")}</p>}
          {long && !open && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-white dark:from-zinc-900" aria-hidden />}
        </div>
        {long && (
          <button type="button" className="mt-0.5 text-xs text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setOpen(!open)}>
            {open ? t("Show less") : t("Show more")}
          </button>
        )}
        {pictures > 0 && <p className="mt-1 text-xs text-zinc-400">{pictures === 1 ? t("A picture — open the message in Teams to see it.") : t("{n} pictures — open the message in Teams to see them.", { n: pictures })}</p>}
      </div>
      <footer className="mt-2 flex flex-wrap items-center gap-2">
        {added === "ok" ? (
          <span className="text-xs text-emerald-600 dark:text-emerald-400">
            {rich(t("Added — find it in <link>Context</link> to link it to entries."), {
              link: (s) => <Link href="/context" className="underline">{s}</Link>,
            })}
          </span>
        ) : (
          <>
            <button type="button" className="btn btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={addAsContext} title={t("Keep it as a context item (from Teams, with its link), to link to entries")}>
              {pending ? t("Adding…") : t("Add as context")}
            </button>
            {added && <FormError className="text-xs">{added}</FormError>}
          </>
        )}
      </footer>
    </article>
  );
}

/** The synced Teams messages, newest first. */
export function TeamsMessageList({ messages }: { messages: TeamsMessageView[] }) {
  return (
    <div className="space-y-3">
      {messages.map((m) => (
        <TeamsMessageCard key={m.key} m={m} />
      ))}
    </div>
  );
}
