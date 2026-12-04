import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * The Teams-Durchsicht: a colleague asks in a Teams chat to make tickets of the conversation — each ticket it would be comes out as a
 * todo carrying its draft (jira-create, proposed: one click creates it); the messages are read once; Teams' own threads and your own
 * messages alone ask nothing.
 */
setupTempData();

const NOW = Date.parse("2026-12-04T14:00:00Z");

function msg(db: import("better-sqlite3").Database, v: { conv: string; id: string; by: string; at: string; text: string; kind?: string; place?: string }) {
  db.prepare(
    "insert into teams_messages (key, kind, conversation_id, message_id, place, sender_name, sent_at, html, text, link, synced_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(`${v.conv}|${v.id}`, v.kind ?? "pm", v.conv, v.id, v.place ?? "Chat with Christopher Ressl", v.by, v.at, v.text, v.text, `https://teams.microsoft.com/l/message/${v.conv}/${v.id}`, v.at);
}

test("Christopher asks for tickets from the chat: one todo per ticket, each with its draft — read once", async () => {
  const { getSqlite } = await import("@/db");
  const review = await import("@/plugins/teams/todo-review");
  const { getTodo, listTodos } = await import("@/lib/todos/store");
  const db = getSqlite();
  db.prepare("insert or replace into jira_tickets (key, summary, status, mine, active, url) values ('BMG-567', 'Tabs für Akkordeons', 'In Progress', 1, 1, 'https://jira.example/browse/BMG-567')").run();
  const conv = "19:abc_def@unq.gbl.spaces";
  msg(db, { conv, id: "1", by: "Christopher Ressl", at: "2026-12-04T13:24:12Z", text: "Content auf ne deleted page geht vermutlich ausm Typo3 context heraus nicht" });
  msg(db, { conv, id: "2", by: "Christopher Ressl", at: "2026-12-04T13:39:32Z", text: "Lieber Abbrechen und klarere Log in den Steps als ein Silent Report." });
  msg(db, { conv, id: "3", by: "Christopher Ressl", at: "2026-12-04T13:40:38Z", text: "Hast du deinen Agent mit Jira verbunden? Kannst du das einmal laufen lassen und daraus Tickets erstellen lassen?" });
  msg(db, { conv, id: "4", by: "Moritz Roessler", at: "2026-12-04T13:41:00Z", text: "Ja klar kann ich machen." });
  msg(db, { conv: "48:notifications", id: "9", by: "Teams", at: "2026-12-04T13:00:00Z", text: "Neue Anmeldung", kind: "chat", place: "Group chat" });
  msg(db, { conv: "19:mine@unq.gbl.spaces", id: "5", by: "Moritz Roessler", at: "2026-12-04T12:00:00Z", text: "Bin gleich da." });

  const prompts: string[] = [];
  const ai: import("@/plugins/teams/todo-review").TeamsReviewAi = async (p) => {
    prompts.push(p);
    return {
      todos: [
        {
          text: "Ticket anlegen: Migration bricht bei gelöschten Seiten mit klarem Log ab",
          refs: ["1", "2", "3"],
          create: { ticket: "BMG", summary: "Migration bricht bei gelöschten Seiten mit klarem Log ab", issueType: "Task", body: "## Hintergrund\nChristopher Ressl (Teams, 4.12.) …\n\n## Akzeptanzkriterien\n- Abbruch mit Log" },
        },
        { text: "Ticket anlegen: Tabs-Feinschliff", refs: ["3"], ticket: "BMG-567", create: { ticket: "BMG-567", summary: "Tabs-Feinschliff", issueType: "Story", body: "Aus BMG-567 …" } },
        { text: "Christopher Ressl Bescheid geben, dass die Tickets angelegt sind", refs: ["3", "4"] },
        { text: "Etwas aus einer erfundenen Nachricht", refs: ["77"] },
      ],
    };
  };
  const r = await review.reviewTeamsForTodos({ ai, me: ["moritz roessler"], now: NOW });
  assert.equal(prompts.length, 1, "one conversation asks something: one call");
  assert.match(prompts[0], /★ \[3\] 2026-12-04 13:40 Christopher Ressl: Hast du deinen Agent/);
  assert.match(prompts[0], /\[4\] 2026-12-04 13:41 Ich: Ja klar/);
  assert.doesNotMatch(prompts[0], /Neue Anmeldung|Bin gleich da/, "Teams' own thread and a chat of only yours are not read");
  assert.match(prompts[0], /## Projekte\nBMG/);
  assert.equal(r.added, 3);

  const made = listTodos({ status: "open" }).filter((t) => t.source === "Teams-Durchsicht");
  const create = made.find((t) => /gelöschten Seiten/.test(t.text))!;
  assert.deepEqual(create.refs, ["teams:19:abc_def@unq.gbl.spaces|1", "teams:19:abc_def@unq.gbl.spaces|2", "teams:19:abc_def@unq.gbl.spaces|3"]);
  const op = create.ops[0] as Extract<(typeof create.ops)[number], { type: "jira-create" }>;
  assert.equal(op.type, "jira-create");
  assert.equal(op.ticket, "BMG", "no source ticket: its project alone");
  assert.match(op.body, /Akzeptanzkriterien/);
  assert.match(getTodo(create.id)!.autoOpsWhy ?? "", /Teams-Chat \(Christopher Ressl\)/, "proposed — one click");
  const linked = made.find((t) => /Tabs-Feinschliff/.test(t.text))!;
  assert.equal(linked.ticket, "", "not a ticket of the briefing: the todo stays without one (else the list wouldn't show it) — its draft links it");
  assert.equal((linked.ops[0] as { ticket: string }).ticket, "BMG-567");
  assert.equal(made.find((t) => /Bescheid/.test(t.text))!.ops.length, 0);

  // Read once: nothing new, no call.
  assert.equal((await review.reviewTeamsForTodos({ ai, me: ["moritz roessler"], now: NOW })).reviewed, 0);
  assert.equal(prompts.length, 1);
});

test("jira-create keeps a project key without a source ticket; a ticket key as before", async () => {
  const { actionOf } = await import("@/plugins/actions/catalog");
  const a = actionOf("jira-create");
  assert.equal(a.clean({ type: "jira-create", ticket: "BMG", summary: "S", body: "B" }, { ticket: "" } as never)?.ticket, "BMG");
  assert.equal(a.clean({ type: "jira-create", ticket: "bmg-12", summary: "S", body: "B" }, { ticket: "" } as never)?.ticket, "BMG-12");
  assert.equal(a.clean({ type: "jira-create", ticket: "BMG", summary: "S", body: "B" }, { ticket: "ABC-1" } as never)?.ticket, "ABC-1");
});
