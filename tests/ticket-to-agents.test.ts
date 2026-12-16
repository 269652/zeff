import assert from "node:assert/strict";
import test, { before } from "node:test";
import { setupTempData } from "./helpers";

/**
 * A ticket an action made goes into its todo's context, and a ticket's card offers it to the agents board: the key an action's
 * line names, where a ticket is in the Workspace (its row on a Jira board, its job), workspace.send-ticket sending that row once,
 * the card opening the Workspace instead of Jira and offering the button until it is sent. "🤖 Send to agent" (a switch, on by default):
 * one click sends it and its agent starts — on the card of a Jira board and on a ticket's card. The worker system is a fake: no CLI.
 */
setupTempData();
before(async () => void (await import("@/plugins/contributions")));
delete process.env.JIRA_URL;

test("the key a create's line names: its project's first, not a ticket it links to", async () => {
  const { createdKeyOf, createdTickets } = await import("@/plugins/jira/run");
  assert.equal(createdKeyOf("Ticket PROJ-12 created: https://jira.example/browse/PROJ-12", "PROJ"), "PROJ-12");
  assert.equal(createdKeyOf("Ticket ABC-7 created (linked to PROJ-3)", "ABC"), "ABC-7");
  assert.equal(createdKeyOf("Ticket ABC-7 angelegt", "PROJ-3"), "ABC-7", "another project's: the first named");
  assert.equal(createdKeyOf("Ticket created", "PROJ"), null);
  const run = [
    { type: "jira-comment", ticket: "PROJ-1" },
    { type: "jira-create", ticket: "PROJ" },
    { type: "jira-create", ticket: "PROJ" },
  ];
  assert.deepEqual(createdTickets(run, ["Comment posted", "Ticket PROJ-20 created"]), ["PROJ-20"], "only creates that were done");
  assert.deepEqual(createdTickets(run, ["Comment posted", "Ticket PROJ-20 created", "Ticket PROJ-20 created"]), ["PROJ-20"], "once");
});

test("a jira: ref is a source of its todo: the ticket as the sync kept it", async () => {
  const { upsertTickets } = await import("@/lib/jira/store");
  upsertTickets([{ key: "PROJ-7", summary: "Migration absichern", status: "Offen", statusCategory: "todo", url: "https://jira.example/browse/PROJ-7" }]);
  const { todoSources } = await import("@/lib/todos/sources");
  const { sourceKey } = await import("@/lib/todos/shared");
  const got = todoSources([{ refs: ["jira:PROJ-7", "jira:PROJ-404"] } as unknown as import("@/lib/todos/shared").TodoView], []);
  const s = got["jira:PROJ-7"];
  assert.equal(s?.source, "jira");
  assert.equal(s?.source === "jira" && s.ticket.summary, "Migration absichern");
  assert.equal(sourceKey(s!), "jira:PROJ-7", "dismissed by the ref it came from");
  assert.equal(got["jira:PROJ-404"], undefined, "a ticket Zeff doesn't know is no source");
});

test("a ticket on a Jira board goes to the agents board once; its card opens the Workspace and offers it until then", async () => {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "jira", "jira-lage"]) setInstalled(id, true);
  const w = await import("@/plugins/workspace/store");
  const m = await import("@/plugins/workspace/model");
  w.tree();
  const { upsertTickets } = await import("@/lib/jira/store");
  upsertTickets([{ key: "PROJ-8", summary: "Zielseiten-IDs prüfen", status: "Offen", statusCategory: "todo", url: "https://jira.example/browse/PROJ-8" }]);
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  const send = flowAction("workspace.send-ticket")!;
  assert.equal(send.view, "click", "a click may do it — never a view by itself");
  const ctx = { flow: "test", runId: null, dryRun: false, perms: {}, web: () => undefined, canWrite: () => undefined, may: () => undefined, log: () => undefined } as unknown as Parameters<typeof send.run>[1];
  const out = (i: Record<string, unknown>) => send.run(i, ctx) as Promise<{ ok: boolean; existing?: boolean; row?: number; href?: string; board?: string; error?: string }>;

  assert.match((await out({ ticket: "not a key" })).error ?? "", /no Jira ticket key/);
  assert.match((await out({ ticket: "PROJ-8" })).error ?? "", /no agents board/, "nowhere to send it");

  const board = w.createPage({ kind: "database", title: "Support", schema: { titleName: "Ticket", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [m.newView("Table")] } });
  const { setDatabaseSource } = await import("@/plugins/workspace/collections");
  setDatabaseSource(board, "jira");
  const other = w.createPage({ kind: "database", title: "Notizen", schema: { titleName: "Name", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [m.newView("Table")] } });
  w.addRow(other, { title: "not a Jira board", cells: { ticketkey: "PROJ-8" } });
  const row = w.addRow(board, { title: "Zielseiten-IDs prüfen", cells: { ticketkey: "PROJ-8" } });
  const agents = (await import("@/plugins/workspace/agents-board")).ensureAgentsBoard();
  const { pageHref } = await import("@/plugins/workspace/slugs");

  const { ticketPlaces } = await import("@/plugins/workspace/ticket-places");
  let p = await ticketPlaces("proj-8");
  assert.deepEqual([p.row?.id, p.row?.board, p.job, p.agents?.id], [row, "Support", null, agents.id], "its row on the Jira board, not the one elsewhere");

  const { refCards } = await import("@/lib/refs/point");
  let card = (await refCards([{ kind: "ticket", id: "PROJ-8" }]))["ticket:PROJ-8"];
  assert.equal(card.href, pageHref(row), "the key opens its row in the Workspace");
  assert.deepEqual(card.links?.map((l) => l.href), [pageHref(row), "https://jira.example/browse/PROJ-8"], "Jira stays a link");
  assert.deepEqual(card.actions?.map((a) => [a.do, a.with]), [["workspace.send-ticket", { ticket: "PROJ-8", start: true }]], "“🤖 Send to agent” (on by default): sent and started");

  const first = await out({ ticket: "PROJ-8" });
  assert.equal(first.ok, true);
  assert.equal(first.existing, false);
  assert.equal(w.getPage(first.row!)?.dbId, agents.id, "a job on the agents board");
  assert.equal(first.href, pageHref(first.row!));
  const { linkOf } = await import("@/plugins/workspace/links");
  assert.equal(linkOf(first.row!)?.source, row, "linked to its row");

  p = await ticketPlaces("PROJ-8");
  assert.equal(p.job?.id, first.row, "its job now");
  const again = await out({ ticket: "PROJ-8" });
  assert.deepEqual([again.ok, again.existing, again.row], [true, true, first.row], "sent once: the job it has");

  card = (await refCards([{ kind: "ticket", id: "PROJ-8" }]))["ticket:PROJ-8"];
  assert.equal(card.href, pageHref(first.row!), "the key opens its job");
  assert.equal(card.actions, undefined, "nothing to send any more");
  assert.ok(card.facts?.some((f) => f.value === p.job!.state), "the job's state");
});

test("a ticket on no Workspace board (a sprint board's backlog: a collective ticket just made) becomes a job of its own, once", async () => {
  const w = await import("@/plugins/workspace/store");
  const { upsertTickets } = await import("@/lib/jira/store");
  upsertTickets([{ key: "PROJ-40", summary: "Migration: four pages in one pass", description: "Sub-tasks: PROJ-41 … PROJ-44.", status: "Offen", statusCategory: "todo", url: "https://jira.example/browse/PROJ-40" }]);
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  const send = flowAction("workspace.send-ticket")!;
  const ctx = { flow: "test", runId: null, dryRun: false, perms: {}, web: () => undefined, canWrite: () => undefined, may: () => undefined, log: () => undefined } as unknown as Parameters<typeof send.run>[1];
  const out = (i: Record<string, unknown>) => send.run(i, ctx) as Promise<{ ok: boolean; existing?: boolean; row?: number; error?: string; what?: string }>;
  const { ticketPlaces } = await import("@/plugins/workspace/ticket-places");
  const before = await ticketPlaces("PROJ-40");
  assert.deepEqual([before.row, before.job], [null, null], "on no board");

  const first = await out({ ticket: "PROJ-40" });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.existing, false);
  const job = w.getPage(first.row!)!;
  const agents = (await import("@/plugins/workspace/agents-board")).agentsBoard()!;
  assert.equal(job.dbId, agents.id, "a job on the agents board");
  assert.deepEqual([job.title, job.props.ticketkey], ["Migration: four pages in one pass", "PROJ-40"], "its title, and its key for the agents");
  assert.match(JSON.stringify(job.content), /PROJ-41/, "its description as its text");
  const { stateOf } = await import("@/plugins/workspace/jobs");
  assert.ok(stateOf(job.id), "waiting in the board's first column");

  const p = await ticketPlaces("PROJ-40");
  assert.equal(p.job?.id, first.row, "its card finds the job — no second send offered");
  const again = await out({ ticket: "PROJ-40" });
  assert.deepEqual([again.ok, again.existing, again.row], [true, true, first.row], "sent once");
});

test("🤖 Send to agent: one click sends the ticket and its agent starts — once; the switch, on by default, on the Jira boards' and the agents board's bar", async () => {
  const w = await import("@/plugins/workspace/store");
  const m = await import("@/plugins/workspace/model");
  const j = await import("@/plugins/workspace/jobs");
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "jira", "jira-lage", "work"]) setInstalled(id, true);
  const { upsertTickets } = await import("@/lib/jira/store");
  upsertTickets(["PROJ-9", "PROJ-10"].map((key) => ({ key, summary: `Ticket ${key}`, status: "Offen", statusCategory: "todo", url: `https://jira.example/browse/${key}` })));
  const board = w.createPage({ kind: "database", title: "Sprint", schema: { titleName: "Ticket", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [m.newView("Board")] } });
  (await import("@/plugins/workspace/collections")).setDatabaseSource(board, "jira");
  const row = w.addRow(board, { title: "Ticket PROJ-9", cells: { ticketkey: "PROJ-9" } });
  w.addRow(board, { title: "Ticket PROJ-10", cells: { ticketkey: "PROJ-10" } });
  const notes = w.createPage({ kind: "database", title: "Notes", schema: { titleName: "Name", properties: [], views: [m.newView("Table")] } });
  const agents = (await import("@/plugins/workspace/agents-board")).ensureAgentsBoard();

  // The switch: one for every ticket, on by default — on a Jira board's bar and the agents board's, not elsewhere.
  const { setToggle, togglesFor } = await import("@/plugins/workspace/db-toggles");
  const sw = (db: number) => togglesFor(db).find((x) => x.id === "workspace:send-to-agent");
  assert.equal(sw(board)?.on, true, "on by default, on the Jira board");
  assert.equal(sw(agents.id)?.on, true, "and on the agents board");
  assert.equal(sw(notes), undefined, "not on a database of other things");

  const { refCards } = await import("@/lib/refs/point");
  const action = async (key: string) => (await refCards([{ kind: "ticket", id: key }]))[`ticket:${key}`].actions?.[0];
  assert.deepEqual(await action("PROJ-9").then((a) => [a?.label, a?.with]), ["🤖 Send to agent", { ticket: "PROJ-9", start: true }]);

  const sent: { instruction: string }[] = [];
  let nextRun = 701;
  const runs = new Map<number, { status: string; todoId: number; summary: null; error: null; result: null }>();
  j.useJobDeps({
    addTodo: () => ({ id: 801 + sent.length }),
    dispatch: (todoId: number, v: { instruction: string }) => {
      sent.push(v);
      const id = nextRun++;
      runs.set(id, { status: "running", todoId, summary: null, error: null, result: null });
      return { id };
    },
    run: (id: number) => runs.get(id),
    closeTodo: () => {},
  } as unknown as import("@/plugins/workspace/jobs").JobDeps);
  try {
    const { flowAction } = await import("@/plugins/workspace/flows/actions");
    const send = flowAction("workspace.send-ticket")!;
    const ctx = { flow: "test", runId: null, dryRun: false, perms: {}, web: () => undefined, canWrite: () => undefined, may: () => undefined, log: () => undefined } as unknown as Parameters<typeof send.run>[1];
    const out = (i: Record<string, unknown>) => send.run(i, ctx) as Promise<{ ok: boolean; existing?: boolean; row?: number; started?: string; what?: string; error?: string }>;

    const first = await out({ ticket: "PROJ-9", start: true });
    assert.equal(first.ok, true, first.error);
    assert.equal(first.existing, false);
    assert.equal(w.getPage(first.row!)?.dbId, agents.id, "a job on the agents board");
    assert.equal((await import("@/plugins/workspace/links")).linkOf(first.row!)?.source, row, "linked to its row on the Jira board");
    assert.equal(sent.length, 1, "its agent started");
    assert.equal(first.started, "W-701");
    assert.match(first.what ?? "", /its agent is at it \(W-701\)/);
    assert.equal(j.stateOf(first.row!), "In Arbeit", "at work, not waiting in Eingang");
    assert.equal((await j.agentJobsOf([row]))[row]?.state, "In Arbeit", "the Jira board's card shows its job (and no button any more)");

    const again = await out({ ticket: "PROJ-9", start: "true" });
    assert.deepEqual([again.ok, again.existing, again.row, again.started], [true, true, first.row, undefined], "sent once, started once");
    assert.equal(sent.length, 1, "no second worker");
    assert.match(again.what ?? "", /already \(In Arbeit\)/);

    // Switched off: the cards offer what they did before — onto the board, to hand it to the agents there.
    await setToggle("workspace:send-to-agent", board, false);
    assert.equal(sw(agents.id)?.on, false, "one switch for both bars");
    assert.deepEqual(await action("PROJ-10").then((a) => [a?.label, a?.with]), ["🤖 Send to the agents board", { ticket: "PROJ-10" }]);
    await setToggle("workspace:send-to-agent", board, true);

    // Without Code no worker takes it: said, nothing sent.
    setInstalled("work", false);
    const none = await out({ ticket: "PROJ-10", start: true });
    assert.equal(none.ok, false);
    assert.match(none.error ?? "", /Code is not installed/);
    assert.equal((await (await import("@/plugins/workspace/ticket-places")).ticketPlaces("PROJ-10")).job, null, "not sent");
  } finally {
    j.useJobDeps(undefined);
    setInstalled("work", true);
  }
});
