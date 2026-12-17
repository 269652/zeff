import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A colleague's instruction in a chat about a ticket's merge request — naming its branch, not its key ("after the merge, make the
 * pages on Test …"): it is in the ticket's brief for the agents, in full up to a page, and in the ticket's timeline as a source.
 */
setupTempData();

test("a chat naming the ticket's branch: in its brief (not cut off) and its timeline", async () => {
  const { getSqlite } = await import("@/db");
  const d = getSqlite();
  const msg = (key: string, text: string, at: string) =>
    d.prepare("insert into teams_messages (key, kind, conversation_id, message_id, place, sender_name, sent_at, html, text, link, synced_at) values (?, 'pm', 'c', ?, 'Chat with Ana', 'Ana Weber', ?, '', ?, 'https://teams/x', 'x')").run(key, key, at, text);
  d.prepare("insert into gitlab_items (key, kind, project, project_url, ref, title, body, state, created_at, updated_at, url, branch, synced_at) values ('mr1', 'mr', 'acme/web', 'https://git/acme/web', '!12', 'PROJ-41 Footer', '', 'opened', '2026-12-10T08:00:00Z', '2026-12-10T08:00:00Z', 'https://git/acme/web/-/merge_requests/12', 'feature/PROJ-41-footer', 'x')").run();
  const pages = Array.from({ length: 12 }, (_, i) => `Seite ${i + 1}: Footer-Variante ${i + 1}`).join(", ");
  msg("c|1", `feature/PROJ-41-footer passt, kann gemergt werden. Danach auf Test bitte anlegen: ${pages}. Ende der Liste.`, "2026-12-16T09:00:00Z");
  msg("c|2", "Something about another branch", "2026-12-16T10:00:00Z");

  const { ticketChats, ticketBrief, ticketBranches } = await import("@/lib/work/ticket-brief");
  assert.deepEqual(ticketBranches("PROJ-41"), ["feature/PROJ-41-footer"]);
  assert.deepEqual(ticketChats("PROJ-41").map((c) => c.key), ["c|1"], "the branch's chat, not another");
  d.prepare("insert into jira_tickets (key, summary, status, synced_at) values ('PROJ-41', 'Footer', 'In Arbeit', 'x')").run();
  const brief = (await ticketBrief("PROJ-41")) ?? "";
  assert.match(brief, /## Teams lately[\s\S]*Ende der Liste\./, "the whole instruction, not cut after 240 characters");

  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const dbId = j.createJobsDatabase(null, "Chats");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }] });
  const id = j.addJob(dbId, { title: "Footer", instruction: "Baue den Footer." });
  w.setCell(id, "ticketkey", "PROJ-41");
  const { ticketWorkbench } = await import("@/plugins/workspace/ticket-workbench");
  const item = (await ticketWorkbench(id)).timeline.find((x) => x.ref === "teams:c|1");
  assert.ok(item, "in the timeline");
  assert.equal(item.kind, "source");
  assert.equal(item.by, "Ana Weber");
  assert.match(item.body ?? "", /Ende der Liste\./);
});
