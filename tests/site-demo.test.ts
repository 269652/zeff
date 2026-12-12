import assert from "node:assert/strict";
import test from "node:test";
import * as Z from "../site/demo/engine.js";

/** The website's demo (site/demo/engine.js): what its imitated automations and AI do with the made-up data. */

const now = new Date("2026-03-10T10:00:00"); // a Tuesday

const find = (s: ReturnType<typeof Z.seed>, start: string) => s.todos.find((t: { text: string }) => t.text.startsWith(start))!;

test("sync brings messages and makes todos of them, then says nothing is new", () => {
  const s = Z.seed(now);
  const before = s.todos.length;
  Z.sync(s, now);
  assert.equal(s.todos.length, before + 1);
  assert.ok(find(s, "Fix guest checkout").context.length);
  Z.sync(s, now);
  Z.sync(s, now);
  assert.equal(Z.sync(s, now)[0].text, "Synced: nothing new.");
});

test("a payment settles its todo only when the bank booking arrives", () => {
  const s = Z.seed(now);
  const todo = find(s, "Pay the home");
  Z.runAction(s, todo.id, 0, {}, now);
  assert.equal(todo.status, "open");
  Z.sync(s, now);
  assert.equal(todo.status, "done");
  assert.equal(s.debts[0].open, 0);
});

test("a reply completes the todo, and an answer comes back", () => {
  const s = Z.seed(now);
  const todo = find(s, "Send Thomas");
  Z.runAction(s, todo.id, 0, { text: "482.7" }, now);
  assert.equal(todo.status, "done");
  Z.sync(s, now);
  assert.ok(Z.messages(s).some((m: { body: string }) => m.body === "Got it, thank you!"));
});

test("an agent run asks before going on; delivering moves the ticket and settles the todo", () => {
  const s = Z.seed(now);
  const todo = find(s, "Answer the review");
  const { run: id } = Z.runAction(s, todo.id, 0, {}, now)!;
  for (let i = 0; i < 20; i++) Z.stepRun(s, id, null, now);
  const run = s.runs[0];
  assert.equal(run.status, "asking");
  Z.stepRun(s, id, "English only", now);
  for (let i = 0; i < 20; i++) Z.stepRun(s, id, null, now);
  assert.equal(run.status, "done");
  Z.deliverRun(s, id, now);
  assert.equal(s.tickets.find((t: { key: string }) => t.key === "SHOP-561")!.status, "Review");
  assert.equal(todo.status, "done");
});

test("rules and plugins switched off change what happens", () => {
  const s = Z.seed(now);
  s.rules.derive = false;
  s.plugins.teams = false;
  const before = s.todos.length;
  Z.sync(s, now);
  assert.equal(s.todos.length, before);
  assert.ok(!Z.messages(s).some((m: { channel: string }) => m.channel === "Teams"));
});

test("a typed todo gets its day, person and amount; the assistant acts on the data", () => {
  const s = Z.seed(now);
  assert.deepEqual(Z.readSentence("pay Jonas 20 € on Friday", now), { text: "pay Jonas 20 €", due: "2026-03-13", who: "Jonas", amount: 20 });
  Z.ask(s, "Remind me to call Paula tomorrow", now);
  assert.equal(find(s, "call Paula").due, "2026-03-11");
  assert.match(Z.ask(s, "When did I last hear from Lena?", now)!, /three slides/);
});

test("the demo survives being stored in the browser", () => {
  const s = Z.seed(now);
  const back = JSON.parse(JSON.stringify(s));
  assert.deepEqual(back, s);
  Z.sync(back, now);
});
