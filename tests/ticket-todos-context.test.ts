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

test("a ticket's timeline shows what its todos came from, whatever its kind — a todo put on it afterwards brings its sources along", async () => {
  const teams = await seed("SHOP-85", "5");
  const other = await seed("SHOP-85", "6");
  const { getSqlite } = await import("@/db");
  getSqlite().prepare("insert or replace into jira_comments (id, ticket, author, at, body) values ('c-85', 'SHOP-85', 'Kim Muster', '2026-12-14T08:00:00Z', 'Bitte die Sortierung prüfen')").run();
  // (a connector's thing — a plugin's source: nothing in the kernel knows its kind)
  (await import("@/lib/source-items")).saveSourceItem({ ref: "acme:issue-7", site: "Acme Tracker", title: "Suche zeigt alte Rezepte", author: "Sam Probe", at: "2026-12-13T10:00:00Z", excerpt: "Die Treffer sind nicht nach Datum sortiert.", url: "https://tracker.example/7" });
  const w = await import("@/plugins/workspace/store");
  const store = await import("@/lib/todos/store");
  const { ticketWorkbench } = await import("@/plugins/workspace/ticket-workbench");
  const db = w.createPage({ kind: "database", title: "Tickets", schema: { titleName: "Summary", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [] } });
  const row = w.addRow(db, { title: "Suche im Shop", cells: { ticketkey: "SHOP-85" } });
  const loose = store.addRefTodo({ ticket: "", text: "Solr für die Rezeptsuche konfigurieren", kind: "other", refs: [teams], runId: null }, { source: "Teams-Durchsicht", prefix: "teams:", gate: false });
  const fromTracker = store.addRefTodo({ ticket: "", text: "Alte Rezepte in der Suche ansehen", kind: "other", refs: ["acme:issue-7"], runId: null }, { source: "Acme", prefix: "acme:", gate: false });
  const onComment = store.addRefTodo({ ticket: "SHOP-85", text: "Sortierung prüfen", kind: "other", refs: ["jira-comment:c-85"], runId: null }, { source: "Jira", prefix: "jira-comment:", gate: false });
  const wrong = store.addRefTodo({ ticket: "SHOP-85", text: "Gehört woanders hin", kind: "other", refs: [other], runId: null }, { source: "Teams-Durchsicht", prefix: "teams:", gate: false });
  store.setTodoStatus(wrong.id, "dismissed");
  const sources = async () => (await ticketWorkbench(row)).timeline.filter((x) => x.kind === "source");

  assert.deepEqual(await sources(), [], "on no ticket yet: not the ticket's");
  store.setTodoTicket(loose.id, "SHOP-85");
  store.setTodoTicket(fromTracker.id, "SHOP-85");
  const got = await sources();
  assert.deepEqual(
    got.map((x) => [x.title, x.by, x.todos]),
    [
      ["Teams-Nachricht · Shop Devs", "Alex Beispiel", [loose.id]],
      ["Acme Tracker: Suche zeigt alte Rezepte", "Sam Probe", [fromTracker.id]],
    ],
    "each kind the same way, newest first; the dismissed todo's message is none of them",
  );
  assert.match(got[0].body!, /Anleitung für Solr/);
  assert.equal(got[1].url, "https://tracker.example/7");
  const comment = (await ticketWorkbench(row)).timeline.filter((x) => x.ref === "jira-comment:c-85");
  assert.deepEqual(comment.map((x) => [x.kind, x.todos]), [["comment", [onComment.id]]], "a source on the timeline already: once, with its todo");
});

test("an agent (or the assistant) puts a todo on its ticket through Zeff's MCP server: todo_set_ticket", async () => {
  (await import("@/plugins/state")).setInstalled("todos", true);
  const store = await import("@/lib/todos/store");
  const loose = store.addFollowUp({ ticket: "", text: "Solr-Kern neu laden", kind: "other", parentId: null as unknown as number, workRunId: null, source: "test" });
  const { handleMcp } = await import("@/mcp/http");
  const { accountToken } = await import("@/lib/account-tokens");
  const H = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${accountToken("mcp", "default")}` };
  const post = async (body: unknown) => {
    const res = await handleMcp(new Request("http://127.0.0.1/api/mcp", { method: "POST", headers: H, body: JSON.stringify(body) }), undefined);
    const text = await res.text();
    const data = text.trim().startsWith("{") ? text : text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("");
    return JSON.parse(data) as { result?: { content?: { text?: string }[]; isError?: boolean } };
  };
  await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  const call = async (args: Record<string, unknown>) => (await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "todo_set_ticket", arguments: args } })).result!;
  assert.match((await call({ todo: `T-${loose.id}`, ticket: "shop-85" })).content![0].text!, new RegExp(`T-${loose.id} is on SHOP-85 now \\(was: no ticket\\)`));
  assert.equal(store.getTodo(loose.id)?.ticket, "SHOP-85");
  const bad = await call({ todo: `T-${loose.id}`, ticket: "kein Schlüssel" });
  assert.equal(bad.isError, true);
  assert.equal(store.getTodo(loose.id)?.ticket, "SHOP-85");
  assert.equal((await call({ todo: "T-999999", ticket: "SHOP-85" })).isError, true);
});
