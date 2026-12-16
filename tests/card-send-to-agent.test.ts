import "./css-stub";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

/**
 * A Jira board's card offers "🤖 Send to agent" while its ticket isn't with the agents (the switch on: extras.agentButton) — sent, the
 * card shows its job instead; off, no button. Drawn as the board draws it.
 */
test("a Jira board's card: “🤖 Send to agent” until it is sent, its job after; none when switched off", async () => {
  const { RowCard } = await import("@/plugins/workspace/ui/cards");
  const row = { id: 5, title: "Footer bauen", icon: null, cells: { ticketkey: "PROJ-5" } } as unknown as import("@/plugins/workspace/model").Row;
  const ctx = (extras: Record<string, unknown>) =>
    ({
      data: { id: 1, title: "Sprint", schema: { titleName: "Ticket", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [] }, rows: [row], labels: {}, extras: { keys: { 5: "PROJ-5" }, subtasks: {}, tickets: {}, todosOn: false, briefing: false, knowledge: false, me: { names: [], ids: [] }, source: "jira", jiraMe: [], previews: {}, ...extras } },
      set: () => {},
    }) as unknown as import("@/plugins/workspace/ui/cells").CellCtx;
  const draw = (extras: Record<string, unknown>) => renderToStaticMarkup(createElement(RowCard, { row, visible: [], ctx: ctx(extras), mode: "board" }));

  assert.match(draw({ agentButton: true }), /title="Onto the agents board — its agent starts at once">🤖 Send to agent</, "not sent: the button");
  assert.doesNotMatch(draw({ agentButton: false }), /Send to agent/, "switched off: none");
  const sent = draw({ agentButton: true, agentJobs: { 5: { dbId: 2, rowId: 9, board: "Agents board", state: "In Arbeit" } } });
  assert.doesNotMatch(sent, /Send to agent/, "sent: no button");
  assert.match(sent, /In Arbeit/, "its job instead");
  assert.match(draw({ agentButton: true }), /Assign to me/, "beside “Assign to me”");
});
