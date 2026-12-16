import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * An AI and a model per step of the agents board: the planner runs on one model, the work on another, each checker of a team and each
 * agent step after review on its own — a model chosen on a job's card goes before them all. Set in the board's forms (AI per step, the
 * team, the stages). The worker system is injected: no CLI.
 */
setupTempData();

type Sent = { instruction: string; provider?: string; model?: string; readOnly?: boolean };
let nextRun = 301;
let nextTodo = 901;
function fakeDeps() {
  const runs = new Map<number, { status: string; todoId: number; summary: string | null; error: string | null; result: string | null }>();
  const sent: Sent[] = [];
  const deps = {
    addTodo: () => ({ id: nextTodo++ }),
    dispatch: (todoId: number, v: Sent) => {
      sent.push(v);
      const id = nextRun++;
      runs.set(id, { status: "running", todoId, summary: null, error: null, result: null });
      return { id };
    },
    run: (id: number) => runs.get(id),
    closeTodo: () => {},
  };
  return { deps, runs, sent };
}
const runOf = async (id: number) => Number(/^W-(\d+)$/.exec(String((await import("@/plugins/workspace/store")).getPage(id)!.props[(await import("@/plugins/workspace/jobs")).JOB.run]))![1]);

test("planning on one model, the work on another — and a model chosen on the card goes first", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const dbId = j.createJobsDatabase(null, "Models");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, planning: true, plan: { provider: "copilot", model: "mai-code-2" }, work: { model: "gpt-6-luna" } } });
  j.ensureJobStates(dbId);
  const { deps, runs, sent } = fakeDeps();
  j.useJobDeps(deps);
  try {
    const id = j.addJob(dbId, { title: "Footer", instruction: "Baue den Footer." });
    await j.dispatchJob(id, deps);
    assert.deepEqual({ provider: sent[0].provider, model: sent[0].model, readOnly: sent[0].readOnly }, { provider: "copilot", model: "mai-code-2", readOnly: true }, "the planner: its AI and model");

    // the plan approved: the work on its own model
    runs.get(await runOf(id))!.status = "done";
    w.setCell(id, j.JOB.plan, "1. Footer bauen");
    await j.dispatchJob(id, deps);
    assert.equal(sent[1].model, "gpt-6-luna", "the work: its model");
    assert.equal(sent[1].readOnly, undefined);

    // chosen on the card: that one, whatever the step's
    const other = j.addJob(dbId, { title: "Header", instruction: "Baue den Header." });
    (await import("@/plugins/workspace/job-model")).keepJobModel(other, "claude-sonnet-4.5");
    await j.dispatchJob(other, deps);
    assert.deepEqual({ provider: sent[2].provider, model: sent[2].model }, { provider: "copilot", model: "claude-sonnet-4.5" }, "planning's AI, the card's model");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("a team: each agent on its own AI and model — the implementer's, Code Review's; one without: the settings'", async () => {
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const dbId = j.createJobsDatabase(null, "Team models");
  const d0 = w.getDatabase(dbId)!;
  const [impl, review, qa] = j.DEFAULT_TEAM;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, team: [{ ...impl, model: "gpt-6-luna" }, { ...review, provider: "claude", model: "opus" }, qa] } });
  j.ensureJobStates(dbId);
  const { deps, runs, sent } = fakeDeps();
  j.useJobDeps(deps);
  const tick = async (until: () => boolean) => {
    for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
  };
  try {
    const id = j.addJob(dbId, { title: "Tabs", instruction: "Baue die Tabs." });
    await j.dispatchJob(id, deps);
    assert.equal(sent[0].model, "gpt-6-luna");
    runs.get(await runOf(id))!.status = "done";
    await j.settleJobs(deps);
    await tick(() => sent.length === 2);
    assert.deepEqual({ provider: sent[1].provider, model: sent[1].model }, { provider: "claude", model: "opus" }, "Code Review: its AI and model");
    w.setCell(id, j.JOB.verdict, "FREIGEGEBEN");
    runs.get(await runOf(id))!.status = "done";
    await j.settleJobs(deps);
    await tick(() => sent.length === 3);
    assert.equal(j.stateOf(id), "QA");
    assert.equal(sent[2].model, undefined, "QA has none: the settings' (the runner's)");
  } finally {
    j.useJobDeps(undefined);
  }
});

test("kept as set: a model by its name (a command isn't one); the board's form sets planning's and the work's, the team's form each agent's", async () => {
  const { normalizeSchema } = await import("@/plugins/workspace/model");
  const s = normalizeSchema({
    titleName: "Name",
    properties: [],
    views: [],
    jobs: true,
    agents: { parallel: 1, perDay: 20, plan: { provider: "copilot", model: "mai-code-2" }, work: { model: "rm -rf /" }, team: [{ id: "a", name: "In Arbeit", instruction: "", model: "claude-opus-5-5[1m]" }], after: [{ id: "t", name: "Testing", steps: [{ id: "v", kind: "agent", name: "Prüfen", model: "gpt-6-luna" }] }] },
  });
  assert.deepEqual(s.agents?.plan, { provider: "copilot", model: "mai-code-2" });
  assert.equal(s.agents?.work, undefined, "not a model's name");
  assert.equal(s.agents?.team?.[0].model, "claude-opus-5-5[1m]");
  assert.equal(s.agents?.after?.[0].steps[0].model, "gpt-6-luna");

  // (the models Copilot's CLI has, as it last said them — not asked here)
  (globalThis as { __zeffCopilotModels?: { at: number; list: string[] } }).__zeffCopilotModels = { at: Date.now(), list: ["gpt-6-luna", "mai-code-2"] };
  await import("@/plugins/workspace/jobs-toggles");
  const w = await import("@/plugins/workspace/store");
  const j = await import("@/plugins/workspace/jobs");
  const { dbFormsPoint } = await import("@/plugins/workspace/db-toggles");
  const forms = dbFormsPoint.list().flatMap((x) => x.impl);
  const stepAi = forms.find((f) => f.id === "step-ai")!;
  const dbId = j.createJobsDatabase(null, "Form");
  const d0 = w.getDatabase(dbId)!;
  w.updateSchema(dbId, { ...d0.schema, agents: { parallel: 1, perDay: 20, planning: true } });
  assert.ok(stepAi.applies(dbId));
  const form = stepAi.form(dbId);
  assert.deepEqual(form.fields.map((f) => f.name), ["planProvider", "planModel", "workProvider", "workModel"]);
  const options = form.fields.find((f) => f.name === "planModel")!.options!;
  assert.ok(options.some((o) => o.value === "mai-code-2" && o.label === "Copilot · MAI Code 2"), JSON.stringify(options));
  assert.ok(options.some((o) => o.value === "opus" && o.label.startsWith("Claude · ")));
  await stepAi.send(dbId, { planProvider: "copilot", planModel: "mai-code-2", workProvider: "", workModel: "gpt-6-luna" });
  assert.deepEqual(w.getDatabase(dbId)!.schema.agents?.plan, { provider: "copilot", model: "mai-code-2" });
  assert.deepEqual(w.getDatabase(dbId)!.schema.agents?.work, { model: "gpt-6-luna" });

  // the team's form: an agent's model kept with it
  const teamForm = forms.find((f) => f.id === "team")!;
  w.updateSchema(dbId, { ...w.getDatabase(dbId)!.schema, agents: { ...w.getDatabase(dbId)!.schema.agents!, team: j.DEFAULT_TEAM } });
  const field = teamForm.form(dbId).fields[0];
  assert.ok(field.composer!.fields.some((f) => f.name === "model"));
  const items = (JSON.parse(field.value!) as { key?: string; slot: string; preset: string; values: Record<string, string> }[]).map((it) => (it.slot === "check" && it.values.column === "Code Review" ? { ...it, values: { ...it.values, provider: "claude", model: "opus" } } : it));
  await teamForm.send(dbId, { team: JSON.stringify(items) });
  const cr = w.getDatabase(dbId)!.schema.agents!.team!.find((a) => a.name === "Code Review")!;
  assert.deepEqual({ provider: cr.provider, model: cr.model }, { provider: "claude", model: "opus" });
  assert.equal(stepAi.applies(dbId), true, "planning on: its form stays (the work is the team's then)");
  assert.deepEqual(stepAi.form(dbId).fields.map((f) => f.name), ["planProvider", "planModel"]);
});
