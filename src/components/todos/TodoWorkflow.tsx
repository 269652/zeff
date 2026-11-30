"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Modal } from "@/components/Modal";
import { toast } from "@/components/Toaster";
import { AreaToggle } from "@/components/boards/TodoSources";
import { addWorkflowFilesAction, draftWorkflowMailAction, editNeedsAction, generateNeedAction, planWorkflowAction, saveWorkflowMailAction, sendWorkflowMailAction, setNeedDocAction, setWorkflowNoteAction, workflowAction } from "@/app/actions/todo-workflow";
import type { Workflow, WorkflowMail } from "@/lib/todos/workflow";

type Step = "gather" | "compose" | "send" | "done";
const stepOf = (w: Workflow): Step => (w.sentAt ? "done" : w.needs.some((n) => !n.optional && !n.docId) ? "gather" : !w.mail.ready ? "compose" : "send");

/**
 * A todo tackled in guided steps, on its card (lib/todos/workflow.ts): "Plan" unfolds 1. what is needed — drop files in, or have a plugin
 * make one (the debts overview); 2. the mail with them attached, drafted by the AI, yours to edit; 3. checked and sent. Each step opens
 * once the one before is done.
 */
export function TodoWorkflow({ todo, summary }: { todo: number; summary?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [wf, setWf] = useState<Workflow | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const s = (() => {
    try {
      return summary ? (JSON.parse(summary) as { step?: string; done?: number; total?: number }) : {};
    } catch {
      return {};
    }
  })();
  const load = useCallback(async () => {
    const r = await workflowAction(todo);
    if (r.ok) setWf(r.wf);
  }, [todo]);
  useEffect(() => {
    if (open && wf === undefined) void load();
  }, [open, wf, load]);
  const run = async (label: string, fn: () => Promise<{ ok: true; wf: Workflow | null } | { ok: false; error: string }>, ok?: string) => {
    setBusy(label);
    const r = await fn();
    setBusy(null);
    if (!r.ok) return void toast(r.error, { tone: "error" });
    setWf(r.wf);
    if (ok) toast(ok);
  };
  const label = s.step === "done" ? t("Plan · done") : s.total ? t("Plan · {done}/{total}", { done: s.done ?? 0, total: s.total }) : t("Plan");
  return (
    <>
      <AreaToggle open={open} onToggle={() => setOpen(!open)} label={label} tone="violet" title={t("Tackle it here: gather what it needs, the mail with it attached, send")}>
        <span aria-hidden>🧭</span>
      </AreaToggle>
      {open && (
        <span className="order-[9997] mt-1 block basis-full" onClick={(e) => e.stopPropagation()}>
          {wf === undefined ? (
            <span className="block h-20 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />
          ) : !wf ? (
            <span className="flex flex-wrap items-center gap-2 rounded-lg border border-violet-200 bg-violet-50/50 p-3 text-sm dark:border-violet-900 dark:bg-violet-950/20">
              <span className="min-w-0 flex-1">{t("Zeff plans what this todo needs: the documents to gather (and which it can make itself), then the mail that sends them — you check and send.")}</span>
              <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} aria-busy={busy === "plan" || undefined} onClick={() => void run("plan", () => planWorkflowAction(todo))}>
                🧭 {t("Plan the steps")}
              </button>
            </span>
          ) : (
            <Steps wf={wf} todo={todo} busy={busy} run={run} />
          )}
        </span>
      )}
    </>
  );
}

type Run = (label: string, fn: () => Promise<{ ok: true; wf: Workflow | null } | { ok: false; error: string }>, ok?: string) => Promise<void>;

function Steps({ wf, todo, busy, run }: { wf: Workflow; todo: number; busy: string | null; run: Run }) {
  const t = useT();
  const step = stepOf(wf);
  const order: Step[] = ["gather", "compose", "send"];
  const at = step === "done" ? 3 : order.indexOf(step);
  const head = (i: number, title: string) => (
    <div className={`flex items-center gap-2 text-sm font-semibold ${i > at ? "text-zinc-400" : ""}`}>
      <span className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] ${i < at ? "bg-emerald-500 text-white" : i === at ? "bg-violet-600 text-white" : "bg-zinc-200 text-zinc-500 dark:bg-zinc-800"}`}>{i < at ? "✓" : i + 1}</span>
      {title}
      {i > at && <span className="text-xs font-normal">🔒 {t("opens when the step before is done")}</span>}
    </div>
  );
  return (
    <span className="block space-y-3 rounded-lg border border-violet-200 bg-white p-3 dark:border-violet-900 dark:bg-zinc-950">
      <div className="space-y-2">
        {head(0, t("Gather what it needs"))}
        <Gather wf={wf} todo={todo} busy={busy} run={run} />
      </div>
      <div className="space-y-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
        {head(1, t("Draft the mail"))}
        {at >= 1 && <Compose wf={wf} todo={todo} busy={busy} run={run} />}
      </div>
      <div className="space-y-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
        {head(2, t("Check and send"))}
        {at >= 2 && <Review wf={wf} todo={todo} busy={busy} run={run} />}
      </div>
      <div className="flex justify-end">
        <button type="button" className="text-xs text-zinc-500 hover:underline" disabled={!!busy} onClick={() => void run("plan", () => planWorkflowAction(todo), t("Planned again."))}>
          ↻ {t("Plan again")}
        </button>
      </div>
    </span>
  );
}

const docHref = (id: number) => `/api/documents/${id}/file`;

/** A file of the plan: its name — a click shows it in a preview (a picture, a PDF, a text; anything else: open or download it). */
function FileChip({ id, name, className = "" }: { id: number; name: string; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();
  const kind = /^(png|jpe?g|gif|webp|bmp)$/.test(ext) ? "image" : ext === "pdf" ? "pdf" : ext === "txt" ? "text" : /^(mp3|ogg|wav|m4a|opus)$/.test(ext) ? "audio" : "other";
  return (
    <>
      <button type="button" className={`min-w-0 truncate text-left hover:underline ${className}`} title={t("Show {name}", { name })} onClick={() => setOpen(true)}>
        📎 {name}
      </button>
      {open && (
        <Modal title={name} onClose={() => setOpen(false)} wide>
          <div className="max-h-[70vh] overflow-auto rounded-md bg-zinc-50 dark:bg-zinc-900">
            {kind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={docHref(id)} alt={name} className="mx-auto max-h-[68vh] w-auto" />
            ) : kind === "pdf" || kind === "text" ? (
              <iframe src={docHref(id)} title={name} className="h-[68vh] w-full border-0 bg-white" />
            ) : kind === "audio" ? (
              <audio src={docHref(id)} controls className="w-full p-4" />
            ) : (
              <p className="p-4 text-sm text-zinc-500">{t("No preview for this kind of file — open or download it.")}</p>
            )}
          </div>
          <div className="flex justify-end gap-2 text-sm">
            <a href={`${docHref(id)}?open=1`} target="_blank" rel="noreferrer" className="btn btn-sm">
              ↗ {t("Open in a new tab")}
            </a>
            <a href={`${docHref(id)}?download=1`} className="btn btn-sm">
              ⬇ {t("Download")}
            </a>
          </div>
        </Modal>
      )}
    </>
  );
}

function Gather({ wf, todo, busy, run }: { wf: Workflow; todo: number; busy: string | null; run: Run }) {
  const t = useT();
  const [over, setOver] = useState(false);
  const [adding, setAdding] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const upload = async (files: File[]) => {
    if (!files.length) return;
    await run("upload", async () => {
      const { uploadDocuments } = await import("@/plugins/documents/upload");
      const r = await uploadDocuments(files);
      if (!r.ok || !r.documents?.length) return { ok: false as const, error: r.error ?? r.errors?.join(" ") ?? t("The files couldn't be stored.") };
      return addWorkflowFilesAction(todo, r.documents.map((d) => d.id));
    }, t("Added — matched to what it needs."));
  };
  const blockers = (g: string | null) => (g ? (wf.blockers?.[g] ?? []) : []);
  return (
    <div className="space-y-2 pl-7">
      <ul className="space-y-1.5">
        {wf.needs.map((n) => (
          <li key={n.id} className={`rounded-md p-2 text-sm ring-1 ${n.docId ? "bg-emerald-50/60 ring-emerald-200 dark:bg-emerald-950/20 dark:ring-emerald-900" : "bg-zinc-50 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800"}`}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span aria-hidden>{n.docId ? "✅" : n.optional ? "◻️" : "⬜"}</span>
              <span className="min-w-0 flex-1 font-medium">
                {n.label}
                {n.optional && <span className="ml-1 text-xs font-normal text-zinc-500">({t("optional")})</span>}
              </span>
              {n.docId ? (
                <>
                  <FileChip id={n.docId} name={n.docName ?? ""} className="max-w-56 text-xs text-indigo-600 dark:text-indigo-400" />
                  <button type="button" className="text-xs text-zinc-400 hover:text-rose-600" title={t("Take it off")} onClick={() => void run("unset", () => setNeedDocAction(todo, n.id, null))}>
                    ×
                  </button>
                </>
              ) : (
                <>
                  {n.generator && (
                    <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === `gen-${n.id}` || undefined} onClick={() => void run(`gen-${n.id}`, () => generateNeedAction(todo, n.id), t("Made and attached."))} title={t("{label} makes it now", { label: n.generatorLabel ?? "" })}>
                      ⚙ {t("Make: {label}", { label: n.generatorLabel ?? "" })}
                    </button>
                  )}
                  {wf.extra.length > 0 && (
                    <select className="input max-w-48 text-xs" value="" aria-label={t("Use a file")} onChange={(e) => e.target.value && void run("pick", () => setNeedDocAction(todo, n.id, Number(e.target.value)))}>
                      <option value="">{t("Use a dropped file …")}</option>
                      {wf.extra.map((x) => (
                        <option key={x.docId} value={x.docId}>
                          {x.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <button type="button" className="text-xs text-zinc-400 hover:text-rose-600" title={t("Not needed")} onClick={() => void run("rm", () => editNeedsAction(todo, { remove: n.id }))}>
                    ×
                  </button>
                </>
              )}
            </div>
            {n.why && <div className="mt-0.5 pl-6 text-xs text-zinc-500">{n.why}</div>}
            {!n.docId && blockers(n.generator).length > 0 && (
              <div className="mt-1 ml-6 rounded bg-amber-50 px-2 py-1 text-xs text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
                ⚠ {t("Do this first, so the figures are right:")}
                <ul className="mt-0.5 list-disc pl-4">
                  {blockers(n.generator).map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        ))}
      </ul>
      {wf.extra.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
          <span>{t("Also attached:")}</span>
          {wf.extra.map((x) => (
            <FileChip key={x.docId} id={x.docId} name={x.name} className="rounded bg-zinc-100 px-1.5 py-0.5 dark:bg-zinc-800" />
          ))}
        </div>
      )}
      <div
        className={`flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed p-4 text-center text-sm transition-colors ${over ? "border-violet-400 bg-violet-50 dark:bg-violet-950/30" : "border-zinc-300 text-zinc-500 dark:border-zinc-700"}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void upload([...e.dataTransfer.files]);
        }}
      >
        {busy === "upload" ? (
          <span className="flex items-center gap-2">
            <span className="zeff-spinner zeff-spinner-sweep inline-block size-3.5 rounded-full border-2 border-current border-t-transparent" aria-hidden /> {t("Storing and matching …")}
          </span>
        ) : (
          <>
            <span>📥 {t("Drop your documents here — Zeff recognises what each one is")}</span>
            <button type="button" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => input.current?.click()}>
              {t("or choose files")}
            </button>
          </>
        )}
        <input ref={input} type="file" multiple className="hidden" onChange={(e) => void upload([...(e.target.files ?? [])])} />
      </div>
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (adding.trim()) void run("add", () => editNeedsAction(todo, { add: adding }), undefined).then(() => setAdding(""));
        }}
      >
        <input className="input flex-1 text-xs" value={adding} placeholder={t("Another document it needs …")} aria-label={t("Another document it needs")} onChange={(e) => setAdding(e.target.value)} />
        <button type="submit" className="btn btn-sm" disabled={!adding.trim()} title={t("Adds a document to gather — the next step opens once each one is there")}>
          + {t("Document")}
        </button>
      </form>
      <MailNote wf={wf} todo={todo} run={run} />
    </div>
  );
}

/** Your instructions for the mail — what to propose, the tone, what to leave out: the draft follows them; they never hold a step. Saved as you leave the field. */
function MailNote({ wf, todo, run }: { wf: Workflow; todo: number; run: Run }) {
  const t = useT();
  const [note, setNote] = useState(wf.note ?? "");
  useEffect(() => setNote(wf.note ?? ""), [wf.note]);
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300">✍️ {t("Instructions for the mail")}</span>
      <textarea
        className="input w-full text-sm"
        rows={2}
        value={note}
        placeholder={t("e.g. propose 200 € a month, on the 24th — the draft follows it")}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => note !== (wf.note ?? "") && void run("note", () => setWorkflowNoteAction(todo, note), t("Saved — the draft follows it."))}
      />
    </label>
  );
}

function Compose({ wf, todo, busy, run }: { wf: Workflow; todo: number; busy: string | null; run: Run }) {
  const t = useT();
  const [m, setM] = useState<WorkflowMail>(wf.mail);
  const [note, setNote] = useState("");
  useEffect(() => setM(wf.mail), [wf.mail]);
  const files = [...wf.needs.flatMap((n) => (n.docId ? [{ id: n.docId, name: n.docName ?? `doc:${n.docId}` }] : [])), ...wf.extra.map((x) => ({ id: x.docId, name: x.name }))];
  const changed = JSON.stringify(m) !== JSON.stringify(wf.mail);
  if (!wf.mail.body && !busy)
    return (
      <div className="pl-7">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void run("draft", () => draftWorkflowMailAction(todo))}>
          ✍️ {t("Draft the mail with the documents")}
        </button>
      </div>
    );
  return (
    <div className="space-y-2 pl-7">
      {busy === "draft" && !wf.mail.body ? (
        <div className="flex items-center gap-2 text-sm text-zinc-500">
          <span className="zeff-spinner zeff-spinner-sweep inline-block size-3.5 rounded-full border-2 border-current border-t-transparent" aria-hidden /> {t("The AI drafts the mail …")}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg ring-1 ring-zinc-200 dark:ring-zinc-800">
          {(
            [
              ["to", t("To")],
              ["cc", t("Cc")],
              ["subject", t("Subject")],
            ] as const
          ).map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 border-b border-zinc-200 px-3 py-1.5 text-sm dark:border-zinc-800">
              <span className="w-16 shrink-0 text-xs text-zinc-500">{l}</span>
              <input className="min-w-0 flex-1 bg-transparent outline-none" value={m[k]} onChange={(e) => setM({ ...m, [k]: e.target.value })} />
            </label>
          ))}
          <textarea className="block min-h-64 w-full resize-y bg-transparent px-3 py-2 text-sm leading-relaxed outline-none" value={m.body} onChange={(e) => setM({ ...m, body: e.target.value })} aria-label={t("Text")} />
          <div className="flex flex-wrap gap-1.5 border-t border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
            {files.map((f) => {
              const on = m.attachments.includes(f.id);
              return (
                <span key={f.id} className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-xs ring-1 ${on ? "bg-white ring-zinc-300 dark:bg-zinc-950 dark:ring-zinc-700" : "text-zinc-400 ring-zinc-200 dark:ring-zinc-800"}`}>
                  <input type="checkbox" className="size-3" checked={on} aria-label={t("Attach {name}", { name: f.name })} title={on ? t("Attached — untick to leave it out") : t("Not attached — tick to attach")} onChange={() => setM({ ...m, attachments: on ? m.attachments.filter((x) => x !== f.id) : [...m.attachments, f.id] })} />
                  <FileChip id={f.id} name={f.name} className={on ? "" : "line-through"} />
                </span>
              );
            })}
            {!files.length && <span className="text-xs text-zinc-500">{t("No attachments.")}</span>}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <input className="input min-w-48 flex-1 text-xs" value={note} placeholder={t("What should be different? (the AI writes it again)")} onChange={(e) => setNote(e.target.value)} />
        <button type="button" className="btn btn-sm" disabled={!!busy} aria-busy={busy === "draft" || undefined} onClick={() => void run("draft", () => draftWorkflowMailAction(todo, note || undefined)).then(() => setNote(""))}>
          ✨ {t("Draft again")}
        </button>
        {changed && (
          <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void run("save", () => saveWorkflowMailAction(todo, m), t("Saved."))}>
            {t("Save")}
          </button>
        )}
        <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || !m.to.trim() || !m.body.trim()} onClick={() => void run("ready", () => saveWorkflowMailAction(todo, { ...m, ready: true }))}>
          {t("Check it →")}
        </button>
      </div>
    </div>
  );
}

function Review({ wf, todo, busy, run }: { wf: Workflow; todo: number; busy: string | null; run: Run }) {
  const t = useT();
  const files = [...wf.needs.flatMap((n) => (n.docId ? [{ id: n.docId, name: n.docName ?? "" }] : [])), ...wf.extra.map((x) => ({ id: x.docId, name: x.name }))].filter((f) => wf.mail.attachments.includes(f.id));
  if (wf.sentAt) return <div className="pl-7 text-sm text-emerald-700 dark:text-emerald-400">✓ {wf.sentWhat ?? t("Sent.")}</div>;
  return (
    <div className="space-y-2 pl-7">
      <div className="rounded-lg bg-zinc-50 p-3 text-sm ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800">
        <div>
          <span className="text-zinc-500">{t("To")}:</span> <b>{wf.mail.to}</b>
          {wf.mail.cc && (
            <>
              {" "}
              · <span className="text-zinc-500">{t("Cc")}:</span> {wf.mail.cc}
            </>
          )}
        </div>
        <div>
          <span className="text-zinc-500">{t("Subject")}:</span> {wf.mail.subject}
        </div>
        <div className="mt-2 max-h-56 overflow-y-auto border-t border-zinc-200 pt-2 whitespace-pre-wrap dark:border-zinc-800">{wf.mail.body}</div>
        <div className="mt-2 flex flex-wrap gap-1.5 border-t border-zinc-200 pt-2 dark:border-zinc-800">
          {files.map((f) => (
            <FileChip key={f.id} id={f.id} name={f.name} className="rounded bg-white px-1.5 py-0.5 text-xs ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-700" />
          ))}
          {!files.length && <span className="text-xs text-amber-700">{t("No attachments.")}</span>}
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void run("back", () => saveWorkflowMailAction(todo, { ready: false }))}>
          ← {t("Edit")}
        </button>
        {wf.channel === "none" ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void navigator.clipboard.writeText(`${t("To")}: ${wf.mail.to}\n${t("Subject")}: ${wf.mail.subject}\n\n${wf.mail.body}`).then(() => toast(t("Copied — attach the files and send it from your mail program.")))}
          >
            📋 {t("Copy the mail")}
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} aria-busy={busy === "send" || undefined} onClick={() => void run("send", () => sendWorkflowMailAction(todo), t("Sent — the todo is done."))}>
            ✉️ {t("Approve and send")} ({wf.channel === "gmail" ? "Gmail" : t("mail account")})
          </button>
        )}
      </div>
    </div>
  );
}
