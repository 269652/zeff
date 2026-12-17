import assert from "node:assert/strict";
import test from "node:test";
import Module from "node:module";
import { renderToString } from "react-dom/server";
import { setupTempData } from "./helpers";

/**
 * The Jira offer on a job's card and in its detail: a job whose ticket isn't in Jira offers “Create in Jira” where the move would be
 * (no key before it); once it is in Jira the move is offered as before. Server-rendered: the first paint, no clicks.
 */
setupTempData();
(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => undefined;

const card = async (jiraMove: Record<string, unknown>) => {
  const { JobCard } = await import("@/plugins/workspace/ui/job-card");
  return renderToString(<JobCard rowId={7} panel={{ state: "In Arbeit", jiraMove } as never} />);
};
const steps = async (jiraMove: Record<string, unknown>) => {
  const { StageSteps } = await import("@/plugins/workspace/ui/stage-steps");
  return renderToString(<StageSteps rowId={7} jiraMove={jiraMove as never} />);
};
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/<!-- -->/g, "").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

test("no ticket in Jira: the card and the detail offer “Create in Jira”, without a key in front", async () => {
  const offer = { to: "In Arbeit", from: null, ticket: "", assign: false, create: true };
  const c = text(await card(offer));
  assert.match(c, /＋ Create in Jira/);
  assert.doesNotMatch(c, /Move in Jira/);
  assert.doesNotMatch(c, /: Create in Jira/, "no key before it");
  const s = text(await steps(offer));
  assert.match(s, /This job has no Jira ticket yet — the board says “In Arbeit”\./);
  assert.match(s, /＋ Create in Jira/);
});

test("Jira said its ticket isn't there: the detail names it, the button creates a new one", async () => {
  const s = text(await steps({ to: "In Arbeit", from: null, ticket: "PROJ-78", assign: false, create: true }));
  assert.match(s, /Jira doesn't know PROJ-78 — the board says “In Arbeit”\./);
  assert.match(s, /Create in Jira/);
});

test("in Jira: the move, its key in front, as before", async () => {
  const c = text(await card({ to: "Testing", from: "In Arbeit", ticket: "PROJ-7", assign: false }));
  assert.match(c, /⇢ PROJ-7: Move in Jira to “Testing”/);
  assert.doesNotMatch(c, /Create in Jira/);
});

test("a stage's agent step at work: its activity open in a box under the step, its newest step on the card", async () => {
  const after = {
    stage: "Testing",
    next: "Abnahme",
    steps: [
      { key: "testing.content", name: "Make the content", kind: "agent", s: "running", run: 322, activity: [{ kind: "said", text: "Creating the result page" }] },
      { key: "testing.verify", name: "Check on test", kind: "agent", s: "open" },
    ],
  };
  const { StageSteps } = await import("@/plugins/workspace/ui/stage-steps");
  const s = text(renderToString(<StageSteps rowId={7} after={after as never} />));
  assert.match(s, /What the agent is doing\s*W-322/);
  assert.match(s, /Creating the result page/);
  assert.equal(s.match(/What the agent is doing/g)?.length, 1, "only the step at work");
  const { JobCard } = await import("@/plugins/workspace/ui/job-card");
  const c = text(renderToString(<JobCard rowId={7} panel={{ state: "Testing", after } as never} />));
  assert.match(c, /Make the content: Creating the result page/);
  // (a step started, its log still without a step: the box, saying so)
  const quiet = { ...after, steps: [{ ...after.steps[0], activity: [] }] };
  assert.match(text(renderToString(<StageSteps rowId={7} after={quiet as never} />)), /What the agent is doing\s*W-322\s*Nothing yet …/);
});
