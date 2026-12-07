import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * How a new ticket is written (lib/ticket-style.ts): the project its board is assigned to says so — its own way, else a professional user
 * story. Every prompt that drafts a ticket gets it.
 */
setupTempData();

test("a new ticket is written as the project of its board says — its own way, else a user story without who talked to whom", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { getSqlite } = await import("@/db");
  const { saveRepo } = await import("@/lib/repos");
  const s = await import("@/lib/ticket-style");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-repo-"));
  fs.mkdirSync(path.join(dir, ".git"));
  const repo = saveRepo({ name: "proj-web", path: dir, gitlabProject: null, boards: [77], tickets: [], instructions: "", delivery: "mr" });
  const db = getSqlite();
  const cols = (db.prepare("pragma table_info(jira_tickets)").all() as { name: string }[]).map((c) => c.name);
  assert.ok(cols.includes("board_id"), "tickets carry their board");
  db.prepare("insert into jira_tickets (key, summary, board_id, mine) values (?, ?, ?, 1)").run("STY-1", "x", 77);

  // the default: a user story, never who talked to whom
  let block = await s.ticketStyleBlock(["STY"]);
  assert.match(block, /STY \(proj-web\)/, "found through the board the project's tickets are on");
  assert.match(block, /Als <Rolle.*möchte ich <Ziel>, damit <Nutzen>/);
  assert.match(block, /NIE: wer mit wem gesprochen hat/);
  // the project's own way
  s.setTicketStyle(repo.id, "Titel immer mit [WEB] beginnen.");
  block = await s.ticketStyleBlock(["STY-1", "STY"]);
  assert.equal((block.match(/## So schreibst du/g) ?? []).length, 1, "said once for the same project");
  assert.match(block, /\[WEB\]/);
  // back to the default
  assert.equal(s.setTicketStyle(repo.id, "").own, false);
  // an unknown project: the default
  assert.match(await s.ticketStyleBlock(["NOPE"]), /User Story/);
});
