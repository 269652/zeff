import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * Feedback on a job's merge request (mr-feedback.ts): the comments colleagues write there are offered on its card — "Implement the
 * feedback" — and that sends the agent back into implementation with exactly those, each once. GitLab itself isn't asked here: its
 * comments are kept as the sync (or the minute's read) keeps them. The worker system is injected: no CLI.
 */
setupTempData();

type Run = { status: string; todoId: number; summary: string | null; error: string | null; result: string | null };
let nextRun = 700;
let nextTodo = 7100;
function fakeDeps() {
  const runs = new Map<number, Run>();
  const calls = { instructions: [] as string[] };
  const deps = {
    addTodo: () => ({ id: nextTodo++ }),
    dispatch: (todoId: number, v: { instruction: string }) => {
      calls.instructions.push(v.instruction);
      const id = nextRun++;
      runs.set(id, { status: "running", todoId, summary: null, error: null, result: null });
      return { id };
    },
    run: (id: number) => runs.get(id),
    closeTodo: () => undefined,
  };
  return { deps, runs, calls };
}

const tick = async (until: () => boolean) => {
  for (let i = 0; i < 300 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("comments on a review's merge request: offered on its card, handed to the agent once — back into implementation with them", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const fb = await import("@/plugins/workspace/mr-feedback");
  const { keepGitlabItems } = await import("@/lib/gitlab/sync");
  const dbId = j.createJobsDatabase(null, "Feedback");
  j.ensureJobStates(dbId, { review: true });
  const { deps, calls } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Review !41", instruction: "x" });
    w.setCell(id, j.JOB.review, JSON.stringify({ host: "gitlab", url: "https://git.example/web/site/-/merge_requests/41", project: "web/site", iid: 41, title: "Search", source: "feature/search" }));
    j.setState(id, "Zur Prüfung");
    const later = new Date(Date.now() + 60_000).toISOString();
    const note = (n: number, v: { thread: string; body: string; state: string | null; by?: string; at?: string }) => ({
      key: `note:${n}`,
      kind: "comment" as const,
      project: "web/site",
      projectUrl: "https://git.example/web/site",
      ref: "!41",
      title: "Search",
      body: v.body,
      author: v.by ?? "Ana Weber",
      state: v.state,
      createdAt: v.at ?? later,
      updatedAt: v.at ?? later,
      url: `https://git.example/web/site/-/merge_requests/41#note_${n}`,
      branch: "feature/search",
      parent: "mr:web/site!41",
      thread: v.thread,
      resolvedAt: null,
    });
    await keepGitlabItems([
      { key: "mr:web/site!41", kind: "mr", project: "web/site", projectUrl: "https://git.example/web/site", ref: "!41", title: "Search", body: "", author: "Ben", state: "merged", createdAt: later, updatedAt: later, url: "https://git.example/web/site/-/merge_requests/41", branch: "feature/search", parent: null, thread: null, resolvedAt: null },
      note(1, { thread: "t1", body: "src/Search.php:12\n\nPlease rename the filter.", state: "unresolved" }),
      note(2, { thread: "t2", body: "The facet list should be sorted.", state: "unresolved" }),
      // (a thread resolved already: nothing to do)
      note(3, { thread: "t3", body: "Typo here.", state: "resolved" }),
    ]);

    // on its card: two comments, and who wrote them
    const panel = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id];
    assert.equal(panel.mrFeedback?.n, 2);
    assert.deepEqual(panel.mrFeedback?.by, ["Ana Weber"]);
    assert.match(panel.mrFeedback?.text ?? "", /rename the filter[\s\S]*sorted/);

    // your click: back into implementation with exactly those — the threads named for Zeff to resolve once its new merge request is there
    const r = await fb.feedbackToWork(id, { read: false });
    assert.equal(r.notes, 2);
    assert.equal(j.stateOf(id), "In Arbeit");
    await tick(() => calls.instructions.length === 1);
    const told = calls.instructions[0];
    assert.match(told, /Rückmeldung im Merge-Request umsetzen[\s\S]*Ana Weber \(!41[\s\S]*src\/Search\.php:12[\s\S]*rename the filter[\s\S]*sorted/);
    assert.doesNotMatch(told, /Typo here/, "a resolved thread isn't handed");
    assert.match(told, /!41 ist schon gemergt/, "merged already: the changes land in a new merge request");

    // handed once: not offered again — a new comment is
    j.setState(id, "Zur Prüfung");
    assert.equal((await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id]?.mrFeedback, undefined);
    await keepGitlabItems([note(4, { thread: "t4", body: "One more: the mobile view.", state: "unresolved" })]);
    assert.equal((await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id]?.mrFeedback?.n, 1);
    // nothing open: said so
    await fb.feedbackToWork(id, { read: false });
    j.setState(id, "Zur Prüfung");
    await assert.rejects(() => fb.feedbackToWork(id, { read: false }), /No open feedback/);
  } finally {
    j.useJobDeps(undefined);
  }
});
