import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A todo list asks for the sources of all its todos at once: every Teams message and mail they name is found, not the first 50 / 100 —
 * the todos further down kept their context empty before.
 */
setupTempData();

test("a list of todos with more messages than one lookup used to take: each todo finds its Teams messages and mails", async () => {
  const { getSqlite } = await import("@/db");
  const { addRefTodo, getTodo } = await import("@/lib/todos/store");
  const { todoSources } = await import("@/lib/todos/sources");
  const { teamsMessagesByKeys } = await import("@/lib/teams/store");
  const { mailsByKeys } = await import("@/lib/mail/store");
  const db = getSqlite();
  const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 8, i)).toISOString();
  const teams = db.prepare("insert into teams_messages (key, kind, conversation_id, message_id, place, sender_name, sent_at, html, text, link, synced_at) values (?, 'pm', ?, ?, 'Chat', 'A colleague', ?, ?, ?, '', ?)");
  const mail = db.prepare("insert into emails (key, conv_id, subject, preview, received_at, synced_at) values (?, ?, ?, ?, ?, ?)");
  const ids: number[] = [];
  for (let i = 0; i < 70; i++) {
    const conv = `19:chat${i}@unq.gbl.spaces`;
    for (const m of ["1", "2"]) teams.run(`${conv}|${m}`, conv, m, at(i), `Question ${i}.${m}`, `Question ${i}.${m}`, at(i));
    mail.run(`m${i}a`, `c${i}`, `Mail ${i}a`, `Mail ${i}a`, at(i), at(i));
    mail.run(`m${i}b`, `c${i}`, `Mail ${i}b`, `Mail ${i}b`, at(i), at(i));
    const t = addRefTodo({ ticket: "", text: `Answer question ${i}`, kind: "reply", refs: [`teams:${conv}|1`, `teams:${conv}|2`, `mail:m${i}a`, `mail:m${i}b`], runId: null }, { source: "Test", prefix: "", gate: false }) as { id: number };
    ids.push(t.id);
  }
  // The lookups themselves: all 140 of each.
  assert.equal(teamsMessagesByKeys(Array.from({ length: 70 }, (_, i) => [`19:chat${i}@unq.gbl.spaces|1`, `19:chat${i}@unq.gbl.spaces|2`]).flat()).size, 140);
  assert.equal(mailsByKeys(Array.from({ length: 70 }, (_, i) => [`m${i}a`, `m${i}b`]).flat()).size, 140);
  // The list's sources: the last todo has its messages as much as the first.
  const todos = ids.map((id) => getTodo(id)!);
  const sources = todoSources(todos, []);
  for (const t of [todos[0], todos[69]]) {
    const kinds = t.refs.map((r) => sources[r]?.source ?? "missing");
    assert.deepEqual(kinds, ["teams", "teams", "mail", "mail"], `T-${t.id}'s sources`);
  }
  assert.equal(Object.keys(sources).filter((k) => k.startsWith("teams:")).length, 140);
});
