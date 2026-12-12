import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * A merge blessed in words (lib/todos/merge-approval.ts): a message saying the MR can be merged counts as the approval the merge todo
 * waits for — named by the MR (!169, its link) or by the ticket the message or its thread names; the todo moves to you with the words
 * kept as a note. What doesn't bless (a question, "noch nicht") moves nothing.
 */

test("which words bless a merge — and which don't", async () => {
  const { approvesMerge } = await import("@/lib/todos/merge-approval");
  for (const yes of [
    "Der MR kann gemerged werden 👍",
    "Kann von mir aus gemergt werden.",
    "LGTM, please merge",
    "!169 ist freigegeben",
    "The pipeline is green — ready to merge.",
    "Sieht gut aus. Bitte mergen!",
    "Approved.",
    "Das sieht so aus wie aktuell auch? Dann einmal mergen",
  ])
    assert.ok(approvesMerge(yes), yes);
  for (const no of [
    "Kann der MR gemerged werden?",
    "Bitte noch nicht mergen.",
    "Don't merge yet, one review is open.",
    "Erst nach dem Review mergen.",
    "Der MR wartet auf die Freigabe.",
    "Wer kann das approven?",
    "Dann mergen wir morgen.",
  ])
    assert.ok(!approvesMerge(no), no);
});

test("a blessing message moves the merge todo it names to you — by the MR's !ref, or by the thread's ticket — once, with the words as a note", async () => {
  const store = await import("@/lib/todos/store");
  const { blessMergesFromMessage } = await import("@/lib/todos/merge-approval");
  const a = store.addFollowUp({ ticket: "SHOP-77", text: "MR !169 mergen, sobald freigegeben", kind: "merge", owner: "other", ops: [{ type: "gitlab-merge", project: "grp/repo", iid: 169, source: "test" }], parentId: null, workRunId: null, source: "test" });
  const b = store.addFollowUp({ ticket: "SHOP-88", text: "Die Kategoriebäume-Lieferung !201 zusammenführen", kind: "merge", owner: "other", ops: [{ type: "gitlab-merge", project: "grp/repo", iid: 201, source: "test" }], parentId: null, workRunId: null, source: "test" });
  assert.equal(store.getTodo(a.id)!.owner, "other");

  // Nothing blessed: nothing moves.
  assert.deepEqual(blessMergesFromMessage({ text: "Kann !169 gemerged werden?", by: "Tom", via: "Teams" }), []);
  assert.equal(store.getTodo(a.id)!.owner, "other");

  // The MR named: that todo, not the other.
  assert.deepEqual(blessMergesFromMessage({ text: "!169 kann gemerged werden", by: "Tom", via: "Teams", url: "https://teams/x" }), [a.id]);
  const moved = store.getTodo(a.id)!;
  assert.equal(moved.owner, "me");
  const note = moved.userNotes.at(-1)!;
  assert.match(note.text, /Tom \(Teams\)/);
  assert.match(note.text, /gemerged werden/);
  assert.equal(store.getTodo(b.id)!.owner, "other", "the other MR stays waiting");

  // Said again: already yours, nothing moves twice.
  assert.deepEqual(blessMergesFromMessage({ text: "!169 kann gemerged werden", by: "Tom", via: "Teams" }), []);

  // No MR named: the ticket the thread names finds the todo.
  assert.deepEqual(blessMergesFromMessage({ text: "Der MR kann gemerged werden", about: ["SHOP-88 Kategoriebäume"], by: "Tom", via: "Teams" }), [b.id]);
  assert.equal(store.getTodo(b.id)!.owner, "me");
});

test("words without any MR number: the link posted next to them (or in them, shown shortened) says which merge they bless", async () => {
  const store = await import("@/lib/todos/store");
  const { blessMergesFromMessage } = await import("@/lib/todos/merge-approval");
  const c = store.addFollowUp({ ticket: "SHOP-99", text: "TabAccordion nach main bringen", kind: "merge", owner: "other", ops: [{ type: "gitlab-merge", project: "grp/repo", iid: 289, source: "test" }], parentId: null, workRunId: null, source: "test" });
  const mine = store.addFollowUp({ ticket: "SHOP-111", text: "Footer-Anpassung ausliefern", kind: "merge", owner: "me", ops: [{ type: "gitlab-merge", project: "grp/repo", iid: 305, source: "test" }], parentId: null, workRunId: null, source: "test" });

  assert.deepEqual(blessMergesFromMessage({ text: "Dann einmal mergen", near: ["https://git.example/grp/repo/-/merge_requests/289"], by: "Tom", via: "Teams" }), [c.id]);

  // Already yours: nothing moves, but the words are kept on it.
  assert.deepEqual(blessMergesFromMessage({ text: "https://git.example/grp/repo/-/merge… LGTM", links: "https://git.example/grp/repo/-/merge_requests/305", by: "Tom", via: "Teams" }), []);
  assert.match(store.getTodo(mine.id)!.userNotes.at(-1)!.text, /LGTM/);
});

test("a merge that ran is kept to follow its pipeline — once per merge request — and the view language draws it", async () => {
  const { followMerge, followedMerges } = await import("@/lib/todos/followed-merges");
  followMerge({ project: "grp/repo", iid: 12, todo: 1, ticket: "SHOP-1" });
  followMerge({ project: "grp/repo", iid: 12, todo: 1, ticket: "SHOP-1" });
  assert.deepEqual(followedMerges().map((m) => [m.project, m.iid, m.ticket]), [["grp/repo", 12, "SHOP-1"]]);
});
