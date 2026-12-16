"use client";

import { useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { bookTicketTimeAction } from "../actions/ai";
import { parsedTemplate, renderTemplate } from "../card-template";
import { cellText, dueTone, type Property, type Row } from "../model";
import { scopeFor } from "./card-editor";
import { TemplateBody } from "./card-template";
import { JobCard } from "./job-card";
import { AssignToMe, CardKey, CardLead, CardTodos, extrasOf, SendToAgent, SubtaskBadge } from "./card-extras";
import { CellView, type CellCtx } from "./cells";

/**
 * A row as a card (the gallery and the board), made to look right for any shape of data: a cover when a URL property holds
 * a picture, the title, the choices (select/status/tags) as chips, one passage of text, the other values as small
 * label/value pairs (or one quiet line on a board), checked boxes as badges — only what has a value, the rest counted ("+3").
 */

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
/** A property that is meant to hold a picture (by its name): any address in it is one. */
const PICTURE_NAME = /image|cover|thumb|poster|photo|picture|bild|foto|imagen/i;

type Kind = "chip" | "flag" | "text" | "meta";
const kindOf = (p: Property): Kind => (p.type === "select" || p.type === "status" || p.type === "multi_select" ? "chip" : p.type === "checkbox" ? "flag" : p.type === "text" || p.type === "ai" ? "text" : "meta");

const filled = (p: Property, row: Row): boolean => {
  const v = row.cells[p.id];
  if (p.type === "checkbox") return v === true;
  if (v === undefined || v === null || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
};

/**
 * The first URL cell that holds a picture: the card's cover - of any property of the database, a hidden one too (a feed's "Image"
 * is not shown as text on the card, it is its cover). A picture is an address with an image ending (its query left out), or
 * whatever a property named like a picture holds (Image, Cover, Photo ...).
 */
function coverOf(props: Property[], row: Row): { prop: Property; src: string } | null {
  for (const p of props) {
    const v = row.cells[p.id];
    if (p.type !== "url" || typeof v !== "string" || !/^https?:\/\//i.test(v.trim())) continue;
    const src = v.trim();
    if (PICTURE_NAME.test(p.name) || IMAGE.test(src.split(/[?#]/)[0])) return { prop: p, src };
  }
  return null;
}

export function RowCard({ row, visible, all, ctx, mode, template }: { row: Row; visible: Property[]; /** Every property of the database: a cover may be one that is not shown. */ all?: Property[]; ctx: CellCtx; mode: "gallery" | "board"; /** The view's card template: how this card looks instead of the automatic one. */ template?: string }) {
  const t = useT();
  const gallery = mode === "gallery";
  const cover = coverOf(all ?? visible, row);
  // A job's card on its board: short — its own fields (the instruction, the result, the reports, the plan …) are in its detail view.
  const job = !gallery && !!ctx.data.extras?.jobs?.[row.id];
  const x = extrasOf(ctx.data, row.id);
  // (said once: the ticket's key stands in the title, a job's Jira status on its Jira badge — not again as a plain value under it)
  const jiraAt = job ? ctx.data.extras?.jobs?.[row.id]?.jiraAt : null;
  const twice = (p: Property) => {
    const v = typeof row.cells[p.id] === "string" ? String(row.cells[p.id]).trim() : null;
    return !!v && ((!gallery && !!x.key && v === x.key) || (!!jiraAt && v === jiraAt.status));
  };
  const props = visible.filter((p) => p.id !== cover?.prop.id && filled(p, row) && !(job && p.id.startsWith("job_")) && !twice(p));
  const chips = props.filter((p) => kindOf(p) === "chip");
  const flags = props.filter((p) => kindOf(p) === "flag");
  // The one passage of text: the longest text value, when it is long enough to be a passage (shorter ones are plain facts: a director, a place).
  const len = (p: Property) => cellText(p, row.cells[p.id]).length;
  const text = props.filter((p) => kindOf(p) === "text" && len(p) >= 40).sort((a, b) => len(b) - len(a))[0];
  const metaAll = props.filter((p) => kindOf(p) === "meta" || (kindOf(p) === "text" && p !== text));
  const metaMax = gallery ? 4 : 3;
  const meta = metaAll.slice(0, metaMax);
  const more = metaAll.length - meta.length;
  // The view's own card template (a template with an error is not used: the automatic card shows, the editor says what is wrong).
  const tpl = template ? parsedTemplate(template) : null;
  if (tpl && !tpl.errors.length) {
    const scope = scopeFor(row, ctx.data, all ?? visible, x.key);
    return (
      <>
        <TemplateBody nodes={renderTemplate(tpl.nodes, scope).nodes} />
        {!gallery && x.key && ctx.data.extras?.agentButton && !ctx.data.extras.agentJobs?.[row.id] && <SendToAgent ticket={x.key} />}
        {!gallery && x.key && ctx.data.extras?.todosOn && <CardTodos k={x.key} ticket={x.ticket} />}
        {!gallery && ctx.data.extras?.jobs?.[row.id] && <JobCard rowId={row.id} panel={ctx.data.extras.jobs[row.id]} todosShown={!!x.key && !!ctx.data.extras.todosOn} />}
        {!gallery && ctx.data.extras?.agentJobs?.[row.id] && <AgentJobChip job={ctx.data.extras.agentJobs[row.id]} />}
      </>
    );
  }
  // A date's alarm (as Kanban's ⏰): red past it, amber on the day — none once the row is done.
  const status = ctx.data.schema.properties.find((p) => p.type === "status");
  const done = !!status && status.options?.find((o) => o.id === row.cells[status.id])?.group === "done";
  const today = new Date().toLocaleDateString("sv-SE");
  const tone = (p: Property) => (p.type === "date" ? dueTone(row.cells[p.id], today, done) : null);
  return (
    <>
      {cover && (
        // eslint-disable-next-line @next/next/no-img-element -- a picture from anywhere on the web, shown as it is
        <img src={cover.src} alt="" loading="lazy" className={`ws-card-cover ${gallery ? "aspect-[16/10]" : "aspect-[16/8]"}`} onError={(e) => (e.currentTarget.style.display = "none")} />
      )}
      <div className={`ws-card-title ${gallery ? "" : "pr-5"}`}>
        {row.icon && <span aria-hidden>{row.icon}</span>}
        <span className="min-w-0 flex-1 break-words">{row.title || <span className="text-zinc-400">{t("Untitled")}</span>}</span>
        {ctx.data.extras?.links?.[row.id] && (
          <span className="ws-chip shrink-0" data-kind="link" title={t("Linked to “{title}” in {board} — it follows changes there.", { title: ctx.data.extras.links[row.id].sourceTitle, board: ctx.data.extras.links[row.id].sourceDb })}>
            🔗
          </span>
        )}
        {!gallery && <CardKey k={x.key} />}
      </div>
      {job ? <div className="line-clamp-2"><CardLead ticket={x.ticket} /></div> : <CardLead ticket={x.ticket} />}
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {chips.map((p) => (
            <CellView key={p.id} p={p} row={row} ctx={ctx} />
          ))}
        </div>
      )}
      {text && <p className={`ws-card-text ${gallery ? "line-clamp-3" : "line-clamp-2"}`}>{cellText(text, row.cells[text.id])}</p>}
      {meta.length > 0 &&
        (gallery ? (
          <dl className="ws-card-meta">
            {meta.map((p) => (
              <div key={p.id} className="min-w-0">
                <dt>{p.name}</dt>
                <dd className="truncate" data-due={tone(p) ?? undefined}>
                  {tone(p) && <span aria-hidden>⏰ </span>}
                  <CellView p={p} row={row} ctx={ctx} />
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
            {meta.map((p) => (
              <span key={p.id} className="inline-flex max-w-full min-w-0 items-center gap-1 truncate" title={p.name} data-due={tone(p) ?? undefined}>
                {tone(p) && <span aria-hidden>⏰</span>}
                <CellView p={p} row={row} ctx={ctx} />
              </span>
            ))}
          </div>
        ))}
      {(flags.length > 0 || more > 0 || !!x.subtasks?.total) && (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <SubtaskBadge s={x.subtasks} />
          {flags.map((p) => (
            <span key={p.id} className="ws-chip" data-kind="flag">
              ✓ {p.name}
            </span>
          ))}
          {more > 0 && (
            <span className="text-zinc-400" title={metaAll.slice(metaMax).map((p) => p.name).join(", ")}>
              +{more}
            </span>
          )}
        </div>
      )}
      {/* A mirrored Jira board's card: "Assign to me" — in Jira and here at once. */}
      {!gallery && x.key && (ctx.data.extras?.source ?? "").startsWith("jira") && <AssignToMe rowId={row.id} assignee={String(row.cells.jiraassignee ?? "")} jiraMe={ctx.data.extras?.jiraMe} />}
      {/* (not sent yet: one click — the ticket onto the agents board, its agent at it) */}
      {!gallery && x.key && ctx.data.extras?.agentButton && !ctx.data.extras.agentJobs?.[row.id] && <SendToAgent ticket={x.key} />}
      {!gallery && !job && x.key && <BookTicketTime ticket={x.key} />}
      {!gallery && x.key && ctx.data.extras?.todosOn && <CardTodos k={x.key} ticket={x.ticket} />}
      {!gallery && ctx.data.extras?.jobs?.[row.id] && <JobCard rowId={row.id} panel={ctx.data.extras.jobs[row.id]} todosShown={!!x.key && !!ctx.data.extras.todosOn} />}
      {!gallery && ctx.data.extras?.agentJobs?.[row.id] && <AgentJobChip job={ctx.data.extras.agentJobs[row.id]} />}
    </>
  );
}

/** On a card that was sent to an agent board: where its job stands — the state, the worker at it, the todos ticked; a click opens the job. */
function AgentJobChip({ job }: { job: import("../jobs").AgentJobChip }) {
  const tone =
    job.state === "Fertig"
      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
      : job.state === "Fehlgeschlagen"
        ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300"
        : job.state === "Rückfrage" || job.state === "Plan prüfen" || job.state === "Zur Prüfung"
          ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
          : job.state === "In Arbeit" || job.state === "Planung"
            ? "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300"
            : "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300";
  const working = job.busy ?? job.runStatus === "running";
  return (
    <a
      href={`/workspace/${job.rowId}`}
      onClick={(e) => e.stopPropagation()}
      title={`${job.board}: ${job.state}${job.run ? ` · ${job.run}${job.runStatus ? ` (${job.runStatus})` : ""}` : ""}`}
      className={`mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-xs font-medium ${tone}`}
    >
      <span aria-hidden>🤖</span>
      {working && <span className="zeff-spinner zeff-spinner-sweep inline-block size-2.5 rounded-full border-2 border-current border-t-transparent" aria-hidden />}
      <span className="truncate">{job.state}</span>
      {job.waiting && <span className="truncate rounded bg-amber-200 px-1 text-amber-900 dark:bg-amber-800 dark:text-amber-100" title={job.waiting}>🔐 {job.waiting}</span>}
      {job.provider && job.provider !== "zeff" && <span className="truncate opacity-80">· {({ copilot: "Copilot", claude: "Claude", codex: "Codex" } as Record<string, string>)[job.provider] ?? job.provider}{job.model ? ` ${job.model}` : ""}</span>}
      {job.todos && (
        <span className="tabular-nums opacity-80">
          ☑ {job.todos.done}/{job.todos.total}
        </span>
      )}
    </a>
  );
}

/** Time on the ticket itself (not on a todo): how long, what — it goes into the ticket's booking suggestion of the day with the todos' time. */
function BookTicketTime({ ticket }: { ticket: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="mt-1 mr-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800"
      disabled={busy}
      aria-busy={busy || undefined}
      title={t("Book time on {ticket} — it goes into the day's booking suggestion with the time of its todos", { ticket })}
      onClick={async (e) => {
        e.stopPropagation();
        const raw = window.prompt(t("Time on {ticket} (minutes, or 1:30)", { ticket }), "30");
        if (!raw) return;
        const m = /^(\d+):(\d{1,2})$/.exec(raw.trim());
        const minutes = m ? Number(m[1]) * 60 + Number(m[2]) : Number(raw.trim().replace(",", "."));
        if (!(minutes > 0)) return toast(t("Minutes, more than 0."), { tone: "error" });
        const note = window.prompt(t("What did you do? (one line)"), "") ?? "";
        setBusy(true);
        const r = await bookTicketTimeAction(ticket, Math.round(minutes), note);
        setBusy(false);
        toast(r.ok ? t("{minutes} min on {ticket} — in {suggestion} ({hours} h)", { minutes: Math.round(minutes), ticket, suggestion: r.suggestion, hours: r.hours }) : r.error, { tone: r.ok ? "ok" : "error" });
      }}
    >
      ⏱ {t("Book time")}
    </button>
  );
}
