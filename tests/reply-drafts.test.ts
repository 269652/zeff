import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/** A worker doesn't post in a review thread itself: its answers are drafts on the ticket — one todo, one action per thread — that you send. */
setupTempData();

test("drafted replies gather on one todo of the ticket; a second draft for a thread replaces the first", async () => {
  const { addReplyDraft, getTodo, listTodos, REPLY_DRAFTS_SOURCE } = await import("@/lib/todos/store");
  addReplyDraft({ ticket: "shop-567", note: "note:524681", body: "Bleibt nötig." });
  const t = addReplyDraft({ ticket: "SHOP-567", note: "note:524682", body: "Siehe oben." });
  addReplyDraft({ ticket: "SHOP-567", note: "note:524681", body: "Bleibt nötig — Begründung." });
  const open = listTodos({ status: "open", ticket: "SHOP-567" }).filter((x) => x.source === REPLY_DRAFTS_SOURCE);
  assert.equal(open.length, 1, "one todo for the drafts");
  const ops = getTodo(t.id)!.ops;
  assert.equal(ops.length, 2);
  assert.deepEqual(ops.map((o) => o.type), ["gitlab-reply", "gitlab-reply"]);
  assert.match(String((ops.find((o) => o.type === "gitlab-reply" && o.note === "note:524681") as { body: string }).body), /Begründung/);
  assert.throws(() => addReplyDraft({ ticket: "SHOP-567", note: "kein-kommentar", body: "x" }));
});

test("a question with answers on offer keeps them in its text and gives them back", async () => {
  const { withOptions, splitOptions } = await import("@/lib/work/question-options");
  const q = withOptions("Welche Variante?", ["Nur den Abstand", " Beides ", ""]);
  assert.equal(q, "Welche Variante?\n▸ Nur den Abstand\n▸ Beides");
  assert.deepEqual(splitOptions(q), { question: "Welche Variante?", options: ["Nur den Abstand", "Beides"] });
  assert.deepEqual(splitOptions("Ohne Auswahl?"), { question: "Ohne Auswahl?", options: [] });
});

test("the drafts go out one by one, each outcome reported — a failure stops the rest, the posted ones are off the todo", async () => {
  const store = await import("@/lib/todos/store");
  const { sendDrafts } = await import("@/plugins/workspace/reply-drafts");
  const t = store.addReplyDraft({ ticket: "SHOP-9", note: "note:1", body: "Eins." });
  store.addReplyDraft({ ticket: "SHOP-9", note: "note:2", body: "Zwei." });
  const events: { type: string; note?: string }[] = [];
  // (nothing reaches GitLab here: the comments aren't among the synced ones — the first fails, and the second isn't tried)
  await sendDrafts(1, t.id, undefined, (e) => events.push(e as never));
  const kinds = events.map((e) => `${e.type}${e.note ? `:${e.note}` : ""}`);
  assert.ok(kinds.includes("posting:note:1"), kinds.join());
  assert.ok(kinds.includes("failed:note:1"), kinds.join());
  assert.ok(!kinds.some((k) => k.endsWith("note:2")), "stops at the first failure");
  assert.equal(events.at(-1)?.type, "done");
  assert.equal(store.getTodo(t.id)!.ops.length, 2, "nothing was taken off");
});
