import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A ticket's todos together, each with what it came from: on the ticket's page (ticketTodos) and in the brief of a worker on the ticket
 * (briefFor) — a colleague's Teams message a todo was made from reaches the agent working on the ticket. And the Teams-Durchsicht sees
 * what each ticket is about, so a message that doesn't name the ticket still finds it.
 */
setupTempData();

const CONV = "19:shopdevs@thread.v2";

async function seed(key: string, n: string) {
  const { getSqlite } = await import("@/db");
  const db = getSqlite();
  db.prepare("insert or replace into jira_tickets (key, summary, status, mine, active, description, url) values (?, 'Suche im Shop', 'In Progress', 1, 1, 'Die Rezeptsuche soll Treffer nach Relevanz sortieren.', ?)").run(key, `https://jira.example/browse/${key}`);
  const at = "2026-12-15T09:12:00Z";
  db.prepare(
    "insert into teams_messages (key, kind, conversation_id, message_id, place, sender_name, sent_at, html, text, link, synced_at) values (?, 'chat', ?, ?, 'Shop Devs', 'Alex Beispiel', ?, ?, ?, ?, ?)",
  ).run(`${CONV}|${n}`, CONV, n, at, "Die README hat jetzt eine Anleitung für Solr in der Rezeptsuche", "Die README hat jetzt eine Anleitung für Solr in der Rezeptsuche", `https://teams.example/${n}`, at);
  return `teams:${CONV}|${n}`;
}

test("a worker on a ticket gets the ticket's other open todos with what they came from (the Teams message in full)", async () => {
  const ref = await seed("SHOP-41", "1");
  const store = await import("@/lib/todos/store");
  const { briefFor } = await import("@/lib/work/brief");
  const fromTeams = store.addRefTodo({ ticket: "SHOP-41", text: "Solr-Konfiguration anhand der README einrichten", kind: "other", refs: [ref], runId: null }, { source: "Teams-Durchsicht", prefix: "teams:" });
  const work = store.addFollowUp({ ticket: "SHOP-41", text: "Suche umbauen", kind: "other", parentId: null as unknown as number, workRunId: null, source: "test" });
  const brief = briefFor(work);
  assert.match(brief, /## Weitere offene Todos zu diesem Ticket — mit dem, woraus sie entstanden sind/);
  assert.match(brief, new RegExp(`\\[${fromTeams.id}\\] [^\\n]*Solr-Konfiguration anhand der README einrichten\\n  Woher:\\n  - \\[teams:[^\\]]+\\] Teams-Nachricht von Alex Beispiel in Shop Devs[^\\n]*\\n    Die README hat jetzt eine Anleitung für Solr`));
  assert.doesNotMatch(briefFor(work, { others: false }), /Solr-Konfiguration/, "a checker: without the other todos");

  // (a todo on no ticket: not every open todo as "this ticket's")
  const loose = store.addFollowUp({ ticket: "", text: "Etwas ohne Ticket", kind: "other", parentId: null as unknown as number, workRunId: null, source: "test" });
  assert.doesNotMatch(briefFor(loose), /Weitere offene Todos/);
});

test("the ticket's page reads all your todos on it, open first, each with what it came from — from the board row and from its job", async () => {
  const ref = await seed("SHOP-52", "2");
  const w = await import("@/plugins/workspace/store");
  const store = await import("@/lib/todos/store");
  const { ticketTodos } = await import("@/plugins/workspace/ticket-workbench");
  const src = w.createPage({ kind: "database", title: "Tickets", schema: { titleName: "Summary", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [] } });
  const row = w.addRow(src, { title: "Suche im Shop", cells: { ticketkey: "shop-52" } });
  const a = store.addRefTodo({ ticket: "SHOP-52", text: "Solr-Konfiguration einrichten", kind: "other", refs: [ref], runId: null }, { source: "Teams-Durchsicht", prefix: "teams:" });
  const b = store.addFollowUp({ ticket: "SHOP-52", text: "Relevanz-Sortierung testen", kind: "other", parentId: null as unknown as number, workRunId: null, source: "test" });
  store.setTodoStatus(b.id, "done");
  const c = store.addFollowUp({ ticket: "SHOP-52", text: "Mit dem Team die Felder abstimmen", kind: "other", parentId: null as unknown as number, workRunId: null, source: "test" });

  const r = await ticketTodos(row);
  assert.equal(r.key, "SHOP-52");
  assert.deepEqual(r.todos.map((x) => x.todo.id), [a.id, c.id, b.id], "open first, then the closed ones");
  assert.equal(r.closed, 1);
  const teams = r.todos[0].from.find((s) => s.source === "teams");
  assert.ok(teams && teams.source === "teams" && /Anleitung für Solr/.test(teams.teams.text), "the Teams message it came from");

  // (from its job on an agent board: the same)
  const j = await import("@/plugins/workspace/jobs");
  const { sendRow } = await import("@/plugins/workspace/links");
  const job = sendRow(row, j.createJobsDatabase(null, "Agenten")).row;
  assert.deepEqual((await ticketTodos(job)).todos.map((x) => x.todo.id), [a.id, c.id, b.id]);

  const none = w.addRow(src, { title: "Ohne Schlüssel", cells: {} });
  assert.deepEqual(await ticketTodos(none), { key: null, todos: [], closed: 0 });
});

test("the Teams-Durchsicht sees what each ticket is about — a message about the search's Solr finds the ticket titled only „Suche im Shop“", async () => {
  await seed("SHOP-63", "3");
  const review = await import("@/plugins/teams/todo-review");
  const prompts: string[] = [];
  await review.reviewTeamsForTodos({ ai: async (p) => (prompts.push(p), { todos: [] }), me: ["ich selbst"], now: Date.parse("2026-12-15T10:00:00Z") });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /- SHOP-63 — Suche im Shop \(In Progress\)\n  Worum es geht: Die Rezeptsuche soll Treffer nach Relevanz sortieren\./);
  assert.match(prompts[0], /auch wenn die Nachricht den Schlüssel nicht nennt: erkenne das Ticket am Inhalt/);
});

test("a todo the Teams-Durchsicht made on no ticket, put on it by you: it shows on the ticket's page and goes to its workers with its message", async () => {
  const ref = await seed("SHOP-74", "4");
  const store = await import("@/lib/todos/store");
  const { briefFor } = await import("@/lib/work/brief");
  const loose = store.addRefTodo({ ticket: "", text: "Solr anhand der README einrichten", kind: "other", refs: [ref], runId: null }, { source: "Teams-Durchsicht", prefix: "teams:" });
  const work = store.addFollowUp({ ticket: "SHOP-74", text: "Suche fertig machen", kind: "other", parentId: null as unknown as number, workRunId: null, source: "test" });
  assert.doesNotMatch(briefFor(work), /Solr anhand der README/);

  assert.throws(() => store.setTodoTicket(loose.id, "keine Nummer"), /ticket key/);
  assert.equal(store.setTodoTicket(loose.id, " shop-74 ").ticket, "SHOP-74");
  assert.match(briefFor(work), /Solr anhand der README einrichten\n  Woher:\n  - \[teams:[^\]]+\] Teams-Nachricht von Alex Beispiel/);
  assert.ok(store.listTodos({ ticket: "SHOP-74", status: "open" }).some((x) => x.id === loose.id));

  assert.equal(store.setTodoTicket(loose.id, "").ticket, "", "and off it again");
  assert.doesNotMatch(briefFor(work), /Solr anhand der README/);
});
