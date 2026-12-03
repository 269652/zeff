import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/** A refusal whose deadline stands far below its first lines — as a bank writes it. */
const REFUSAL = `Sehr geehrte Frau Berg,\n\nvielen Dank für Ihre Nachricht sowie Ihr Angebot.\n\n${"Nach Prüfung der Unterlagen können wir dem Vorschlag nicht zustimmen. ".repeat(24)}\n\nWir bitten Sie, uns bis zum 15.12.2030 die schriftlichen Vereinbarungen zu übersenden.\n\n-----Ursprüngliche Nachricht-----\nVon: Anna Berg\nGesendet: Montag\n\nMein altes Angebot, bis zum 01.11.2030.`;

test("a mail's whole text is kept beside its preview, and its key stays", async () => {
  const { toMailInput, previewOf } = await import("@/plugins/imap-mail/map");
  const { saveMails, keyOf } = await import("@/lib/mail/store");
  const { getDb, schema } = await import("@/db");
  const meta = { account: "m1", path: "INBOX", uidValidity: "1", uid: 1, flags: [] as string[], hasAttachments: false, folder: "Post", mailbox: "Post", sent: false, me: "anna@example.com" };
  const m = toMailInput({ messageId: "<a@x>", from: { value: [{ name: "Bank", address: "bank@example.com" }] }, subject: "AW: Az 1/2-3", date: new Date("2030-12-03T08:00:00Z"), text: REFUSAL }, meta);
  assert.equal(m.preview, previewOf({ text: REFUSAL }));
  assert.equal(m.preview.length, 1000);
  assert.match(m.body ?? "", /15\.12\.2030/);
  const row = () => getDb().select().from(schema.emails).all().find((r) => r.key === keyOf(m))!;
  saveMails([m]);
  assert.match(row().body ?? "", /15\.12\.2030/);
  // A short mail needs none: the preview is all of it.
  assert.equal(toMailInput({ messageId: "<b@x>", subject: "Kurz", text: "Hallo" }, meta).body, undefined);
  // A mail kept before gets its whole text when it is read again.
  getDb().update(schema.emails).set({ body: null }).run();
  saveMails([m]);
  assert.match(row().body ?? "", /15\.12\.2030/);
});

test("the review reads an answer in a conversation of yours whole, without what it quotes", async () => {
  const { mailLine, mailReviewPrompt } = await import("@/lib/todos/mail-todos");
  const mail = { key: "k1", convId: "c1", receivedAt: "2030-12-03T08:00:00Z", folder: "Post", fromName: "Bank", fromEmail: "bank@example.com", subject: "AW: Az 1/2-3", preview: REFUSAL.slice(0, 1000), body: REFUSAL };
  assert.doesNotMatch(mailLine(mail), /15\.12\.2030/, "a mail of no case: its first lines");
  const whole = mailLine(mail, true);
  assert.match(whole, /bis zum 15\.12\.2030/);
  assert.doesNotMatch(whole, /Mein altes Angebot/, "what it quotes isn't new");
  // A forwarded mail's quoted part is what it is about.
  assert.match(mailLine({ ...mail, subject: "WG: Az 1/2-3" }, true), /Mein altes Angebot/);

  const prompt = mailReviewPrompt({ tickets: [], open: [], verdicts: { dropped: [], done: [] }, mails: [mail], whole: new Set(["c1"]) });
  assert.match(prompt, /bis zum 15\.12\.2030/);
  assert.doesNotMatch(mailReviewPrompt({ tickets: [], open: [], verdicts: { dropped: [], done: [] }, mails: [mail] }), /15\.12\.2030/);
});

test("the review sees which open todo waits for the other side", async () => {
  const { mailReviewPrompt } = await import("@/lib/todos/mail-todos");
  const { addMailTodo, listTodos } = await import("@/lib/todos/store");
  addMailTodo({ ticket: "", text: "Auf Antwort der Werkstatt zum Kostenvoranschlag warten", kind: "reply", owner: "other", refs: [], runId: null });
  const prompt = mailReviewPrompt({ tickets: [], open: listTodos({ status: "open" }), verdicts: { dropped: [], done: [] }, mails: [] });
  assert.match(prompt, /Werkstatt zum Kostenvoranschlag warten[^\n]*ICH WARTE/);
});

const email = async (key: string, fromName: string, at: string) => {
  const { getDb, schema } = await import("@/db");
  getDb().insert(schema.emails).values({ key, convId: key, folder: "Post", fromName, fromEmail: null, subject: "Az 7010733", preview: "…", receivedAt: at, syncedAt: at }).run();
};

/** The case: "wait for the answer" is open, the answer comes — what it asks of you must not vanish into the waiting. */
test("the answer a todo waited for turns it into yours: new text, new deadline, its done-suggestion gone", async () => {
  const { addMailTodo, addTodoContext, getTodo, suggestDone } = await import("@/lib/todos/store");
  await email("sent", "Ich", "2030-11-30T22:00:00Z");
  await email("answer", "Bank", "2030-12-03T08:00:00Z");
  const waiting = addMailTodo({ ticket: "", text: "Auf Antwort der Bank zum Ratenvorschlag Az. 7010733000 warten", kind: "reply", owner: "other", refs: ["mail:sent"], runId: null });
  // (What the review does first: the new mail noted on the waiting todo, which it takes for done.)
  addTodoContext(waiting.id, ["mail:answer"], "Die Bank hat geantwortet.", "Mail-Durchsicht");
  suggestDone(waiting.id, "Mail-Durchsicht", "Antwort ist da.");
  const t = addMailTodo({ ticket: "", text: "Der Bank bis 15.12. die Vereinbarungen zu Az. 7010733000 senden", kind: "reply", owner: "me", refs: ["mail:answer"], runId: null, due: "2030-12-15" });
  assert.equal(t.outcome, "merged");
  assert.equal(t.id, waiting.id);
  const now = getTodo(waiting.id)!;
  assert.equal(now.text, "Der Bank bis 15.12. die Vereinbarungen zu Az. 7010733000 senden");
  assert.equal(now.owner, "me");
  assert.equal(now.due, "2030-12-15");
  assert.ok(!now.workerDone, "no done-suggestion left on what is now to do");
  assert.ok(now.userNotes.some((n) => n.text.includes("Auf Antwort der Bank")), "what it waited for stays as a note");
});

test("a repeat that is no answer leaves a waiting todo waiting", async () => {
  const { addMailTodo, getTodo } = await import("@/lib/todos/store");
  await email("mine2", "Ich", "2030-11-30T22:00:00Z");
  await email("older", "Amt", "2030-11-20T08:00:00Z");
  await email("mine3", "Ich", "2030-12-02T08:00:00Z");
  const waiting = addMailTodo({ ticket: "", text: "Auf den Bescheid des Amts zu Zeichen 5566778 warten", kind: "reply", owner: "other", refs: ["mail:mine2"], runId: null });
  // From an older mail of theirs, and from a newer one of your own: neither is their answer.
  for (const ref of ["mail:older", "mail:mine3"]) {
    addMailTodo({ ticket: "", text: "Unterlagen zu Zeichen 5566778 heraussuchen", kind: "other", owner: "me", refs: [ref], runId: null });
    assert.equal(getTodo(waiting.id)!.owner, "other", ref);
    assert.match(getTodo(waiting.id)!.text, /warten$/, ref);
  }
});
