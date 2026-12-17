import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A todo on a ticket that offers its merge (a colleague said it can be merged): the ticket's next step shows it — merged on your click,
 * then the job goes on into the column after the one it is in (QA after Code Review). A merge that fails moves nothing. GitLab and the
 * worker system are fakes.
 */
setupTempData();

test("a todo's merge in the ticket's next step: merged on your click, then on to the next column", async () => {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "gitlab", "work"]) setInstalled(id, true);
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { ticketWorkbench, mergeFromNextStep } = await import("@/plugins/workspace/ticket-workbench");
  const store = await import("@/lib/todos/store");
  const { RUNNERS } = await import("@/plugins/actions/run");

  const dbId = j.createJobsDatabase(null, "Merge");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, properties: [...d0.schema.properties, { id: "ticketkey", name: "Key", type: "text" }], agents: { parallel: 1, perDay: 20, team: j.DEFAULT_TEAM } });
  j.ensureJobStates(dbId);
  const runs = new Map<number, { status: string; todoId: number; summary: null; error: null; result: null }>();
  let next = 600;
  j.useJobDeps({ addTodo: () => ({ id: 1 }), dispatch: () => (runs.set(++next, { status: "running", todoId: 1, summary: null, error: null, result: null }), { id: next }), run: (id: number) => runs.get(id), closeTodo: () => {} } as unknown as import("@/plugins/workspace/jobs").JobDeps);
  const merged: number[] = [];
  const was = RUNNERS["gitlab-merge"];
  try {
    const id = j.addJob(dbId, { title: "Footer", instruction: "Baue den Footer." });
    w.setCell(id, "ticketkey", "PROJ-41");
    j.setState(id, "Code Review");
    const todo = store.addFollowUp({ ticket: "PROJ-41", text: "Merge request !167 mergen — freigegeben", kind: "merge", owner: "me", ops: [{ type: "gitlab-merge", project: "acme/web", iid: 167, source: "feature/footer" }], parentId: null, workRunId: null, source: "test" } as never);
    const other = store.addFollowUp({ ticket: "PROJ-99", text: "!170 mergen", kind: "merge", owner: "me", ops: [{ type: "gitlab-merge", project: "acme/web", iid: 170, source: "feature/x" }], parentId: null, workRunId: null, source: "test" } as never);

    const wb = await ticketWorkbench(id);
    assert.deepEqual(wb.merge && [wb.merge.todo, wb.merge.index, wb.merge.ref, wb.merge.then], [todo.id, 0, "!167", "QA"], "offered, and where the job goes then");

    assert.equal((await mergeFromNextStep(id, other.id, 0)).ok, false, "another ticket's todo: not from here");

    // GitLab refuses: nothing moves
    RUNNERS["gitlab-merge"] = (async () => {
      throw new Error("Merge blocked: the pipeline failed");
    }) as never;
    const refused = await mergeFromNextStep(id, todo.id, 0);
    assert.deepEqual([refused.ok, !refused.ok && refused.error], [false, "Merge blocked: the pipeline failed"]);
    assert.equal(j.stateOf(id), "Code Review", "not moved");

    RUNNERS["gitlab-merge"] = (async (op: { iid: number }) => {
      merged.push(op.iid);
      return { what: `!${op.iid} merged` };
    }) as never;
    const r = await mergeFromNextStep(id, todo.id, 0);
    assert.equal(r.ok, true, !r.ok ? r.error : "");
    assert.deepEqual(merged, [167]);
    assert.equal(r.ok && r.moved, "QA");
    assert.equal(j.stateOf(id), "QA", "on to QA — its checker takes it");
    assert.equal((await ticketWorkbench(id)).merge, null, "merged: no more offer");

    // no todo offers it: the job's own merge request, once its checks are through ("Zur Prüfung") — not before, not merged, not a review
    const { ownMergeable } = await import("@/plugins/workspace/ticket-workbench");
    const panel = { mrPipeline: { host: "gitlab" as const, project: "acme/web", iid: 171, merged: false }, links: { branch: null, mr: { label: "!171", url: "https://x/171", state: "opened" } } };
    assert.deepEqual(ownMergeable("Zur Prüfung", panel), { project: "acme/web", iid: 171 });
    assert.equal(ownMergeable("QA", panel), null, "QA still checks");
    assert.equal(ownMergeable("Zur Prüfung", { ...panel, mrPipeline: { ...panel.mrPipeline, merged: true } }), null);
    assert.equal(ownMergeable("Zur Prüfung", { ...panel, links: { branch: null, mr: { ...panel.links.mr, state: "closed" } } }), null);
    assert.equal(ownMergeable("Zur Prüfung", { ...panel, review: {} as never }), null, "a review's merge request: the one it reviews (reviewMergeable)");
    // a merge request's review (no ticket): the merge request it checked — on GitLab, while not merged or closed
    const { reviewMergeable } = await import("@/plugins/workspace/ticket-workbench");
    const rv = { host: "gitlab" as const, project: "acme/web", iid: 180 };
    assert.deepEqual(reviewMergeable(rv, "opened"), { project: "acme/web", iid: 180 });
    assert.deepEqual(reviewMergeable(rv, null), { project: "acme/web", iid: 180 }, "not synced: GitLab says on the click");
    assert.equal(reviewMergeable(rv, "merged"), null);
    assert.equal(reviewMergeable({ ...rv, host: "github" }, "opened"), null);
    j.ensureJobStates(dbId, { review: true });
    const rid = j.addJob(dbId, { title: "Review !180", instruction: "Code Review und QA für den Merge Request !180" });
    w.setCell(rid, j.JOB.review, JSON.stringify({ host: "gitlab", url: "https://git.example/acme/web/-/merge_requests/180", project: "acme/web", iid: 180, title: "Footer" }));
    j.setState(rid, "Zur Prüfung");
    const rwb = await ticketWorkbench(rid);
    assert.deepEqual(rwb.merge && [rwb.merge.todo, rwb.merge.ref], [0, "!180"], "a review without a ticket: its merge request offered");
    const rm = await mergeFromNextStep(rid, 0, 0);
    assert.equal(rm.ok, true, !rm.ok ? rm.error : "");
    assert.deepEqual(merged, [167, 180]);

    // its Jira ticket: none named — chosen by you on its card; a wrong key refused; empty: back to the one it names (none)
    const jr = await import("@/plugins/workspace/job-review");
    assert.equal(rwb.key, null);
    assert.deepEqual(await jr.setReviewTicket(rid, "proj-77"), { ok: true, key: "PROJ-77" });
    assert.equal((await ticketWorkbench(rid)).key, "PROJ-77", "the ticket's area knows it");
    assert.equal(jr.reviewTicket(j.reviewOf(w.getPage(rid)!.props)!), "PROJ-77", "the checkers check its criteria");
    assert.equal((await jr.setReviewTicket(rid, "no key")).ok, false);
    assert.deepEqual(await jr.setReviewTicket(rid, ""), { ok: true, key: "" });
    assert.equal((await ticketWorkbench(rid)).key, null);
    // one whose title names it, sent before its key was kept on it: taken when its ticket's area is read
    const old = j.addJob(dbId, { title: "Review !181", instruction: "Code Review und QA für den Merge Request !181" });
    w.setCell(old, j.JOB.review, JSON.stringify({ host: "gitlab", url: "https://git.example/acme/web/-/merge_requests/181", project: "acme/web", iid: 181, title: "fix: PROJ-88 - footer links" }));
    assert.equal((await ticketWorkbench(old)).key, "PROJ-88");
    assert.equal(String(w.getPage(old)!.props.ticketkey), "PROJ-88", "kept on the row");
    // QA at work, its check approved by you: its worker stopped, its verdict "pass", the job into "Zur Prüfung" (where the merge is offered)
    const cancelled: number[] = [];
    j.useJobDeps({ addTodo: () => ({ id: 1 }), dispatch: () => (runs.set(++next, { status: "running", todoId: 1, summary: null, error: null, result: null }), { id: next }), run: (rid: number) => runs.get(rid), closeTodo: () => {}, cancel: (rid: number) => void cancelled.push(rid) } as unknown as import("@/plugins/workspace/jobs").JobDeps);
    runs.set(700, { status: "running", todoId: 1, summary: null, error: null, result: null });
    w.setCell(id, j.JOB.run, "W-700");
    const wbQa = await ticketWorkbench(id);
    assert.deepEqual([wbQa.job?.state, wbQa.job?.gates], ["QA", ["Code Review", "QA"]], "the workbench knows the checkers' columns");
    const ok = await j.approveCheck(id);
    assert.deepEqual(ok, { moved: "Zur Prüfung", checker: "QA" });
    assert.deepEqual(cancelled, [700], "QA's worker stopped");
    assert.equal(JSON.parse(String(w.getPage(id)!.props[j.JOB.verdicts]))[j.DEFAULT_TEAM.at(-1)!.id], "pass");
    assert.equal(j.stateOf(id), "Zur Prüfung");
    await assert.rejects(() => j.approveCheck(id), /No checker has it now/);
    const none = await mergeFromNextStep(id, 0, 0);
    assert.equal(none.ok, false, "no merge request of the job: nothing merged");
    assert.deepEqual(merged, [167, 180]);
    assert.equal(j.stateOf(id), "Zur Prüfung");
  } finally {
    RUNNERS["gitlab-merge"] = was;
    j.useJobDeps(undefined);
  }
});
