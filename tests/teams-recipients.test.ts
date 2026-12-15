import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Where a suggested Teams message can go: the named group chats Zeff has read (not a channel, not a meeting's chat, not an unnamed one)
 * and the people who wrote you — picked in the draft; a project's chat for its merge requests (Code settings) preselected.
 */
let n = 0;
async function msg(conv: string, kind: "pm" | "chat" | "mention", senderName: string, place: string | null, hoursAgo: number) {
  const { getDb, schema } = await import("@/db");
  const at = new Date(Date.now() - hoursAgo * 3600e3).toISOString();
  getDb()
    .insert(schema.teamsMessages)
    .values({ key: `${conv}|${++n}`, kind, conversationId: conv, messageId: String(n), senderId: `8:${senderName}`, senderName, place, sentAt: at, html: "Hallo", text: "Hallo", link: `https://teams/${n}`, syncedAt: at, resolvedAt: null })
    .run();
}

test("the group chats to pick: named ones only, the latest first — no channel, no meeting, no 1:1; the people who wrote you", async () => {
  await msg("19:devs@thread.v2", "chat", "Ben Muster", "Team Devs", 5);
  await msg("19:devs@thread.v2", "chat", "Ana Muster", "Team Devs", 1);
  await msg("19:design@thread.v2", "mention", "Ana Muster", "Design", 3);
  await msg("19:meeting_abc@thread.v2", "chat", "Ben Muster", "Meeting chat", 2);
  await msg("19:unnamed@thread.v2", "chat", "Ben Muster", "Group chat", 2);
  await msg("19:general@thread.tacv2", "mention", "Ben Muster", "Team › General", 2);
  await msg("19:ben_me@unq.gbl.spaces", "pm", "Ben Muster", "Chat with Ben Muster", 4);
  const { teamsGroupChats, teamsPeople } = await import("@/lib/teams/store");
  assert.deepEqual(
    teamsGroupChats().map((c) => [c.id, c.name]),
    [
      ["19:devs@thread.v2", "Team Devs"],
      ["19:design@thread.v2", "Design"],
    ],
  );
  assert.deepEqual(
    teamsPeople().map((p) => p.name),
    ["Ben Muster", "Ana Muster"],
    "who wrote you or named you (Ben in a channel, 2 h ago), the latest first — not everyone in a group chat",
  );
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  setInstalled("teams", true);
  const { actionRecipientsAction } = await import("@/plugins/workspace/actions/rows");
  const r = await actionRecipientsAction("teams-message");
  assert.ok(r.ok);
  assert.deepEqual(
    r.recipients.map((x) => [x.group, x.label, x.set]),
    [
      ["Group chats", "Team Devs", { to: "Team Devs", chat: "19:devs@thread.v2" }],
      ["Group chats", "Design", { to: "Design", chat: "19:design@thread.v2" }],
      ["People", "Ben Muster", { to: "Ben Muster", chat: null }],
      ["People", "Ana Muster", { to: "Ana Muster", chat: null }],
    ],
  );
  const none = await actionRecipientsAction("jira-comment");
  assert.ok(none.ok);
  assert.deepEqual(none.recipients, [], "a type without a list keeps its recipient");
  setInstalled("teams", false);
  const off = await actionRecipientsAction("teams-message");
  assert.ok(off.ok);
  assert.deepEqual(off.recipients, [], "Teams off: no list");
  setInstalled("teams", true);
});

test("a Teams message keeps a group chat's id only — anything else is dropped, and it goes 1:1", async () => {
  const { actionOf } = await import("@/plugins/actions/catalog");
  const clean = actionOf("teams-message").clean;
  assert.deepEqual(clean({ to: "Team Devs", body: "Hi", chat: "19:devs@thread.v2" }, {} as never), { type: "teams-message", to: "Team Devs", body: "Hi", chat: "19:devs@thread.v2" });
  assert.deepEqual(clean({ to: "Ben", body: "Hi", chat: "https://evil.example/x" }, {} as never), { type: "teams-message", to: "Ben", body: "Hi" });
  assert.deepEqual(clean({ to: "Ben", body: "Hi", chat: "19:general@thread.tacv2" }, {} as never), { type: "teams-message", to: "Ben", body: "Hi" }, "a channel isn't a chat Zeff writes to");
});

test("the draft's recipient list: its own recipient picked — first when the list lacks it; a person picked takes the chat off", async () => {
  const { choicesFor, sendTo } = await import("@/plugins/workspace/ui/suggested");
  const list = [
    { label: "Team Devs", group: "Group chats", set: { to: "Team Devs", chat: "19:devs@thread.v2" } },
    { label: "Ana Muster", group: "People", set: { to: "Ana Muster", chat: null } },
  ];
  const toAssignee = { type: "teams-message", to: "Jana Beispiel", body: "Hi Jana" };
  const own = choicesFor(toAssignee, list);
  assert.deepEqual(own[0], { label: "Jana Beispiel", group: "", set: { to: "Jana Beispiel", chat: null } }, "the assignee (not among the people yet) is there and first");
  assert.equal(own.length, 3);
  assert.equal(choicesFor({ type: "teams-message", to: "Team Devs", chat: "19:devs@thread.v2", body: "Hi" }, list), list, "a chat in the list: the list as it is");
  assert.deepEqual(choicesFor(toAssignee, []), [], "no list: nothing to pick");
  assert.deepEqual(sendTo(toAssignee, list[0].set), { type: "teams-message", to: "Team Devs", chat: "19:devs@thread.v2", body: "Hi Jana" });
  assert.deepEqual(sendTo({ ...toAssignee, to: "Team Devs", chat: "19:devs@thread.v2" }, list[1].set), { type: "teams-message", to: "Ana Muster", body: "Hi Jana" });
});

test("a project with a Teams chat for merge requests: an assigned merge request's draft goes into that chat, still greeting the assignee", async () => {
  const w = await import("@/plugins/workspace/store");
  const dbId = w.createPage({
    kind: "database",
    title: "Jobs",
    schema: { titleName: "Name", properties: [], views: [{ id: "table", name: "Table", type: "table", filter: { op: "and", rules: [] }, sorts: [], hidden: [] }] },
  });
  const rowId = w.addRow(dbId, { title: "SHOP-601" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-mr-chat-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const { saveRepo } = await import("@/lib/repos");
  const repo = saveRepo({ name: "Shop", path: dir, gitlabProject: "grp/shop", boards: [], tickets: [], instructions: "", delivery: "mr" });
  const { repoMrChat, setRepoMrChat } = await import("@/plugins/teams/mr-chat");
  await assert.rejects(setRepoMrChat(repo.id, "19:unknown@thread.v2"), /doesn't know that Teams chat/, "only a chat Zeff has read");
  assert.deepEqual(await setRepoMrChat(repo.id, "19:devs@thread.v2"), { chat: "19:devs@thread.v2", name: "Team Devs" });
  assert.deepEqual(repoMrChat(repo.id), { chat: "19:devs@thread.v2", name: "Team Devs" });

  const { noteMrAssigned } = await import("@/plugins/workspace/mr-assigned");
  await noteMrAssigned(rowId, "grp/shop", 7, { name: "Jana Beispiel" }, "https://git.example/grp/shop/-/merge_requests/7");
  type Kept = { ops: { type: string; to: string; chat?: string; body: string }[]; titles: string[] };
  const kept = JSON.parse(String(w.getPage(rowId)?.props.rowactions)) as Kept;
  assert.equal(kept.ops.length, 1);
  assert.equal(kept.ops[0].to, "Team Devs");
  assert.equal(kept.ops[0].chat, "19:devs@thread.v2");
  assert.match(kept.ops[0].body, /^Hi Jana, .*!7/, "it still greets the assignee");
  assert.equal(kept.titles[0], "Teams message to Team Devs");

  // Another project's merge request — or none set any more: to the assignee.
  await noteMrAssigned(rowId, "grp/other", 8, { name: "Jana Beispiel" }, "https://git.example/grp/other/-/merge_requests/8");
  await setRepoMrChat(repo.id, "");
  assert.equal(repoMrChat(repo.id), null);
  await noteMrAssigned(rowId, "grp/shop", 9, { name: "Jana Beispiel" }, "https://git.example/grp/shop/-/merge_requests/9");
  const after = JSON.parse(String(w.getPage(rowId)?.props.rowactions)) as Kept;
  assert.deepEqual(
    after.ops.map((o) => [o.to, o.chat ?? null]),
    [
      ["Team Devs", "19:devs@thread.v2"],
      ["Jana Beispiel", null],
      ["Jana Beispiel", null],
    ],
  );
});
