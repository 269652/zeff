import { and, asc, desc, gte, inArray, isNull, sql } from "drizzle-orm";
import { promptText } from "@/lib/prompts";
import { throwIfAborted } from "@/lib/abort";
import { SYSTEM_SENDER } from "@/lib/noise";
import { getDb, schema } from "@/db";
import { runAi } from "@/lib/ai";
import { COPILOT_MAX_PROMPT } from "@/plugins/copilot-cli/cli";
import { errorMessage } from "@/lib/errors";
import { emitChange } from "@/lib/events";
import { getJiraTicket } from "@/lib/jira/store";
import { attributed } from "./activity";
import { plain } from "../runs/collect";
import { dueDay, isTodoKind, TODO_KINDS, type TodoView } from "./shared";
import { extraBlock, getContextPrefs } from "../runs/context-prefs";
import { addFact } from "@/lib/facts";
import { getPref, setPref } from "@/lib/prefs";
import { duplicateTodo } from "./similar";
import { addMailTodo, addTodoContext, droppedByYou, listTodos, setTodoDue, suggestDone } from "./store";
import { lastGoodRun } from "../runs/store";
import { isInstalled } from "@/plugins/state";
import { isoDate } from "@/lib/week";
import { pushTo } from "@/lib/collections";
import { isChatFolder, sourceOn } from "@/lib/mail/shared";
import { mustDo } from "./must-do";
import { STEPS } from "@/lib/learning/ledger";
import { learnedRules, mailRuleFor } from "@/lib/learning/rules";
import { accountFlag, setAccountFlag } from "@/lib/sync/account-flags";
import { batchByChars, promptRoom } from "@/lib/ai/batch-job";

export { mustDo };

const { emails } = schema;

/** A prompt's room for mails (Copilot takes it on the command line). */
const BATCH_CHARS = COPILOT_MAX_PROMPT - 6000;

const SCHEMA = {
  type: "object",
  properties: {
    updates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          refs: { type: "array", items: { type: "string" } },
          note: { type: "string" },
          done: { type: "boolean" },
          followUps: { type: "array", items: { type: "object", properties: { text: { type: "string" }, due: { type: "string" } }, required: ["text"] } },
          facts: { type: "array", items: { type: "object", properties: { subject: { type: "string" }, text: { type: "string" } }, required: ["subject", "text"] } },
        },
        required: ["id", "refs", "note"],
      },
    },
    facts: {
      type: "array",
      items: {
        type: "object",
        properties: { subject: { type: "string" }, text: { type: "string" }, refs: { type: "array", items: { type: "string" } } },
        required: ["subject", "text", "refs"],
      },
    },
    todos: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          kind: { type: "string", enum: [...TODO_KINDS] },
          owner: { type: "string", enum: ["me", "other"] },
          ticket: { type: "string" },
          due: { type: "string", description: "Frist als JJJJ-MM-TT, wenn die Mail/Nachricht eine nennt — sonst weglassen." },
          refs: { type: "array", items: { type: "string" } },
        },
        required: ["text", "refs"],
      },
    },
  },
  required: ["todos"],
};
/** The answer the review asks the AI for (todos, updates to open ones, facts). */
export const MAIL_REVIEW_SCHEMA = SCHEMA;

type Answer = {
  todos?: { text?: string; kind?: string; owner?: string; ticket?: string; due?: string; refs?: string[] }[];
  updates?: { id?: number; refs?: string[]; note?: string; done?: boolean; followUps?: { text?: string; due?: string }[]; facts?: { subject?: string; text?: string }[] }[];
  facts?: { subject?: string; text?: string; refs?: string[] }[];
};

export const INSTRUCTIONS = `Du gehst meine neuen E-Mails durch und findest, was ICH zu tun habe. Unten stehen Mails aus meinem Posteingang (Kennung in eckigen Klammern, z. B. [mail:…], dann Datum, Ordner, Absender, Betreff und die ersten Zeilen, wie Outlooks Liste sie zeigt), meine Tickets und die Todos, die schon offen sind.

Lege für jede Aufgabe, die eine Mail an mich stellt, ein Todo an: ein Satz, Verb zuerst, prüfbar, mit Frist, wenn die Mail eine nennt (die Frist auch als Datum unter due, JJJJ-MM-TT) (z. B. „Compliance-Training ‚Datenschutz 2026‘ bis 31.10. absolvieren“, „Reisekostenabrechnung für September einreichen“, „Termin mit Anna für die Abnahme bestätigen“). Auch Erinnerungen und automatische Mails zählen, wenn sie von mir etwas verlangen (Pflichtschulungen, Fristen, Freigaben, Signaturen, Formulare, Zeiterfassung, Umfragen mit Frist). Zu jedem Todo unter refs die Kennungen der Mails, aus denen es folgt (mehrere Mails zur selben Sache → EIN Todo mit allen). Gehört es zu einem meiner Tickets, gib dessen Schlüssel unter ticket an, sonst lass ticket leer. owner = other nur, wenn ich auf jemand anderen warte.

Einträge im Ordner „WhatsApp“ sind keine Mails, sondern WhatsApp-Chats: der Betreff ist der Chat (Person oder Gruppe), der Text eine Nachricht daraus, der Absender, wer sie schrieb („Ich“ = ich selbst). Die Nachrichten eines Chats stehen zusammen, der Reihe nach — ein Gespräch: eine spätere Antwort von mir kann eine Bitte schon erledigt haben. Auch dort zählt, worum man mich bittet, was ich zugesagt oder offen gelassen habe (z. B. „Mit Tom eine Uhrzeit ausmachen“, „Bei Lisa melden“, „Ben antworten“ — wenn die letzte Nachricht im Chat eine Frage an mich ist, die ich nicht beantwortet habe) (z. B. „Anna die Fotos vom Samstag schicken“, „Bei Tom wegen Sonntag zurückmelden“) — nicht Smalltalk, Grüße oder Reaktionen.

Trägt eine neue Nachricht etwas zu einem SCHON OFFENEN Todo bei — eine Antwort auf meine Frage, ein Datum, eine Zusage, eine Info, die das Todo braucht (z. B. Lisa schreibt „3.5.“ auf meine Frage nach Toms Geburtstag) —, legst du KEIN neues Todo an, sondern nennst es unter updates: die Nummer des Todos (aus „Schon offene Todos“), die Kennungen der Nachrichten, die dazugehören (auch meine Frage davor), eine kurze Notiz, was neu ist („Lisa: Toms Geburtstag ist am 3.5.“), und done: true nur, wenn das Todo damit wirklich ganz erledigt ist (bleibt ein Teil offen — z. B. das Datum noch eintragen —, done: false). Hat das Todo geplante nächste Schritte („danach geplant: …“), schreib sie NICHT als followUps: ist das Todo selbst erledigt, setz done: true — Zeff legt den nächsten geplanten Schritt dann selbst an (mit der Nachricht und den Fakten als Kontext; eine passende Frist gibst du ihm über followUps mit genau seinem Text und due). Steht bei einem offenen Todo „MEINE NEUE NOTIZ“, die es erledigt, überholt oder verschiebt (z. B. „hab ich verpasst, ruf ihn morgen an“), nenn es ebenso unter updates — refs dürfen dann leer bleiben, note eine kurze Zusammenfassung: done: true, wenn es so nicht mehr zu tun ist (die Notiz macht es hinfällig oder sagt, es ist erledigt), und unter followUps, was ich laut Notiz stattdessen oder als Nächstes tun will (z. B. „Tom anrufen und einen neuen Termin ausmachen“, due der Tag, den die Notiz nennt — gerechnet ab dem Tag der Notiz). Eine Notiz, die nur Kontext gibt, ändert nichts. Etwas „festhalten“, „notieren“ oder „eintragen“ (ein Datum, eine Info) ist erledigt, sobald du es unter facts angibst — dafür kein eigenes Todo. Folgt daraus darüber hinaus etwas Neues zu tun, gib es unter followUps an (ein Satz, Verb zuerst, mit Frist due JJJJ-MM-TT, wenn eine naheliegt — z. B. nach „Toms Geburtstag ist am 3.5.“: „Tom ein Geschenk besorgen“, due ein paar Tage vorher). Steht in der Nachricht etwas Dauerhaftes, das man sich merken sollte — ein Geburtstag, eine Adresse, eine Telefonnummer (keine Passwörter oder Zugangsdaten), eine Vorliebe, eine Abmachung —, gib es unter facts an: subject kurz und eindeutig („Toms Geburtstag“), text die Tatsache („3.5.“).

Auch ohne Todo: Steht in einer Nachricht so etwas Dauerhaftes, gib es oben unter facts an (subject, text, refs der Nachrichten).

Schreibt jemand (oder schreibe ich jemandem) nicht auf Deutsch, halte die Sprache als Fakt fest: subject „Sprache: <Name>“, text die Sprache („Spanisch“) — damit Antworten an die Person in ihrer Sprache kommen.

Unter „Ruhende Unterhaltungen“ stehen Gespräche, an denen ich beteiligt war und die seit Tagen still sind — mit ihrem Verlauf und dem, was seitdem zum Thema passiert ist. Beurteile jede für sich, in zwei unabhängigen Fragen:
1. Was ist darin offen geblieben? Ein gemeldetes Problem ohne Lösung, eine Frage ohne Antwort, eine Zusage von mir, ein vereinbarter nächster Schritt → je ein Todo (z. B. „Bei Anna nachfragen, ob der Drucker wieder läuft“).
2. Gibt es Neues zum Thema, das die andere Seite wissen sollte? Such es selbst: in den „Aktuellen Unterhaltungen“, den neuen Nachrichten und meinen offenen Todos — dasselbe Thema auch unter anderen Worten oder mit anderen Leuten (z. B. „Vereinsfest“ mit Anna ↔ „Sommerfeier Planung“ mit Ben: dasselbe Fest). Ein Termin hat stattgefunden, jemand anderes arbeitet daran, ein Problem ist gelöst → ein eigenes Todo, sie auf den Stand zu bringen (z. B. „Anna Bescheid geben, dass Ben und ich die Sommerfeier planen“). Die „Stichwort-Treffer“ sind nur ein Hinweis, keine Grenze.
Jeweils mit der Kennung der Unterhaltung (und der Nachrichten von „Seitdem zum Thema“, auf die es sich stützt) unter refs. Ist nichts offen und nichts neu, nichts.

Mit „⚠ PFLICHT“ markierte Mails (Zeff erkennt sie: Pflichtschulungen, Compliance-Trainings, Signaturen) ergeben IMMER ein Todo — je Schulung bzw. Dokument ein eigenes, auch wenn die Frist schon abgelaufen ist (dann erst recht, „überfällig“ im Text), auch bei der x-ten Erinnerung, und auch, wenn Ähnliches unter „Was ich verworfen habe“ steht. Erkennst du selbst eine Pflichtschulung oder eine andere Pflicht ohne Markierung: ebenso.

KEINE Todos für: Newsletter, Werbung, reine Info ohne Handlung, Benachrichtigungen über Jira-/GitLab-Kommentare, Merge Requests und Statuswechsel (die kennt die Ticket-Lage schon — auch wenn darin jemand etwas von mir will), Lesebestätigungen, Abwesenheitsnotizen und andere automatische Antworten, Termine, die nur informieren — und nichts, was ein schon offenes Todo abdeckt oder schon erledigt ist (z. B. eine spätere Mail bestätigt es).
Auch KEINE Todos für: ausdrücklich freiwillige Umfragen und Aufrufe zur Teilnahme (ohne Pflicht und ohne Frist) und Werbung von Firmen und Diensten für ihr Angebot (neue Funktionen, Angebote). Verlangt ein Dienst dagegen etwas mit Frist oder droht ein Nachteil (ein Konto wird gesperrt oder gelöscht, eine Karte wird ersetzt, Angaben fehlen), ist das ein Todo — ob ich den Dienst noch nutze, entscheide ich. Keine Werbung ist eine persönlich an mich gerichtete Anfrage oder ein Angebot zu meiner Arbeit oder einem meiner Projekte (jemand hat es gesehen und schlägt eine Zusammenarbeit, eine Veröffentlichung, einen Auftrag, ein Gespräch vor und fragt, ob ich will — auch wenn es auf ein eigenes Angebot hinausläuft): das ergibt ein Todo, dem Absender zu antworten (zusagen, absagen oder nachfragen) — und, muss ich dafür erst etwas ansehen oder prüfen (eine Plattform, ein Angebot, einen Link, Konditionen), ein eigenes Todo dafür, mit dem Link im Text.

Unter „Was ich verworfen habe“ stehen Vorschläge, die ich nicht wollte (mit der Mail, aus der sie kamen): dieselbe Art Mail vom SELBEN Absender ist wieder kein Todo. Mehr schließt du daraus nicht — andere Absender, Pflicht-Mails (⚠) und Menschen beurteilst du wie immer. Unter „Was ich erledigt habe“ stehen Vorschläge, die richtig waren: solche will ich. Fragt mich ein Mensch persönlich etwas, bittet mich um etwas oder wartet auf meine Antwort (in einer Mail oder einem Chat), ist das fast immer ein Todo — das sind die wichtigsten. Im Zweifel legst du das Todo an: ein überflüssiger Vorschlag ist schnell verworfen, eine vergessene Pflicht oder Antwort nicht. Gibt es nichts zu tun, ist die Liste leer.`;

/** Signal's chats (Signal plugin) — told only when its messages are there (the instructions stay as they were). */
export const SIGNAL_NOTE = `Einträge im Ordner „Signal“ sind ebenfalls keine Mails, sondern Signal-Chats — genauso zu lesen wie die WhatsApp-Chats (Betreff = Chat, Absender = wer schrieb, „Ich“ = ich selbst).

Der Chat „Notiz an mich“ (auch „Note to Self“) ist mein eigenes Notizbuch: jede Zeile darin habe ich selbst für mich geschrieben — es ist keine Antwort an jemanden und nichts, das „erledigt“ wäre, weil ich zuletzt schrieb. Mache aus JEDER Zeile, die etwas zu tun, zu besorgen, zu erinnern oder nachzufassen beschreibt, ein Todo (owner me), mit der Kennung der Nachricht unter refs. Es ist fällig an dem Tag, den die Zeile nennt — sonst heute, am Tag der Nachricht (due, JJJJ-MM-TT). Zeilen ohne Aufgabe (reine Gedanken, Links zum Merken, Einkaufsinfos ohne Handlung) bleiben ohne Todo.`;

export type MailTodosResult = { ok: boolean; reviewed: number; added: number; /** New todos that repeated an open one and were merged into it. */ merged?: number; updated?: number; batches: number; error?: string };

/** Words too common to tell a topic by (German, English, mail and chat filler). */
const STOP = new Set(
  "aber alle allem also auch auf aus bei beim bin bis bitte dann dass dein deine dem den denn der des dich dir doch dort du durch eine einem einen einer eines euch für gerade gibt habe haben hallo hast hatte heute hier ich ihr ihre immer ist jetzt kann kannst kein keine klar komme kommt können lieber liebe mach machen mal mehr mein meine mich mir mit morgen muss nach nachricht nicht noch nur oder schon sehr sein seine sich sie sind soll über uns unter viel viele vielen vom von vor wann war waren warum was weil wenn wer werde wie wieder wir wird woche wollte würde zum zur zwar gesendet outlook iphone android grüße gruß danke dank thanks hello regards sent from with this that have will your would about there their what when which aw re fwd wg antw gmail mail mails".split(" "),
);
const wordsOf = (text: string) =>
  [...new Set((text.toLowerCase().match(/[a-zäöüß0-9][a-zäöüß0-9-]{3,}/g) ?? []).filter((w) => !STOP.has(w) && !/^\d+$/.test(w)))].slice(0, 25);

/**
 * A quiet conversation's last messages (both sides), and what happened on its topic since its last
 * one — other conversations' messages and your todos that share its words (newest first).
 */
export function sinceOnTopic(m: typeof emails.$inferSelect): { thread: (typeof emails.$inferSelect)[]; since: string[] } {
  const thread = getDb().select().from(emails).where(sql`${emails.convId} = ${m.convId}`).orderBy(desc(emails.receivedAt)).limit(10).all().reverse();
  // Its topic: the words of its subject (weighed most) and its last lines.
  const subjectWords = wordsOf(m.subject.replace(/^(re|aw|wg|fwd?|antw):\s*/gi, ""));
  const words = [...new Set([...subjectWords, ...wordsOf(thread.map((x) => x.preview).join(" "))])].slice(0, 20);
  if (!words.length) return { thread, since: [] };
  const hits = (text: string) => words.filter((w) => text.toLowerCase().includes(w)).length;
  const later = getDb()
    .select()
    .from(emails)
    .where(and(gte(emails.receivedAt, m.receivedAt), sql`${emails.convId} <> ${m.convId}`))
    .orderBy(desc(emails.receivedAt))
    .limit(400)
    .all()
    .map((x) => ({ x, n: hits(`${x.subject} ${x.subject} ${x.preview}`) }))
    .filter((h) => h.n >= 2 || (h.n >= 1 && subjectWords.some((w) => h.x.subject.toLowerCase().includes(w))))
    .sort((a, b) => b.n - a.n)
    .slice(0, 4)
    .map(({ x }) => `[mail:${x.key}] ${x.receivedAt.slice(0, 10)} ${x.fromName ?? x.fromEmail ?? "?"} „${plain(x.subject, 80)}“: ${plain(x.preview, 160)}`);
  const todos = listTodos({ status: "all" })
    .filter((t) => (t.status === "open" || (t.doneAt ?? "") >= m.receivedAt) && t.createdAt >= m.receivedAt.slice(0, 10) && hits(t.text) >= 1 && subjectWords.some((w) => t.text.toLowerCase().includes(w)))
    .slice(0, 3)
    .map((t) => `[${t.id}] Todo${t.status === "done" ? " (erledigt)" : ""}: ${plain(t.text, 160)}`);
  return { thread, since: [...later, ...todos] };
}

/** An automatic answer (out of office, absent): no todo in it — the subject says so. */
const AUTO_REPLY = /^\s*(automatische antwort|automatic reply|auto[- ]?reply|abwesenheitsnotiz|abwesend|out of office|ooo)\b/i;

/**
 * A mail that isn't for the review at all: an automatic answer, or — with the GitLab plugin, whose
 * merge requests and comments the Ticket-Lage reads itself — a notification about a merge request or issue.
 */
export function notForReview(m: { fromEmail: string | null; subject: string; preview: string; folder: string }, gitlab: boolean): boolean {
  if (isChatFolder(m.folder)) return false;
  if (AUTO_REPLY.test(m.subject)) return true;
  // A merge request or issue (its link in the mail) — not GitLab's other mails (a token running out, a failed pipeline).
  return gitlab && /\/-\/(merge_requests|issues)\/\d+/.test(m.preview);
}

/** How much of a mail the review reads where it answers a case of yours (else its first 400 characters). */
const WHOLE_CHARS = 4000;
/** Where a reply starts quoting the mail before it (Outlook's blocks; ">" lines are left out already). */
const QUOTED = /\n[ \t]*(?:-{2,} ?(?:Ursprüngliche Nachricht|Original Message) ?-{2,}|(?:Von|From): [^\n]+\n[ \t]*(?:Gesendet|Sent): )/;

/** A mail's own words, whole: what it quotes left out — not of a forwarded one, whose quoted part is what it is about. */
function ownText(m: { subject: string; preview: string; body?: string | null }): string {
  const text = (m.body ?? m.preview).replace(/\r\n?/g, "\n");
  const at = /^\s*(wg|fw|fwd):/i.test(m.subject) ? -1 : text.search(QUOTED);
  return (at > 40 ? text.slice(0, at) : text).replace(/\n+/g, " ");
}

/** Told when a mail is there whole, and when a todo waits for the other side. */
const WHOLE_NOTE = "Antworten in meinen Unterhaltungen stehen mit ihrem ganzen Text da, nicht nur den ersten Zeilen: lies bis zum Ende — Fristen und verlangte Unterlagen stehen oft weiter unten.";
const WAIT_NOTE = "Steht bei einem offenen Todo „ICH WARTE“, wartet es auf die andere Seite. Ist die Antwort da und verlangt etwas von mir (eine Rückfrage, Unterlagen, eine Ablehnung, auf die ich reagieren muss), nenn das Todo unter updates (done: true) und unter followUps, was ich jetzt tun muss — ein Satz, Verb zuerst, mit der Frist aus der Mail als due.";

/** A mail as the review's prompt lists it — a must-do one marked; `whole`: its whole text, not its first lines. */
export function mailLine(m: { key: string; receivedAt: string; folder: string; fromName: string | null; fromEmail: string | null; subject: string; preview: string; body?: string | null; convId?: string }, whole = false): string {
  return `- ${mustDo(m) ? "⚠ PFLICHT " : ""}[mail:${m.key}] ${m.receivedAt.slice(0, 16).replace("T", " ")} (${m.folder}) ${m.fromName ?? m.fromEmail ?? "?"}: „${plain(m.subject, 200)}“ — ${whole ? plain(ownText(m), WHOLE_CHARS) : plain(m.preview, 400)}`;
}

/**
 * The must-do mails the AI left without a todo (none of its todos or updates names them, no todo
 * cites them yet): a todo each from Zeff itself — the subject and the mail's first words, so two
 * courses with the same reminder subject stay two. A mail like one an open todo already has (the
 * same subject and opening — the next reminder) adds nothing.
 */
export function mustDoLeftOut<M extends { key: string; fromName: string | null; fromEmail: string | null; subject: string; preview: string; folder: string }>(
  batch: M[],
  answered: Set<string>,
  open: TodoView[],
  mailOf: (key: string) => M | undefined,
): { mails: M[]; text: string }[] {
  const sig = (m: { subject: string; preview: string }) => `${plain(m.subject, 200)}|${plain(m.preview, 160)}`.toLowerCase();
  const had = new Set(open.flatMap((t) => t.refs.filter((r) => r.startsWith("mail:")).map((r) => mailOf(r.slice(5)))).filter((m): m is M => !!m).map(sig));
  const groups = new Map<string, M[]>();
  for (const m of batch) {
    if (!mustDo(m) || answered.has(m.key) || had.has(sig(m))) continue;
    pushTo(groups, sig(m), m);
  }
  return [...groups.values()].map((mails) => {
    const m = mails[mails.length - 1];
    // (A company's banner before the text — "External to the Groupe …", "<Name> Groupe" — is cut off.)
    const what = plain(m.preview, 140).replace(/^(external to the groupe[^.]*\.?|\p{L}+ groupe)\s*/iu, "");
    return { mails, text: `Pflicht aus Mail erledigen: „${plain(m.subject, 100)}“ — ${what}`.slice(0, 300) };
  });
}

/** A ticket key in a mail's subject or lines (one of the tickets the Lage reads — it has those mails). */
const namesTicket = (keys: string[], text: string) => keys.some((k) => new RegExp(`(^|[^A-Za-z0-9])${k}(?![0-9])`, "i").test(text));

/** My own notes on a todo (not a review's or an agent's) newer than a time. */
const newNotes = (t: TodoView, since: string) => t.userNotes.filter((n) => !n.by && n.at > since);

/**
 * The review's prompt for one batch — its instructions (or others: the eval's "before"), today, your
 * tickets, the open todos (with what's planned after each), what you dropped and did, the mails
 * (must-do ones marked) and, with the first batch, the quiet conversations to look at again.
 */
export function mailReviewPrompt(v: {
  instructions?: string;
  tickets: string[];
  open: TodoView[];
  verdicts: { dropped: string[]; done: string[] };
  mails: Parameters<typeof mailLine>[0][];
  dormant?: { m: typeof emails.$inferSelect; thread: (typeof emails.$inferSelect)[]; since: string[] }[];
  current?: (typeof emails.$inferSelect)[];
  /** My notes on open todos newer than this (ISO) are shown with them — what I noted since the last review. */
  notesSince?: string;
  /** Conversations whose mails are listed with their whole text. */
  whole?: Set<string>;
}): string {
  const dormant = v.dormant ?? [];
  const isWhole = (m: { convId?: string }) => !!m.convId && !!v.whole?.has(m.convId);
  return [
    (v.instructions ?? promptText("mail-todos", INSTRUCTIONS)) + (v.mails.some((m) => m.folder === "Signal") ? `

${promptText("mail-signal", SIGNAL_NOTE)}` : "") + (v.mails.some(isWhole) ? `

${WHOLE_NOTE}` : "") + (v.open.slice(0, 60).some((t) => t.owner === "other") ? `

${WAIT_NOTE}` : "") + extraBlock("mailtodos"),
    "",
    `Heute ist ${new Date().toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} (${isoDate(new Date())}).`,
    "",
    "# Meine Tickets",
    ...(v.tickets.length ? v.tickets : ["(keine)"]),
    "",
    "# Schon offene Todos",
    ...v.open.slice(0, 60).map((t) => {
      const next = t.planned[0]?.steps.map((s) => `„${plain(s.text, 80)}“`).join(" → ");
      const noted = v.notesSince ? newNotes(t, v.notesSince) : [];
      return `- [${t.id}]${t.ticket ? ` ${t.ticket}` : ""}: ${plain(t.text, 160)}${t.due ? ` (fällig ${t.due})` : ""}${t.owner === "other" ? " — ICH WARTE" : ""}${next ? ` — danach geplant: ${next}` : ""}${noted.map((n) => ` — MEINE NEUE NOTIZ (${n.at.slice(0, 16).replace("T", " ")}): „${plain(n.text, 300)}“`).join("")}`;
    }),
    "",
    ...(v.verdicts.dropped.length ? ["# Was ich verworfen habe (letzte 60 Tage)", ...v.verdicts.dropped, ""] : []),
    ...(v.verdicts.done.length ? ["# Was ich erledigt habe (letzte 60 Tage)", ...v.verdicts.done, ""] : []),
    "# Mails",
    ...(v.mails.length ? v.mails.map((m) => mailLine(m, isWhole(m))) : ["(keine neuen)"]),
    ...(dormant.length
      ? [
          "",
          "# Ruhende Unterhaltungen (an denen ich beteiligt war, seit Tagen still)",
          ...dormant.flatMap(({ m, thread, since }) => [
            `- [mail:${m.key}] Unterhaltung „${plain(m.subject, 120)}“ (${m.folder}), still seit ${m.receivedAt.slice(0, 10)}:`,
            ...thread.map((x) => `    ${x.receivedAt.slice(0, 10)} ${x.fromName ?? x.fromEmail ?? "?"}: ${plain(x.preview, 600)}`),
            ...(since.length ? ["  Stichwort-Treffer seitdem (nur ein Hinweis):", ...since.map((s) => `    ${s}`)] : []),
          ]),
          "",
          "# Aktuelle Unterhaltungen (letzte 30 Tage, je die letzte Nachricht) — zum Abgleich mit den ruhenden",
          ...(v.current ?? []).map((x) => `- [mail:${x.key}] ${x.receivedAt.slice(0, 10)} (${x.folder}) ${x.fromName ?? x.fromEmail ?? "?"} „${plain(x.subject, 80)}“: ${plain(x.preview, 140)}`),
        ]
      : []),
  ].join("\n");
}

/**
 * The review's own todos you judged: dropped by you, and done (the last 60 days, the newest first) —
 * each with the mail it came from (sender, subject), so the AI learns which kind you want.
 */
export function verdictLines(dropped: TodoView[]): { dropped: string[]; done: string[] } {
  const since = new Date(Date.now() - 60 * 864e5).toISOString();
  const mine = (t: TodoView) => t.source === "Mail-Durchsicht";
  const from = (t: TodoView) => {
    const key = t.refs.find((r) => r.startsWith("mail:"))?.slice(5);
    const m = key ? getDb().select().from(emails).where(sql`${emails.key} = ${key}`).get() : undefined;
    return m ? ` (aus: ${isChatFolder(m.folder) ? m.folder : "Mail"} von ${m.fromName ?? m.fromEmail ?? "?"}, „${plain(m.subject, 80)}“)` : "";
  };
  const done = listTodos({ status: "done" }).filter((t) => mine(t) && (t.doneAt ?? "") >= since);
  const newest = (a: TodoView, b: TodoView) => (b.doneAt ?? "").localeCompare(a.doneAt ?? "");
  return {
    dropped: dropped.filter(mine).sort(newest).slice(0, 20).map((t) => `- ${plain(t.text, 140)}${from(t)}`),
    done: done.sort(newest).slice(0, 10).map((t) => `- ${plain(t.text, 140)}${from(t)}`),
  };
}

/**
 * The Mail-Durchsicht (after the Ticket-Lage, before the Mail-Zuordnung): the AI goes through the
 * mails not gone through yet (the last two weeks; those naming a Lage ticket are the Lage's) and
 * makes todos of what they ask of you — a compliance training, a form, a deadline. Each mail is
 * gone through once. In batches, each its own prompt; one at a time.
 */
export function reviewMailsForTodos(runId: number | null = null): Promise<MailTodosResult> {
  const running = accountFlag<Promise<MailTodosResult>>("__zeffMailTodos");
  if (running) return running;
  const run = (async (): Promise<MailTodosResult> => {
    // How far back, and which: the Auswerten settings (a source switched off: its messages wait, not gone through).
    const cp = getContextPrefs().mailtodos;
    const since = new Date(Date.now() - cp.numbers.days * 864e5).toISOString();
    // A WhatsApp chat whose last message isn't yours waits for your answer — gone through further
    // back (it may be weeks old: an old question never answered).
    const chatSince = new Date(Date.now() - Math.max(cp.numbers.days, cp.numbers.chatDays) * 864e5).toISOString();
    // Each conversation's last message, and whether you wrote in it (WhatsApp; mail now that your sent
    // mail is read): one you were part of whose last word isn't yours waits for you.
    const lastOf = new Map<string, typeof emails.$inferSelect>();
    const mineIn = new Set<string>();
    for (const m of getDb().select().from(emails).where(gte(emails.receivedAt, new Date(Date.now() - 60 * 864e5).toISOString())).orderBy(asc(emails.receivedAt)).all()) {
      lastOf.set(m.convId, m);
      if (m.fromName === "Ich") mineIn.add(m.convId);
    }
    const unanswered = (convId: string) => {
      const last = lastOf.get(convId);
      return !!last && last.fromName !== "Ich" && last.receivedAt >= chatSince && (isChatFolder(last.folder) || mineIn.has(convId));
    };
    const rows = getDb()
      .select()
      .from(emails)
      .where(and(isNull(emails.reviewedAt), isNull(emails.resolvedAt), gte(emails.receivedAt, chatSince)))
      .orderBy(asc(emails.receivedAt))
      .all()
      .filter((m) => sourceOn(cp.sources, m.folder) && (m.receivedAt >= since || unanswered(m.convId)))
      // The chat list's unread badge, read as a message once ("5 ungelesene Nachrichten"): not one.
      .filter((m) => !(m.folder === "WhatsApp" && /^\d+ (ungelesene Nachricht|unread message)/i.test(m.preview)));
    const markReviewed = (keys: string[]) => {
      if (keys.length) getDb().update(emails).set({ reviewedAt: new Date().toISOString() }).where(inArray(emails.key, keys)).run();
    };
    const tickets = lastGoodRun()?.tickets.map((t) => t.key) ?? [];
    const cited = new Set(listTodos({ status: "all" }).flatMap((t) => t.refs.filter((r) => r.startsWith("mail:")).map((r) => r.slice(5))));
    // The Lage's (they name its tickets) and those a todo has already: gone through.
    const gitlab = isInstalled("gitlab");
    // And those a rule you confirmed leaves alone (the same kind from the same sender, dropped again and again) — never a
    // must-do mail, a chat, a question or a conversation you take part in (src/lib/learning/rules.ts).
    const learned = learnedRules({ status: "confirmed", step: STEPS.mailReview });
    const theirs = rows.filter(
      (m) => cited.has(m.key) || namesTicket(tickets, `${m.subject} ${m.preview}`) || notForReview(m, gitlab) || (learned.length > 0 && !!mailRuleFor(m, learned, { youWrote: mineIn.has(m.convId) })),
    );
    markReviewed(theirs.map((m) => m.key));
    // A chat's messages (WhatsApp, Signal) together, in order (a conversation — your reply after a
    // request tells it's settled); the mails by time.
    const chatOf = (m: (typeof rows)[number]) => (isChatFolder(m.folder) ? m.convId : "");
    const mails = rows.filter((m) => !theirs.includes(m)).sort((a, b) => chatOf(a).localeCompare(chatOf(b)) || a.receivedAt.localeCompare(b.receivedAt));
    // Conversations you were part of that have gone quiet (5–60 days) — each once per its last
    // message: is there news for the other side (from new messages, your todos), or do they still wait?
    const shownDormant = getPref<Record<string, string>>("mailtodos:dormant", {});
    const quietFrom = new Date(Date.now() - 60 * 864e5).toISOString();
    const quietTo = new Date(Date.now() - 5 * 864e5).toISOString();
    const dormant = [...lastOf.values()]
      .filter((m) => mineIn.has(m.convId) && m.receivedAt >= quietFrom && m.receivedAt <= quietTo && shownDormant[m.convId] !== m.key && sourceOn(cp.sources, m.folder))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, 40)
      // What happened on its topic since (other conversations, your todos) — found by its words.
      .map((m) => ({ m, ...sinceOnTopic(m) }))
      .slice(0, 15);
    // To compare against: every current conversation (last 30 days, its last message) — the AI
    // finds what belongs to a quiet one itself, under other words too.
    const recentFrom = new Date(Date.now() - 30 * 864e5).toISOString();
    const current = dormant.length
      ? [...lastOf.values()]
          .filter((x) => x.receivedAt >= recentFrom && !SYSTEM_SENDER.test(x.fromEmail ?? ""))
          .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
          .slice(0, 80)
      : [];
    // Your notes on open todos since the last review: it looks at them too — and runs for them alone.
    const notesSince = getPref<string>("mailtodos:notes-at", new Date(Date.now() - 864e5).toISOString());
    const startedAt = new Date().toISOString();
    const noted = new Set(listTodos({ status: "open" }).filter((t) => newNotes(t, notesSince).length).map((t) => t.id));
    if (!mails.length && !dormant.length && !noted.size) return { ok: true, reviewed: theirs.length, added: 0, batches: 0 };

    const ticketLines = tickets.map((k) => `- ${k}${getJiraTicket(k)?.summary ? ` — ${plain(getJiraTicket(k)!.summary, 120)}` : ""}`);
    // Read whole: conversations you wrote in, and those an open todo rests on (an answer's deadline stands further down).
    const whole = new Set([...mineIn, ...listTodos({ status: "open" }).flatMap((t) => t.refs.filter((r) => r.startsWith("mail:")).map((r) => r.slice(5).replace(/\|[^|]*$/, "")))]);
    const line = (m: (typeof mails)[number]) => mailLine(m, whole.has(m.convId));
    const limit = promptRoom(BATCH_CHARS);
    const batches: (typeof mails)[] = mails.length ? batchByChars(mails, (m) => line(m).length + 1, limit) : [[]];

    let added = 0;
    let merged = 0;
    // A todo the gate made (new) or took in (merged into an older open one); one it knows already is neither.
    const created: number[] = [];
    const counted = (t: { outcome?: string; id?: number }) => {
      if (!t.outcome) {
        added++;
        if (typeof t.id === "number") created.push(t.id);
      } else if (t.outcome === "merged") merged++;
    };
    let updated = 0;
    let failed = 0;
    let reviewed = theirs.length;
    for (const batch of batches) {
      throwIfAborted();
      const open = listTodos({ status: "open" });
      // What you dropped isn't proposed again (a new message in the same conversation isn't reason enough).
      const dropped = droppedByYou();
      const verdicts = verdictLines(dropped);
      const prompt = mailReviewPrompt({
        tickets: ticketLines,
        open,
        verdicts,
        mails: batch,
        dormant: batch === batches[0] ? dormant : [],
        current,
        notesSince,
        whole,
      });
      const answer = await runAi<Answer>(prompt, SCHEMA, { task: "mail-todos", timeoutMs: 10 * 60000, maxBudgetUsd: 1 }).catch((e) => {
        console.error("[mail-todos]", errorMessage(e));
        failed++;
        return null;
      });
      // A batch that fails: its mails are gone through next time.
      if (!answer) continue;
      const known = new Set([...batch, ...(batch === batches[0] ? dormant.map((d) => d.m) : [])].map((m) => `mail:${m.key}`));
      // The quiet conversations shown: not again until something new happens in them.
      if (batch === batches[0] && dormant.length) setPref("mailtodos:dormant", { ...shownDormant, ...Object.fromEntries(dormant.map((d) => [d.m.convId, d.m.key])) });
      // What new messages add to todos already open: their context, a note — done, if they settle it.
      for (const u of answer.output?.updates ?? []) {
        const todo = open.find((t) => t.id === Number(u.id));
        const fromMessages = (u.refs ?? []).map((r) => String(r).trim().replace(/^\[|\]$/g, "")).map((r) => (r.startsWith("mail:") ? r : `mail:${r}`)).filter((r) => known.has(r));
        // From a note of yours (no message): its follow-ups keep the todo's own messages as context.
        if (!todo || (!fromMessages.length && !noted.has(todo.id))) continue;
        const refs = fromMessages.length ? fromMessages : todo.refs.filter((r) => r.startsWith("mail:") || r.startsWith("fact:"));
        // Facts it brings: kept as knowledge, linked to this todo and its follow-ups.
        const factRefs = (u.facts ?? []).flatMap((f) => {
          const x = addFact({ subject: f.subject ?? "", text: f.text ?? "", refs });
          return x ? [x.ref] : [];
        });
        addTodoContext(todo.id, [...refs, ...factRefs], u.note ?? "", "Mail-Durchsicht");
        // Done: only suggested (a grey tick on the todo) — once you confirm it, its planned steps come next.
        const next: TodoView[] = [];
        if (u.done && todo.status === "open") suggestDone(todo.id, "Mail-Durchsicht", (u.note ?? "").slice(0, 500) || "Laut neuer Nachricht erledigt.");
        // What follows from it: todos of their own (on its ticket), with the facts they need — a
        // planned step already there takes its deadline instead of a second todo.
        for (const f of u.followUps ?? []) {
          const text = f.text?.trim();
          if (!text) continue;
          const planned = duplicateTodo({ text, ops: [] }, next);
          if (planned) {
            if (dueDay(f.due)) setTodoDue(planned.id, f.due!);
            continue;
          }
          // One you dropped isn't made again; one that repeats an open todo is merged into it (the gate).
          if (!duplicateTodo({ text, ops: [] }, open) && duplicateTodo({ text, ops: [] }, dropped)) continue;
          const t = attributed(runId ? `lage:${runId}` : "mail", () =>
            addMailTodo({ ticket: todo.ticket, text, kind: "other", owner: "me", refs: [...refs, ...factRefs], runId, due: f.due ?? null }),
          );
          if (!t.outcome) open.push(t);
          counted(t);
        }
        updated++;
      }
      // Facts worth keeping, without a todo (a birthday, an address): knowledge of their own.
      for (const f of answer.output?.facts ?? []) {
        const refs = (f.refs ?? []).map((r) => String(r).trim().replace(/^\[|\]$/g, "")).map((r) => (r.startsWith("mail:") ? r : `mail:${r}`)).filter((r) => known.has(r));
        if (refs.length) addFact({ subject: f.subject ?? "", text: f.text ?? "", refs });
      }
      // A must-do mail (a mandatory training, a signature) is never held back by what you dropped.
      const must = new Set(batch.filter(mustDo).map((m) => `mail:${m.key}`));
      for (const td of answer.output?.todos ?? []) {
        const text = td.text?.trim();
        const refs = (td.refs ?? []).map((r) => String(r).trim().replace(/^\[|\]$/g, "")).map((r) => (r.startsWith("mail:") ? r : `mail:${r}`)).filter((r) => known.has(r));
        if (!text || !refs.length) continue;
        const ticket = td.ticket?.trim().toUpperCase() ?? "";
        if (!duplicateTodo({ text, ops: [] }, open) && !refs.some((r) => must.has(r)) && duplicateTodo({ text, ops: [] }, dropped)) continue;
        // A line of your own notebook ("Notiz an mich" in Signal) is due the day it was written when it names no day itself.
        const noteLine = batch.find((m) => m.convId === "sg:Notiz an mich" && refs.includes(`mail:${m.key}`));
        const due = td.due ?? (noteLine ? isoDate(new Date(noteLine.receivedAt)) : null);
        const t = attributed(runId ? `lage:${runId}` : "mail", () =>
          addMailTodo({ ticket: tickets.includes(ticket) ? ticket : "", text, kind: isTodoKind(td.kind) ? td.kind : "other", owner: td.owner === "other" ? "other" : "me", refs, runId, due }),
        );
        if (!t.outcome) open.push(t);
        counted(t);
      }
      // The must-do mails the AI left without a todo: one from Zeff itself — none is missed.
      const answered = new Set(
        [...(answer.output?.todos ?? []), ...(answer.output?.updates ?? [])].flatMap((x) => (x.refs ?? []).map((r) => String(r).trim().replace(/^\[|\]$/g, "").replace(/^mail:/, ""))),
      );
      const mailOf = (key: string) => batch.find((m) => m.key === key) ?? getDb().select().from(emails).where(sql`${emails.key} = ${key}`).get();
      for (const left of mustDoLeftOut(batch, answered, open, mailOf)) {
        const t = attributed(runId ? `lage:${runId}` : "mail", () => addMailTodo({ ticket: "", text: left.text, kind: "other", owner: "me", refs: left.mails.map((m) => `mail:${m.key}`), runId }));
        if (!t.outcome) open.push(t);
        counted(t);
      }
      markReviewed(batch.map((m) => m.key));
      reviewed += batch.length;
    }
    if (added || merged || updated) emitChange("todos");
    // The new todos get their actions (a reply drafted for the message, a status …) now, in the background — not with the next briefing, hours later:
    // the ticket's detail view shows them with the todo.
    if (created.length && (await import("@/plugins/state")).isInstalled("auto-actions")) (await import("@/lib/work/ensure-actions")).ensureActions(created);
    // Your notes up to now are looked at (a failed run looks again next time).
    if (failed < batches.length) setPref("mailtodos:notes-at", startedAt);
    return {
      ok: failed < batches.length,
      reviewed,
      added,
      merged,
      updated,
      batches: batches.length,
      ...(failed ? { error: `${failed} von ${batches.length} Teilen fehlgeschlagen` } : {}),
    };
  })()
    .catch((e): MailTodosResult => {
      console.error("[mail-todos]", errorMessage(e));
      return { ok: false, reviewed: 0, added: 0, batches: 0, error: errorMessage(e) };
    })
    .finally(() => {
      setAccountFlag("__zeffMailTodos", null);
    });
  setAccountFlag("__zeffMailTodos", run);
  return run;
}
