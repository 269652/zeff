import assert from "node:assert/strict";
import test from "node:test";
import Module from "node:module";
import { renderToString } from "react-dom/server";
import { setupTempData } from "./helpers";

/**
 * The ticket page's panels draw without throwing, whatever the job is waiting for — each box of the card shows what it should (and only that).
 * Server-rendered: no clicks, but every hook order and every branch of the first paint.
 */
setupTempData();
// (a stylesheet imported by a component somewhere down the chain: nothing to draw here)
(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => undefined;

const base = { state: "In Arbeit" as const };
const draw = async (panel: Record<string, unknown>) => {
  const { JobPanel } = await import("@/plugins/workspace/ui/job-panel");
  return renderToString(<JobPanel rowId={1} panel={{ ...base, ...panel } as never} />);
};

test("a job with nothing to say draws an empty card", async () => {
  const html = await draw({});
  assert.doesNotMatch(html, /Answer|Confirm|Delivery/);
});

test("a question: the box with its options, the answer field and the button", async () => {
  const html = await draw({ state: "Rückfrage", question: "Welche Variante?", options: ["Nur Abstand", "Beides"], worker: { provider: "claude", status: "running", run: 3, busy: false } });
  assert.match(html, /Welche Variante\?/);
  assert.match(html, /Nur Abstand/);
  assert.match(html, /aria-label="Your answer"/);
});

test("the agent's words: confirm, options, dismiss — and no second box for a question", async () => {
  const html = await draw({ said: "Soll ich pushen?", options: ["Ja"], worker: { provider: "claude", status: "running", run: 3, busy: false } });
  assert.match(html, /Soll ich pushen\?/);
  assert.match(html, /Confirm/);
  assert.match(html, /aria-label="Dismiss"/);
  const both = await draw({ said: "x", question: "y", worker: { provider: "claude", status: "running", run: 3 } });
  assert.doesNotMatch(both, /The agent waits for your reply/);
});

test("drafted replies: the box with each draft and the send button", async () => {
  const html = await draw({ replyDrafts: { todoId: 5, items: [{ at: 0, note: "note:1", ref: "!289 · a.php:3", body: "Erledigt." }, { at: 1, note: "note:2", ref: "!289", body: "Gemacht." }] }, worker: { provider: "claude", status: "running", run: 3 } });
  assert.match(html, /drafted 2 replies/);
  assert.match(html, /Send all 2 replies/);
  assert.match(html, /Erledigt\./);
});

test("a plan to check: the steps, edit, approve", async () => {
  const html = await draw({ state: "Plan prüfen", plan: "1. a\n2. b", planSteps: [{ text: "a", done: false, todoId: 1 }, { text: "b", done: true, todoId: 2 }] });
  assert.match(html, /Plan to check/);
  assert.match(html, /Approve the plan/);
});

test("a delivery in review: where it stands and the steps as buttons", async () => {
  const html = await draw({
    state: "Zur Prüfung",
    delivery: { todoId: 7, ref: "T-7", text: "Branch pushen", delivers: true, status: "open", note: null, ops: [{ at: 0, type: "gitlab-merge", label: "Merge !289", branch: "feature/x" }] },
    git: { branch: "feature/x", onRemote: true, ahead: 0, sha: "c547db2", at: "2026-12-10T11:21:10+01:00" },
    links: { branch: { name: "feature/x", url: "https://git.example/x" }, mr: { label: "!289", url: "https://git.example/mr", state: "opened · approved (Jana)" } },
  });
  assert.match(html, /Branch pushed/);
  assert.match(html, /c547db2/);
  assert.match(html, /!289/);
  assert.match(html, /Merge/);
});

test("the row's suggested actions right below the merge request and its assignee — with a delivery box or without", async () => {
  const suggested = JSON.stringify({ ops: [{ type: "teams-message", to: "Jana Beispiel", body: "Hi Jana, !289 kann noch einmal angeschaut werden" }], titles: ["Teams message to Jana Beispiel"], sources: ["mr-assigned:grp/proj!289"], why: "The merge request was assigned; a Teams message draft is ready." });
  const mr = { links: { mr: { label: "!289", url: "https://git.example/mr", state: "opened" } }, mrPipeline: { host: "gitlab", project: "grp/proj", iid: 289, merged: false } };
  for (const extra of [{}, { delivery: { todoId: 7, ref: "T-7", text: "Branch pushen", delivers: true, status: "open", note: null, ops: [{ at: 0, type: "gitlab-merge", label: "Merge !289", branch: "feature/x" }] } }]) {
    const html = await draw({ state: "Zur Prüfung", ...mr, ...extra, suggested });
    assert.match(html, /Teams message to Jana Beispiel/);
    assert.match(html, /a Teams message draft is ready/);
    // The message as a draft: its text in a box to change, sent by its button (no question first), or thrown away.
    assert.match(html, /<textarea[^>]*aria-label="Teams message to Jana Beispiel"[^>]*>Hi Jana, !289 kann noch einmal angeschaut werden<\/textarea>/);
    assert.match(html, />Send<\/button>/);
    assert.match(html, /aria-label="Throw this draft away"/);
    assert.ok(html.indexOf("Assign MR") >= 0 && html.indexOf("Assign MR") < html.indexOf("Teams message to Jana"), "below the merge request's assignee");
  }
  // None kept: nothing more (an empty list: neither).
  assert.doesNotMatch(await draw({ state: "Zur Prüfung", ...mr }), /data-suggested/);
  assert.doesNotMatch(await draw({ state: "Zur Prüfung", ...mr, suggested: JSON.stringify({ ops: [], titles: [] }) }), /data-suggested/);
});

test("a row's details: its suggestions on top — not again for an agent board's job, whose workbench shows them under its merge request", async () => {
  const { DetailModules } = await import("@/plugins/workspace/ui/detail-modules");
  const rowactions = JSON.stringify({ ops: [{ type: "teams-message", to: "Jana Beispiel", body: "Hi Jana" }], titles: ["Teams message to Jana Beispiel"] });
  const data = (jobs: boolean) => ({ id: 9, title: "Board", icon: "", schema: { titleName: "Name", properties: [], views: [], ...(jobs ? { jobs: {} } : {}) }, rows: [{ id: 1, title: "SHOP-1", icon: "", cells: { rowactions } }], labels: {} }) as never;
  const top = (jobs: boolean, modules: string[]) => renderToString(<DetailModules modules={modules as never} data={data(jobs)} rowId={1} />);
  assert.match(top(false, ["workbench"]), /data-suggested/, "a row of another board: on top");
  assert.match(top(true, []), /data-suggested/, "a job without its workbench: on top");
  assert.doesNotMatch(top(true, ["workbench"]), /data-suggested/, "a job with its workbench: not twice");
});

test("a team's reports and a stale Jira report", async () => {
  const html = await draw({
    state: "Zur Prüfung",
    team: { reports: [{ name: "Code Review", text: "Alles gut.", verdict: "pass", now: false }] },
    jira: { ticket: "SHOP-567", url: "https://jira.example/SHOP-567", shots: [], merged: false, reported: { at: "2026-12-10T10:00:00Z", status: "sent", done: "ok" } },
    head: { sha: "abc", at: "2026-12-10T12:00:00Z" },
  });
  assert.match(html, /Code Review/);
  assert.match(html, /stale — a newer commit/);
});
