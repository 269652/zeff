import { getSqlite } from "@/db";
import { runAi } from "@/lib/ai";
import { t } from "@/lib/i18n/server";
import { mailsByKeys } from "@/lib/mail/store";
import { gmailThreadOf, isImapConv } from "@/lib/mail/shared";
import { isInstalled } from "@/plugins/state";
import { addTodoContext, getTodo, setTodoStatus } from "./store";

/**
 * A todo tackled in guided steps (the card's "Plan"): 1. gather what is needed — the documents the AI says the task asks for, dropped in by
 * you or made by a plugin that can (the debts overview of Finances, …); 2. the mail drafted with them attached, edited by you; 3. checked and
 * sent — only on your click, from the account the mail it answers came to. Kept per todo (todo_workflows). Server only.
 */

export type WorkflowNeed = {
  id: string;
  label: string;
  why: string;
  /** Not strictly needed: the next step opens without it. */
  optional: boolean;
  /** The document that is it (dropped in, made, picked). */
  docId: number | null;
  docName: string | null;
  /** A plugin can make it: its generator ("finances.debts-overview"). */
  generator: string | null;
  generatorLabel: string | null;
};
export type WorkflowMail = { to: string; cc: string; subject: string; body: string; attachments: number[]; ready: boolean };
export type Workflow = {
  todoId: number;
  needs: WorkflowNeed[];
  /** Files dropped in that fit no need (still attachable). */
  extra: { docId: number; name: string }[];
  mail: WorkflowMail;
  /** How it goes out: "imap" / "gmail" (sent from here), "none" (you copy it). */
  channel: "imap" | "gmail" | "none";
  conv: string | null;
  sentAt: string | null;
  sentWhat: string | null;
  plannedAt: string;
  /** What a generator says should be done first (a debt to update before its overview is made). */
  blockers?: Record<string, string[]>;
  /** Your instructions for the mail ("propose 200 € a month, on the 24th") — what the draft follows; never a step to gather. */
  note?: string;
};

let made = false;
function db() {
  const d = getSqlite();
  if (!made) {
    d.exec("create table if not exists todo_workflows (todo_id integer primary key, data text not null, updated_at text not null)");
    made = true;
  }
  return d;
}

export function getWorkflow(todoId: number): Workflow | null {
  const r = db().prepare("select data from todo_workflows where todo_id = ?").get(todoId) as { data: string } | undefined;
  if (!r) return null;
  try {
    return JSON.parse(r.data) as Workflow;
  } catch {
    return null;
  }
}

function save(w: Workflow): Workflow {
  db().prepare("insert into todo_workflows (todo_id, data, updated_at) values (?, ?, ?) on conflict(todo_id) do update set data = excluded.data, updated_at = excluded.updated_at").run(w.todoId, JSON.stringify(w), new Date().toISOString());
  return w;
}

/** The step it is at: gather (a need without its document) → compose (the mail not checked yet) → send → done. */
export function stepOf(w: Workflow): "gather" | "compose" | "send" | "done" {
  if (w.sentAt) return "done";
  if (w.needs.some((n) => !n.optional && !n.docId)) return "gather";
  if (!w.mail.ready) return "compose";
  return "send";
}

/** What the card shows of each todo's plan: its step and how far (none: not planned). */
export function workflowSummaries(todoIds: number[]): Map<number, { step: string; done: number; total: number }> {
  const out = new Map<number, { step: string; done: number; total: number }>();
  if (!todoIds.length) return out;
  const rows = db().prepare(`select todo_id, data from todo_workflows where todo_id in (${todoIds.map(() => "?").join(",")})`).all(...todoIds) as { todo_id: number; data: string }[];
  for (const r of rows)
    try {
      const w = JSON.parse(r.data) as Workflow;
      const step = stepOf(w);
      out.set(r.todo_id, { step, done: step === "gather" ? 0 : step === "compose" ? 1 : step === "send" ? 2 : 3, total: 3 });
    } catch {
      // (unreadable: as if not planned)
    }
  return out;
}

/** The messages a todo is about: the newest mail (where a reply goes) and the conversation as text. */
function sourceOf(todoId: number): { mail: ReturnType<typeof mailsByKeys> extends Map<string, infer M> ? M : never; history: string } | null {
  const todo = getTodo(todoId);
  if (!todo) return null;
  const refs = [...todo.refs, ...todo.mailRefs].filter((r) => r.startsWith("mail:")).map((r) => r.slice(5));
  const mails = [...mailsByKeys(refs).values()].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  if (!mails.length) return null;
  const history = mails
    .slice(0, 6)
    .reverse()
    .map((m) => `${m.receivedAt.slice(0, 16).replace("T", " ")} ${m.fromName ?? m.fromEmail ?? "?"} — Betreff „${m.subject}“:\n${m.preview.slice(0, 2500)}`)
    .join("\n\n");
  return { mail: mails[0], history };
}

async function generators(): Promise<{ id: string; label: string; describe: string }[]> {
  if (!isInstalled("documents")) return [];
  await import("@/plugins/contributions");
  return (await import("@/plugins/documents/generators")).listGenerators();
}

async function docsOf(todoId: number): Promise<{ id: number; name: string; text: string }[]> {
  const todo = getTodo(todoId);
  if (!todo || !isInstalled("documents")) return [];
  const { docsByRefs, documentText } = await import("@/plugins/documents/store");
  return [...docsByRefs(todo.refs).values()].map((d) => ({ id: d.id, name: d.name, text: documentText(d.id).slice(0, 1500) }));
}

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    needs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "Was gebraucht wird, kurz (z. B. „Gehaltsnachweise der letzten 3 Monate“)" },
          why: { type: "string", description: "Wofür, ein Halbsatz" },
          optional: { type: "boolean" },
          generator: { type: "string", description: "Die Kennung eines Erzeugers aus der Liste, der genau das erstellt — sonst leer" },
          have: { type: "string", description: "Die Kennung eines schon angehängten Dokuments (doc:12), das es ist — sonst leer" },
        },
        required: ["label", "why"],
      },
    },
    to: { type: "string", description: "Empfänger der Antwort (Mail-Adresse)" },
    subject: { type: "string" },
  },
  required: ["needs", "to", "subject"],
};

/** The plan made (again): what the task needs, matched to what can be made and what is attached; the mail's recipient and subject. */
export async function planWorkflow(todoId: number): Promise<Workflow> {
  const todo = getTodo(todoId);
  if (!todo) throw new Error(t("That todo doesn't exist."));
  const src = sourceOf(todoId);
  const gens = await generators();
  const docs = await docsOf(todoId);
  const prompt = [
    "Ich will dieses Todo direkt erledigen. Plane, welche Unterlagen ich dafür brauche (Nachweise, Aufstellungen, Belege), damit ich danach eine vollständige Antwort-Mail mit allen Anhängen schicken kann.",
    "Liste nur, was die Aufgabe oder die Nachricht wirklich verlangt — jede Unterlage als eigener Punkt (nicht „alle Nachweise“, sondern „Gehaltsnachweise …“, „Aufstellung der Verbindlichkeiten …“). Kann ein Erzeuger aus der Liste genau so eine Unterlage erstellen, gib seine Kennung unter generator an. Ist schon ein angehängtes Dokument genau diese Unterlage, gib es unter have an. Was nur hilfreich, aber nicht verlangt ist: optional.",
    "Dazu der Empfänger (die Adresse, von der die Nachricht kam, wenn nicht anders verlangt — geht es um ein Schreiben/Dokument, die Mail-Adresse des Absenders daraus) und ein Betreff (bei einer Antwort „Re: …“, immer mit Aktenzeichen, falls eins genannt ist).",
    "",
    `# Todo\n${todo.text}${todo.due ? ` (Frist ${todo.due})` : ""}`,
    todo.userNotes.length ? `# Meine Notizen\n${todo.userNotes.map((n) => `- ${n.text}`).join("\n")}` : "",
    src ? `# Die Nachricht(en), um die es geht\n${src.history}` : "",
    docs.length ? `# Schon angehängte Dokumente\n${docs.map((d) => `[doc:${d.id}] ${d.name}${d.text ? ` — ${d.text.slice(0, 300).replace(/\s+/g, " ")}` : ""}`).join("\n")}` : "",
    `# Erzeuger, die Unterlagen auf Knopfdruck erstellen\n${gens.map((g) => `${g.id}: ${g.label} — ${g.describe}`).join("\n") || "(keine)"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const a = await runAi<{ needs?: { label?: string; why?: string; optional?: boolean; generator?: string; have?: string }[]; to?: string; subject?: string }>(prompt, PLAN_SCHEMA, { task: "todo-workflow", timeoutMs: 3 * 60000, maxBudgetUsd: 0.3 });
  const had = getWorkflow(todoId);
  const needs: WorkflowNeed[] = (a.output?.needs ?? []).slice(0, 12).flatMap((n, i) => {
    const label = String(n.label ?? "").trim().slice(0, 160);
    if (!label) return [];
    const gen = gens.find((g) => g.id === n.generator);
    const have = /^doc:(\d+)$/.exec(String(n.have ?? ""));
    const doc = have ? docs.find((d) => d.id === Number(have[1])) : undefined;
    // (a need of the earlier plan with the same name keeps its document)
    const kept = had?.needs.find((x) => x.label.toLowerCase() === label.toLowerCase() && x.docId);
    return [{ id: `n${i + 1}`, label, why: String(n.why ?? "").slice(0, 240), optional: !!n.optional, docId: kept?.docId ?? doc?.id ?? null, docName: kept?.docName ?? doc?.name ?? null, generator: gen?.id ?? null, generatorLabel: gen?.label ?? null }];
  });
  const conv = src?.mail.convId ?? null;
  const channel: Workflow["channel"] = conv ? (isImapConv(conv) && isInstalled("imap-mail") ? "imap" : gmailThreadOf(conv) && isInstalled("gmail") ? "gmail" : "none") : await newMailChannel();
  const w: Workflow = {
    todoId,
    needs,
    extra: had?.extra ?? [],
    ...(had?.note ? { note: had.note } : {}),
    mail: had?.mail ?? { to: String(a.output?.to ?? src?.mail.fromEmail ?? "").trim(), cc: "", subject: String(a.output?.subject ?? (src ? `Re: ${src.mail.subject}` : todo.text)).slice(0, 200), body: "", attachments: [], ready: false },
    channel,
    conv,
    sentAt: null,
    sentWhat: null,
    plannedAt: new Date().toISOString(),
  };
  return save(await withBlockers(w));
}

/** A new mail (the todo answers no mail — a letter, say): from the mail account (IMAP) if there is one, else Gmail if it may write, else none (you copy it). */
async function newMailChannel(): Promise<Workflow["channel"]> {
  try {
    if (isInstalled("imap-mail") && (await import("@/plugins/imap-mail/config")).mailAccounts().length) return "imap";
    if (isInstalled("gmail") && (await import("@/lib/google/gmail-write")).gmailCanWrite()) return "gmail";
  } catch {
    // (not set up)
  }
  return "none";
}

/** What the generators of its needs say should be done first (a debt to update before its overview is made). */
async function withBlockers(w: Workflow): Promise<Workflow> {
  const ids = [...new Set(w.needs.flatMap((n) => (n.generator ? [n.generator] : [])))];
  if (!ids.length) return { ...w, blockers: {} };
  const { generatorBlockers } = await import("@/plugins/documents/generators");
  return { ...w, blockers: Object.fromEntries(ids.map((id) => [id, generatorBlockers(id)])) };
}

function need(w: Workflow, needId: string): WorkflowNeed {
  const n = w.needs.find((x) => x.id === needId);
  if (!n) throw new Error(t("That step isn't in the plan (any more)."));
  return n;
}

/** A document put on a need (null: taken off) — it is on the todo too (its context). */
export function setNeedDoc(todoId: number, needId: string, docId: number | null, docName?: string): Workflow {
  const w = getWorkflow(todoId);
  if (!w) throw new Error(t("Plan this todo first."));
  const n = need(w, needId);
  n.docId = docId;
  n.docName = docId ? (docName ?? w.extra.find((e) => e.docId === docId)?.name ?? n.docName) : null;
  if (docId) {
    w.extra = w.extra.filter((e) => e.docId !== docId);
    addTodoContext(todoId, [`doc:${docId}`], "", t("Plan"));
  }
  w.mail.ready = false;
  return save(w);
}

/** Your instructions for the mail (what to propose, the tone …): kept with the plan, followed by every draft — they don't hold a step. */
export function setWorkflowNote(todoId: number, note: string): Workflow {
  const w = getWorkflow(todoId);
  if (!w) throw new Error(t("Plan this todo first."));
  w.note = String(note ?? "").slice(0, 4000);
  return save(w);
}

/** A need added by you (the plan missed it), or one taken out. */
export function editNeeds(todoId: number, change: { add?: string; remove?: string }): Workflow {
  const w = getWorkflow(todoId);
  if (!w) throw new Error(t("Plan this todo first."));
  if (change.add?.trim()) w.needs.push({ id: `u${Date.now().toString(36)}`, label: change.add.trim().slice(0, 160), why: "", optional: false, docId: null, docName: null, generator: null, generatorLabel: null });
  if (change.remove) w.needs = w.needs.filter((n) => n.id !== change.remove);
  return save(w);
}

/** A need made by its plugin (the debts overview as a PDF) — into the documents, onto the need and the todo. */
export async function generateNeed(todoId: number, needId: string): Promise<Workflow> {
  const w = getWorkflow(todoId);
  if (!w) throw new Error(t("Plan this todo first."));
  const n = need(w, needId);
  if (!n.generator) throw new Error(t("Nothing can make this one — drop it in."));
  const { runGenerator } = await import("@/plugins/documents/generators");
  const docs = await runGenerator(n.generator);
  // (several — the last payslips: the first on the need, the others go along as attachments)
  const w2 = setNeedDoc(todoId, needId, docs[0].docId, docs[0].name);
  for (const d of docs.slice(1)) if (!w2.extra.some((e) => e.docId === d.docId)) w2.extra.push({ docId: d.docId, name: d.name });
  if (docs.length > 1) addTodoContext(todoId, docs.slice(1).map((d) => `doc:${d.docId}`), "", t("Plan"));
  return save(w2);
}

const MATCH_SCHEMA = {
  type: "object",
  properties: { matches: { type: "array", items: { type: "object", properties: { doc: { type: "string" }, need: { type: "string", description: "Die Kennung des Punkts (n1 …) — leer, wenn keiner passt" } }, required: ["doc", "need"] } } },
  required: ["matches"],
};

/** Files dropped in (uploaded to the documents already): each put on the need it is (the AI matches name and text) — the rest kept as extra attachments. */
export async function addWorkflowFiles(todoId: number, docIds: number[]): Promise<Workflow> {
  let w = getWorkflow(todoId);
  if (!w) throw new Error(t("Plan this todo first."));
  const { getDocument, documentText } = await import("@/plugins/documents/store");
  const docs = docIds.flatMap((id) => {
    const d = getDocument(id);
    return d ? [{ id, name: d.name, text: documentText(id).slice(0, 1500) }] : [];
  });
  if (!docs.length) return w;
  addTodoContext(todoId, docs.map((d) => `doc:${d.id}`), "", t("Plan"));
  const open = w.needs.filter((n) => !n.docId);
  let matches: { doc?: string; need?: string }[] = [];
  if (open.length)
    try {
      const prompt = [
        "Ordne jede hochgeladene Datei dem Punkt zu, den sie erfüllt (am Namen und Inhalt erkennbar: ein Gehaltsnachweis ist kein Kontoauszug). Passt keiner, need leer. Mehrere Dateien können denselben Punkt erfüllen.",
        `# Punkte\n${open.map((n) => `${n.id}: ${n.label}${n.why ? ` (${n.why})` : ""}`).join("\n")}`,
        `# Dateien\n${docs.map((d) => `doc:${d.id}: ${d.name}${d.text ? ` — ${d.text.replace(/\s+/g, " ").slice(0, 600)}` : ""}`).join("\n")}`,
      ].join("\n\n");
      matches = (await runAi<{ matches?: { doc?: string; need?: string }[] }>(prompt, MATCH_SCHEMA, { task: "todo-workflow", timeoutMs: 2 * 60000, maxBudgetUsd: 0.15 })).output?.matches ?? [];
    } catch {
      // (no AI now: they wait as extra files — put them on a need by hand)
    }
  for (const d of docs) {
    const m = matches.find((x) => x.doc === `doc:${d.id}`);
    const n = m?.need ? w.needs.find((x) => x.id === m.need) : undefined;
    // (a need takes the first file; more of the same kind go along as extra attachments)
    if (n && !n.docId) {
      n.docId = d.id;
      n.docName = d.name;
    } else if (!w.extra.some((e) => e.docId === d.id) && !w.needs.some((x) => x.docId === d.id)) w.extra.push({ docId: d.id, name: d.name });
    if (n && n.docId !== d.id && !w.extra.some((e) => e.docId === d.id)) w.extra.push({ docId: d.id, name: d.name });
  }
  w.mail.ready = false;
  w = save(w);
  return w;
}

const DRAFT_SCHEMA = { type: "object", properties: { subject: { type: "string" }, body: { type: "string" } }, required: ["subject", "body"] };

/** The mail drafted (again): the answer to the message, naming what is attached — `note`: what should be different. */
export async function draftWorkflowMail(todoId: number, note?: string): Promise<Workflow> {
  const w = getWorkflow(todoId);
  const todo = getTodo(todoId);
  if (!w || !todo) throw new Error(t("Plan this todo first."));
  const src = sourceOf(todoId);
  const attached = [...w.needs.flatMap((n) => (n.docId ? [{ id: n.docId, name: n.docName ?? `doc:${n.docId}`, what: n.label }] : [])), ...w.extra.map((e) => ({ id: e.docId, name: e.name, what: "" }))];
  const prompt = [
    "Schreib meine Antwort-Mail, die dieses Todo erledigt — mit den angehängten Unterlagen. Sprache, Anrede (du/Sie) und Ton wie im Verlauf, sachlich und vollständig: Bezug (Aktenzeichen, Forderungsnummer), was ich schicke (die Anhänge kurz aufgezählt), was ich erwarte oder vorschlage, Gruß. Keine Platzhalter in eckigen Klammern. Nur Text, keine Signatur-Tabelle.",
    `# Todo\n${todo.text}`,
    todo.userNotes.length ? `# Meine Notizen\n${todo.userNotes.map((n) => `- ${n.text}`).join("\n")}` : "",
    src ? `# Verlauf\n${src.history}` : "",
    `# Anhänge\n${attached.map((a) => `- ${a.name}${a.what ? ` (${a.what})` : ""}`).join("\n") || "(keine)"}`,
    `# Empfänger: ${w.mail.to || "?"}; bisheriger Betreff: ${w.mail.subject}`,
    w.note?.trim() ? `# Meine Vorgaben für diese Mail (halte dich daran)\n${w.note.trim()}` : "",
    w.mail.body && note ? `# Mein bisheriger Entwurf\n${w.mail.body}` : "",
    note?.trim() ? `# Was anders sein soll\n${note.trim()}` : "",
    `Heute ist ${new Date().toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const a = await runAi<{ subject?: string; body?: string }>(prompt, DRAFT_SCHEMA, { task: "todo-workflow", timeoutMs: 3 * 60000, maxBudgetUsd: 0.3 });
  const body = a.output?.body?.trim();
  if (!body) throw new Error(t("The AI returned no draft."));
  w.mail = { ...w.mail, body, subject: a.output?.subject?.trim() || w.mail.subject, attachments: attached.map((x) => x.id), ready: false };
  return save(w);
}

/** The mail as you edited it (to, cc, subject, text, which files go with it) — `ready`: checked, on to sending. */
export function saveWorkflowMail(todoId: number, mail: Partial<WorkflowMail>): Workflow {
  const w = getWorkflow(todoId);
  if (!w) throw new Error(t("Plan this todo first."));
  const s = (v: unknown, n: number) => String(v ?? "").slice(0, n);
  w.mail = {
    to: mail.to !== undefined ? s(mail.to, 500) : w.mail.to,
    cc: mail.cc !== undefined ? s(mail.cc, 500) : w.mail.cc,
    subject: mail.subject !== undefined ? s(mail.subject, 300) : w.mail.subject,
    body: mail.body !== undefined ? s(mail.body, 20000) : w.mail.body,
    attachments: Array.isArray(mail.attachments) ? mail.attachments.map(Number).filter((n) => Number.isInteger(n) && n > 0) : w.mail.attachments,
    ready: mail.ready ?? w.mail.ready,
  };
  if (w.mail.ready && (!w.mail.to.trim() || !w.mail.body.trim())) throw new Error(t("The mail needs a recipient and a text."));
  return save(w);
}

/** The mail sent (your click on "Send"): with its files, into the conversation it answers — then the todo is done. */
export async function sendWorkflowMail(todoId: number): Promise<Workflow> {
  const w = getWorkflow(todoId);
  if (!w) throw new Error(t("Plan this todo first."));
  if (w.sentAt) throw new Error(t("It was sent already."));
  if (!w.mail.ready) throw new Error(t("Check the mail first."));
  if (w.channel === "none") throw new Error(t("This mail can't be sent from Zeff (its account can't send) — copy it and send it yourself."));
  const { documentFile } = await import("@/plugins/documents/store");
  const attachments = w.mail.attachments.flatMap((id) => {
    const f = documentFile(id);
    return f ? [{ filename: f.name, path: f.path, contentType: f.mime || undefined }] : [];
  });
  if (attachments.length !== w.mail.attachments.length) throw new Error(t("A file to attach isn't there any more — take it off or add it again."));
  const refs = [`todo:${todoId}`, ...(getTodo(todoId)?.refs.filter((r) => r.startsWith("mail:")) ?? [])];
  let what: string;
  if (w.channel === "imap") {
    const { runImapSend } = await import("@/plugins/imap-mail/run");
    what = (await runImapSend({ type: "imap-send", to: w.mail.to, subject: w.mail.subject, body: w.mail.body } as never, { conv: w.conv, refs, attachments, cc: w.mail.cc })).what;
  } else {
    const { runGmailCompose } = await import("@/plugins/gmail/run");
    what = (await runGmailCompose({ type: "gmail-compose", to: w.mail.to, subject: w.mail.subject, body: w.mail.body } as never, { mode: "send", thread: w.conv, refs, attachments, cc: w.mail.cc })).what;
  }
  w.sentAt = new Date().toISOString();
  w.sentWhat = what;
  save(w);
  setTodoStatus(todoId, "done", what);
  return w;
}

/** The plan as it stands, with what its generators say should be done first (read fresh: a debt updated meanwhile). */
export function workflowWithBlockers(todoId: number): Promise<Workflow | null> {
  const w = getWorkflow(todoId);
  return w ? withBlockers(w) : Promise.resolve(null);
}
