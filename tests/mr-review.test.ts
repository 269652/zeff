import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { vnodeToString, type VNode } from "../src/plugins/workspace/card-template";
import { renderView } from "../src/plugins/workspace/view-template";
import { GITLAB_VIEW } from "../src/plugins/gitlab/view-template.meta";
import type { Property, Row } from "../src/plugins/workspace/model";
import type { T } from "../src/lib/i18n/shared";

/**
 * A merge request of the team reviewed on the agents board (job-review.ts): no implementer — the job starts in Code Review (or, "QA only",
 * in QA), its checkers look at the merge request's newest commit in a worktree of their own, a checker's "changes needed" is for the
 * author (the next checker goes on, nothing is sent back), and once all are through the comment for the merge request is drafted on the
 * card — with QA's screenshots — and posted only on a click. The worker system is injected: no CLI, no GitLab.
 */
setupTempData();

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A repo whose origin has a merge request's head (refs/merge-requests/<iid>/head), as GitLab keeps it. */
function repoWithMr(iid: number): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-mr-"));
  const origin = path.join(root, "origin.git");
  const work = path.join(root, "app");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(root, "clone", "--quiet", origin, work);
  git(work, "config", "user.email", "test@example.com");
  git(work, "config", "user.name", "Test");
  fs.writeFileSync(path.join(work, "README.md"), "app\n");
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", "start");
  git(work, "push", "--quiet", "origin", "HEAD:main");
  git(work, "checkout", "--quiet", "-b", "feature/ABC-12-tabs");
  fs.writeFileSync(path.join(work, "tabs.ts"), "export const tabs = 1;\n");
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", "ABC-12 tabs");
  git(work, "push", "--quiet", "origin", `HEAD:refs/merge-requests/${iid}/head`);
  git(work, "checkout", "--quiet", "main");
  return work;
}

type Run = { status: string; todoId: number; summary: string | null; error: string | null; result: string | null };
let nextRun = 501;
async function fakeDeps() {
  const { addManualTodo } = await import("@/lib/todos/store");
  const runs = new Map<number, Run>();
  const calls = { instructions: [] as string[], folders: [] as (string | undefined)[], cancelled: [] as number[] };
  const deps = {
    // (a real todo: the review's comment is a step on it)
    addTodo: (v: { ticket: string; text: string }) => ({ id: addManualTodo(v).id }),
    dispatch: (todoId: number, v: { instruction: string; folder?: string }) => {
      calls.instructions.push(v.instruction);
      calls.folders.push(v.folder);
      const id = nextRun++;
      runs.set(id, { status: "running", todoId, summary: null, error: null, result: null });
      return { id };
    },
    run: (id: number) => runs.get(id),
    closeTodo: () => {},
    cancel: (id: number) => {
      calls.cancelled.push(id);
      runs.get(id)!.status = "cancelled";
    },
  };
  return { deps, runs, calls };
}
const tick = async (until: () => boolean) => {
  for (let i = 0; i < 300 && !until(); i++) await new Promise((r) => setTimeout(r, 20));
};

test("pure parts: a merge request's link, pictures put where the comment names them, a remote's project, the ticket a branch names", async () => {
  const { gitlabMrOfUrl, withUploads } = await import("@/lib/gitlab/shared");
  assert.deepEqual(gitlabMrOfUrl("https://git.example.com/group/sub/app/-/merge_requests/167/diffs"), { project: "group/sub/app", iid: 167, origin: "https://git.example.com" });
  assert.deepEqual(gitlabMrOfUrl("https://git.example.com/group/app/-/merge_requests/7"), { project: "group/app", iid: 7, origin: "https://git.example.com" });
  assert.equal(gitlabMrOfUrl("https://git.example.com/group/app/-/tree/main"), null);
  assert.equal(gitlabMrOfUrl("not a link"), null);
  assert.equal(withUploads("Tabs:\n![01-tabs.png](01-tabs.png)", [{ name: "01-tabs.png", url: "/uploads/abc/01-tabs.png" }, { name: "02-mobile.png", url: "/uploads/def/02-mobile.png" }]), "Tabs:\n![01-tabs.png](/uploads/abc/01-tabs.png)\n\n![02-mobile.png](/uploads/def/02-mobile.png)");
  const jr = await import("@/plugins/workspace/job-review");
  assert.equal(jr.originPath("git@git.example.com:Group/Sub/App.git"), "group/sub/app");
  assert.equal(jr.originPath("https://github.com/owner/repo.git"), "owner/repo");
  assert.equal(jr.originPath("ssh://git@host:2222/g/p.git"), "g/p");
  assert.equal(jr.reviewTicket({ source: "feature/abc-12-tabs", title: "Tabs" }), "ABC-12");
  assert.equal(jr.reviewTicket({ source: "main", title: "Fix the footer" }), "");
  assert.equal(jr.cleanReview({ host: "gitlab", url: "javascript:x", project: "a/b", iid: 1 }), null, "only a web link");
  assert.equal(jr.cleanReview({ host: "bitbucket", url: "https://x/y", project: "a/b", iid: 1 }), null, "a host Zeff knows");
  assert.deepEqual(jr.cleanReview({ host: "github", url: "https://github.com/o/r/pull/3", project: "o/r", iid: "3", approvedBy: "A, B", post: { flow: "github.pr-comment", input: { repo: "o/r", number: 3 } } })?.post, { flow: "github.pr-comment", input: { repo: "o/r", number: 3 } });
});

test("the view language: contains() says whether a text holds a part (any case) or a list a value", async () => {
  const { FILTERS } = await import("@/plugins/workspace/card-template");
  const c = FILTERS.contains;
  assert.equal(c("draft · opened · approved (A)", ["opened"], {} as never), true);
  assert.equal(c("merged", ["opened"], {} as never), false);
  assert.equal(c("Opened", ["opened"], {} as never), true);
  assert.equal(c(["a", "b"], ["b"], {} as never), true);
  assert.equal(c("x", [""], {} as never), false);
});

test("a merge request reviewed: Code Review at its newest commit → its 'changes needed' goes on to QA → to you with the comment drafted (screenshots in it)", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const jr = await import("@/plugins/workspace/job-review");
  const { JOB, reportProp } = j;
  const repo = repoWithMr(7);
  // (the ticket its branch names is a row of a board of the Workspace)
  const board = w.createPage({ kind: "database", title: "Tickets", schema: { titleName: "Summary", properties: [{ id: "ticketkey", name: "Key", type: "text" }], views: [] } });
  const ticketRow = w.addRow(board, { title: "Tabs für die Übersicht", cells: { ticketkey: "ABC-12" } });
  const { deps, runs, calls } = await fakeDeps();
  j.useJobDeps(deps);
  try {
    const target = { host: "gitlab" as const, url: "https://git.example.test/team/app/-/merge_requests/7", project: "team/app", iid: 7, title: "Tabs", author: "A. Colleague", source: "feature/ABC-12-tabs", target: "main", description: "Adds the tabs.", approvedBy: [], repo };
    const sent = await jr.addReviewJob(target);
    assert.equal(sent.existing, false);
    assert.equal(sent.state, "Code Review", "a review starts in the Code Review column — not In Arbeit");
    const id = sent.row;
    assert.equal(w.getPage(id)!.props.ticketkey, "ABC-12", "its Key is the ticket its branch names — its detail view is that ticket's");
    assert.equal((await import("@/plugins/workspace/links")).linkOf(id)?.source, ticketRow, "linked to the ticket's own row, as a job sent from the board is");
    assert.match(w.getPage(id)!.title, /^Review !7:/, "and keeps its own title");
    const names = w.getDatabase(w.getPage(id)!.dbId!)!.schema.properties.find((p) => p.id === JOB.status)!.options!.map((o) => o.name);
    assert.ok(names.includes("Code Review") && names.includes("QA"), "its checkers' columns are there");
    await tick(() => calls.instructions.length === 1);
    assert.equal(calls.instructions.length, 1, "its column started the checker");
    const brief = calls.instructions[0];
    assert.match(brief, /Merge Request — GitLab !7 von A\. Colleague/);
    assert.match(brief, /git diff origin\/main\.\.\.HEAD/);
    assert.match(brief, /ABC-12/, "the ticket its branch names — for the acceptance criteria");
    assert.match(brief, /Review eines Merge Requests aus dem Team/, "the review's rules: the findings go to the author");
    assert.doesNotMatch(brief, /Screenshots vom Testlauf/, "only the last checker tests it and takes the screenshots");
    const folder = calls.folders[0]!;
    assert.ok(folder && fs.existsSync(path.join(folder, "tabs.ts")), "a worktree at the merge request's head");
    assert.equal(git(folder, "rev-parse", "HEAD"), git(repo, "rev-parse", "feature/ABC-12-tabs"));
    assert.equal(jr.reviewJobOf(w.getPage(id)!.dbId!, target.url), id);

    // Code Review: changes needed — nothing is sent back (there is no implementer), QA goes on
    const cr = Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
    w.setCell(id, reportProp("review"), "- tabs.ts:1 — der Export heißt zu allgemein; Vorschlag: `tabItems`.");
    w.setCell(id, JOB.verdict, "ÄNDERUNGEN NÖTIG");
    runs.get(cr)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "QA");
    {
      // (Code Review is through: its findings are already drafted as the comment for the merge request, waiting for your click while QA goes on)
      const { getTodo } = await import("@/lib/todos/store");
      const held = /^T-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.delivery]))?.[1];
      const early = held ? getTodo(Number(held)) : undefined;
      const post = early?.ops.find((o) => o.type === "mr-report") as { body: string } | undefined;
      assert.ok(post, "the review's comment is offered after Code Review");
      assert.match(post.body, /- \*\*Code Review:\*\* ⚠️ Änderungen nötig[\s\S]*tabItems/);
      // ("Draft the comment" on the card: the same todo, its step made anew from the reports)
      assert.deepEqual(await jr.draftReviewNow(id), { ok: true });
      assert.equal(/^T-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.delivery]))?.[1], held, "one todo, not a second");
    }
    await tick(() => calls.instructions.length === 2);
    assert.match(calls.instructions[1], /Testanleitung/, "QA, the last: how to test it locally");
    assert.match(calls.instructions[1], /Screenshots vom Testlauf/);
    assert.match(calls.instructions[1], /tabItems/, "the reports before it are its context");
    assert.match(calls.instructions[1], /Der Ordner gehört nur diesem Review/, "it may set up in the review's own folder");
    assert.match(calls.instructions[1], /die Umgebung dafür richtest du selbst ein/);
    assert.doesNotMatch(calls.instructions[1], /Umgebung geht nicht/, "an environment still to build is no reason to be blocked");
    assert.match(calls.instructions[1], /denselben Projektnamen/, "the pitfalls of a worktree's environment");

    // QA: approved, with a screenshot of its test run
    const qa = Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[JOB.run]))![1]);
    const dir = /`([^`]+job-shots[^`]+)`/.exec(calls.instructions[1])![1];
    fs.writeFileSync(path.join(dir, "01-tabs.png"), Buffer.from("89504e470d0a1a0a", "hex"));
    w.setCell(id, reportProp("qa"), "## Akzeptanzkriterien\n1. ✅ Tabs da\n\n## Screenshots\n- 01-tabs.png — Die Tabs auf dem Desktop");
    w.setCell(id, JOB.howto, "## Hier testen\n- [Tabs](http://localhost:3000/tabs) — die Tabs");
    w.setCell(id, JOB.verdict, "FREIGEGEBEN");
    runs.get(qa)!.status = "done";
    await j.settleJobs(deps);
    assert.equal(j.stateOf(id), "Zur Prüfung");

    // your notes for the checkers (the card's field): kept in the job, shown back — and removed again with an empty text
    assert.deepEqual(jr.saveJobNotes(id, "  Umgebung: ddev start, dann ddev database-apply  "), { ok: true });
    assert.equal(w.getPage(id)!.props[JOB.notes], "Umgebung: ddev start, dann ddev database-apply");
    assert.equal(jr.saveJobNotes(999999, "x").ok, false);
    const panel = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id];
    assert.equal(panel.team?.notes, "Umgebung: ddev start, dann ddev database-apply");
    assert.equal(panel.review?.ref, "!7");
    assert.equal(panel.review?.ticket, "ABC-12");
    assert.ok(panel.review?.draft, "the comment is drafted, waiting for your click");
    const body = panel.review!.draft!.body;
    assert.match(body, /- \*\*Code Review:\*\* ⚠️ Änderungen nötig[\s\S]*tabItems/);
    assert.match(body, /- \*\*QA:\*\* ✅ freigegeben/);
    assert.match(body, /Die Tabs auf dem Desktop:\n!\[01-tabs\.png\]\(01-tabs\.png\)/, "the screenshot with its caption, uploaded when it is posted");
    assert.doesNotMatch(body, /localhost/, "the local test guide stays on the card");
    {
      // the checkers' reports become one comment: the findings together (numbered on), then the state of the check — their own environment stays out
      w.setCell(id, reportProp("review"), "## Befunde\n1. **Sicherheitsrelevant — `a.php:3`**: zu offen.");
      w.setCell(id, reportProp("qa"), "## Stand der Prüfung\n- /liste → 200 ✅\n\n## Befunde\n1. **Hinweis — `b.php:9`**: Port fehlt.\n\n## Umgebung\n- ddev start, http://localhost:33001\n\n## Screenshots\n- 01-tabs.png — Die Tabs auf dem Desktop");
      const merged = (await jr.reviewDraft(id))!.body;
      assert.match(merged, /## Befunde\n\n1\. \*\*Sicherheitsrelevant[\s\S]*\n\n2\. \*\*Hinweis[\s\S]*## Stand der Prüfung\n\n- \/liste → 200 ✅/);
      assert.equal(merged.match(/## Befunde/g)?.length, 1, "one section of the same name");
      assert.doesNotMatch(merged, /ddev start|localhost|## Umgebung/, "their environment stays out of the comment");
    }
    assert.deepEqual(panel.review!.draft!.shots, ["01-tabs.png"]);
    assert.equal(panel.delivery?.delivers, false, "nothing to push or merge");
    assert.match(panel.team?.howto ?? "", /localhost:3000/, "the local links to test it, on the card");
    const { getTodo } = await import("@/lib/todos/store");
    const op = getTodo(panel.review!.draft!.todoId)!.ops[panel.review!.draft!.at];
    assert.equal(op.type, "mr-report");
    assert.deepEqual((op as { files: string[] }).files.map((f) => path.basename(f)), ["01-tabs.png"]);

    // sent again (new commits): checked again at the newest commit
    const again = await jr.addReviewJob(target);
    assert.equal(again.row, id);
    assert.equal(again.again, true);
    assert.equal(j.stateOf(id), "Code Review");
    await tick(() => calls.instructions.length === 3);
    assert.equal(calls.folders[2], folder, "the same worktree, moved to the newest commit");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("QA only (a colleague reviewed the code): the job starts in QA and the comment says Code Review was skipped — and who approved it", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const jr = await import("@/plugins/workspace/job-review");
  const repo = repoWithMr(8);
  const { deps, runs, calls } = await fakeDeps();
  j.useJobDeps(deps);
  try {
    const target = { host: "gitlab" as const, url: "https://git.example.test/team/app/-/merge_requests/8", project: "team/app", iid: 8, title: "Footer", source: "feature/ABC-13-footer", target: "main", approvedBy: ["B. Colleague"], repo };
    const sent = await jr.addReviewJob(target, { start: "qa" });
    assert.equal(sent.state, "QA");
    await tick(() => calls.instructions.length === 1);
    assert.match(calls.instructions[0], /Deine Rolle: QA/);
    assert.match(calls.instructions[0], /schon freigegeben von: B\. Colleague/);
    const id = sent.row;
    const qa = Number(/^W-(\d+)$/.exec(String(w.getPage(id)!.props[j.JOB.run]))![1]);
    w.setCell(id, j.reportProp("qa"), "Alles erfüllt.");
    w.setCell(id, j.JOB.verdict, "FREIGEGEBEN");
    runs.get(qa)!.status = "done";
    await j.settleJobs(deps);
    const panel = (await j.jobPanels([{ id, cells: w.getPage(id)!.props }]))[id];
    assert.deepEqual(panel.review?.skipped, ["Code Review"]);
    assert.match(panel.review?.draft?.body ?? "", /- \*\*Code Review:\*\* ⏭ übersprungen — schon freigegeben von B\. Colleague/);
  } finally {
    j.useJobDeps(undefined);
  }
});

test("moved on by you to QA while Code Review is at it: that checker is stopped, QA starts at once", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const jr = await import("@/plugins/workspace/job-review");
  const repo = repoWithMr(9);
  const { deps, calls } = await fakeDeps();
  j.useJobDeps(deps);
  try {
    const sent = await jr.addReviewJob({ host: "gitlab", url: "https://git.example.test/team/app/-/merge_requests/9", project: "team/app", iid: 9, title: "Menu", source: "feature/menu", target: "main", repo });
    await tick(() => calls.instructions.length === 1);
    const cr = Number(/^W-(\d+)$/.exec(String(w.getPage(sent.row)!.props[j.JOB.run]))![1]);
    j.moveJob(sent.row, "QA");
    await tick(() => calls.instructions.length === 2);
    assert.deepEqual(calls.cancelled, [cr], "Code Review's worker stopped");
    assert.match(calls.instructions[1], /Deine Rolle: QA/);
    assert.equal(w.getPage(sent.row)!.props[j.JOB.stage], "QA");
  } finally {
    j.useJobDeps(undefined);
  }
});

const t: T = (s, vars) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(vars?.[k] ?? `{${k}}`));
const row = (id: number, cells: Record<string, unknown>): Row => ({ id, title: String(cells.title ?? ""), icon: "", cells, createdAt: "2026-10-01", updatedAt: "2026-10-01" });
const PROPS: Property[] = [
  ["glkey", "Item"], ["glkind", "Kind"], ["glproject", "Project"], ["glref", "Ref"], ["glauthor", "Author"], ["glstate", "State"], ["glbranch", "Branch"], ["glticket", "Ticket"], ["glat", "When"], ["glupdated", "Updated"], ["glcontext", "In context"], ["gllink", "Link"], ["glbody", "Body"], ["gljob", "Job"], ["gljoblink", "Job link"],
].map(([id, name]) => ({ id, name, type: "text" as const }));

test("GitLab's view: a Team tab, a link to fetch any merge request, and on each open one 'Review + QA' and 'QA only' — a job sent shows where it stands", async () => {
  const rows = [
    row(1, { title: "Tabs", glkind: "team", glproject: "team/app", glref: "!7", glauthor: "A", glstate: "opened · approved (B)", glat: "2026-10-20", gllink: "https://git.example.test/team/app/-/merge_requests/7" }),
    row(2, { title: "Footer", glkind: "mr", glproject: "team/app", glref: "!8", glstate: "merged", glat: "2026-10-19", gllink: "https://git.example.test/team/app/-/merge_requests/8" }),
    row(3, { title: "Menu", glkind: "team", glproject: "team/app", glref: "!9", glstate: "opened", glat: "2026-10-18", gllink: "https://git.example.test/team/app/-/merge_requests/9", gljob: "QA", gljoblink: "/workspace/99" }),
  ];
  const r = renderView(GITLAB_VIEW.defaultTemplate(t), { rows, props: PROPS, titleName: "Item", state: {}, app: { intro: "", nothing: "" }, db: { id: 7, title: "GitLab" }, locale: "en-GB" }, { parts: GITLAB_VIEW.parts, actions: GITLAB_VIEW.actions });
  assert.deepEqual(r.errors, []);
  const html = r.nodes.map((n: VNode) => vnodeToString(n)).join("");
  assert.match(html, /\["team","Team","2"\]/, "the Team tab");
  assert.match(html, /<chip color=green>opened · approved \(B\)<\/chip>/, "its state — the row's field, not the view's own state");
  assert.match(html, /<chip color=purple>merged<\/chip>/);
  assert.match(html, /gitlab\.fetch-mr/, "fetch by link");
  assert.equal((html.match(/start=qa/g) ?? []).length, 2, "'QA only' on each open merge request, none on the merged one");
  assert.match(html, /🤖 QA/, "where the job sent stands");
  const { GITLAB_FLOW_ACTIONS } = await import("@/plugins/gitlab/flow-actions");
  for (const name of ["gitlab.review", "gitlab.fetch-mr", "gitlab.follow-project"]) assert.equal(GITLAB_FLOW_ACTIONS.find((a) => a.name === name)?.view, "click", `${name}: a view's button may do it — on a click`);
  const { SETUP_ACTIONS } = await import("@/plugins/workspace/flows/setup-actions");
  assert.equal(SETUP_ACTIONS.find((a) => a.name === "workspace.review-mr")?.view, "click");
});

test("posting in the background: the click returns, the card knows it runs, a failure stays shown until you try again, a second one waits", async () => {
  const p = await import("@/plugins/workspace/job-posting");
  let release!: (v: { ok: boolean; error?: string }) => void;
  assert.equal(p.startPosting(4242, () => new Promise((r) => (release = r))), true);
  assert.equal(p.postingOf(4242)?.state, "running");
  assert.equal(p.startPosting(4242, async () => ({ ok: true })), false, "one at a time");
  release({ ok: false, error: "GitLab didn't answer" });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual({ state: p.postingOf(4242)?.state, error: p.postingOf(4242)?.error }, { state: "error", error: "GitLab didn't answer" });
  p.clearPosting(4242);
  assert.equal(p.postingOf(4242), null);
  // (the failure kept as a problem, for the Problems page and the AI's repair)
  const { listProblems } = await import("@/lib/problems");
  assert.ok(listProblems({ all: true }).some((x) => x.ref === "job-deliver:4242" && x.error === "GitLab didn't answer"), "the failure is a problem");
  assert.equal(p.startPosting(4242, async () => ({ ok: true, done: ["Teams message sent to A"] })), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual({ state: p.postingOf(4242)?.state, done: p.postingOf(4242)?.done }, { state: "done", done: ["Teams message sent to A"] }, "done: what went out, for the card");
});

test("a row's suggested action through its route (not a server action the board's reading holds up): a foreign page is refused, a failure comes back as an answer", async () => {
  const { rowActionRoute: POST } = await import("@/plugins/workspace/row-action-route");
  const ask = (body: unknown, headers: Record<string, string> = {}) => POST(new Request("http://127.0.0.1:9333/api/workspace/row-action", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
  assert.equal((await ask({ rowId: 1, op: { type: "teams-message" } }, { origin: "https://evil.example" })).status, 403);
  const bad = await ask({ rowId: 987654, op: { type: "no-such-action" } }, { origin: "http://127.0.0.1:9333" });
  assert.equal(bad.status, 400);
  const r = (await bad.json()) as { ok: boolean; error?: string };
  assert.equal(r.ok, false);
  assert.ok(r.error, "what went wrong, said");
});
