import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * How the agents of a jobs board work — the implementer, its rounds from the chat, the planner, the checkers, the steps after the
 * merge — is in prompt pages (System → Prompts → Agents board), not in Zeff's code: a changed page changes what the agents are told.
 * What the code reads back from them (the verdict's words, „Testlink:“) stays in the code. A page names tools as written
 * (workspace_update_row, <TICKET>) — its Markdown doesn't make them italic or escaped.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  const p = await import("@/lib/prompts");
  await p.ensureSystemPrompts();
  return { p, w: await import("@/plugins/workspace/store"), j: await import("@/plugins/workspace/jobs"), doc: await import("@/plugins/workspace/doc"), jp: await import("@/plugins/workspace/job-prompts") };
}

const pageOf = async (key: string) => {
  const p = await import("@/lib/prompts");
  return (await p.systemPrompts()).find((x) => x.key === key)!;
};

test("the agents' rules are pages of their own group; each one's placeholders are in its text", async () => {
  const { p, w } = await world();
  const board = p.PROMPTS.filter((e) => e.group === "Agents board");
  assert.ok(board.length >= 10);
  for (const e of board) {
    const text = await e.builtIn();
    assert.ok(text.trim(), `${e.key} has a text`);
    for (const v of e.vars ?? []) assert.ok(text.includes(`{{${v}}}`), `${e.key} names {{${v}}}`);
    const page = await pageOf(e.key);
    assert.ok(page.pageId, `${e.key} has a page`);
    assert.equal(w.getPage(w.getPage(page.pageId!)!.parentId!)!.title, "Agents board");
    assert.equal(page.modified, false);
  }
});

test("untouched: the worker is told the built-in rules, every placeholder filled", async () => {
  const { j, jp } = await world();
  const dbId = j.createJobsDatabase(null, "Regeln");
  const id = j.addJob(dbId, { title: "Tabs", instruction: "Baue die Tabs." });
  const text = await j.jobInstruction(id);
  assert.match(text, /### So arbeitest du\n- Was schon in der Zeile/);
  assert.match(text, new RegExp(`workspace_update_row \\(row: ${id}\\)`));
  assert.ok(text.includes(jp.WORKER_ENVIRONMENT), "the shared piece filled in");
  assert.doesNotMatch(text, /\{\{\w+\}\}/, "no placeholder left");
  const lean = await j.leanJobInstruction(id, "Mach es blau.");
  assert.ok(lean.includes(jp.WORKER_CHECKS));
  assert.doesNotMatch(lean, /\{\{\w+\}\}/);
});

test("changed on its page: the worker is told the change — the shared piece changed once is changed in every rule that names it", async () => {
  const { j, w, doc } = await world();
  const dbId = j.createJobsDatabase(null, "Geändert");
  const id = j.addJob(dbId, { title: "Tabs", instruction: "Baue die Tabs." });

  const rules = await pageOf("job-rules");
  w.updatePage(rules.pageId!, { content: doc.markdownToDoc("- Arbeite in kleinen Commits, Zeile {{row}}; Branch feature/<TICKET>-x.\n- {{environment}}\n- Ruf workspace_update_row auf.") });
  const env = await pageOf("worker-environment");
  w.updatePage(env.pageId!, { content: doc.markdownToDoc("Nutze immer ddev start im Hauptcheckout.") });

  const text = await j.jobInstruction(id);
  assert.match(text, new RegExp(`- Arbeite in kleinen Commits, Zeile ${id}; Branch feature/<TICKET>-x\\.`), "as written: no escapes for the AI");
  assert.match(text, /- Nutze immer ddev start im Hauptcheckout\./);
  assert.match(text, /- Ruf workspace_update_row auf\./, "a tool's name stays as written");
  assert.doesNotMatch(text, /Was schon in der Zeile/, "the built-in rules replaced");

  const lean = await j.leanJobInstruction(id, "Mach es blau.");
  assert.match(lean, /Nutze immer ddev start im Hauptcheckout/, "the round from the chat names the same piece");
});

test("a page names tools and placeholders as written — underscores inside a word are no emphasis", async () => {
  const { doc } = await world();
  const md = "Ruf todo_needs_input auf, nicht _das_ hier; node_modules bleibt. Ein *Wort*.";
  const d = doc.markdownToDoc(md);
  const texts = JSON.stringify(d);
  assert.match(texts, /todo_needs_input/);
  assert.match(texts, /node_modules/);
  assert.match(texts, /"text":"das","marks":\[\{"type":"italic"\}\]/, "an underscore around a word is still emphasis");
  const back = doc.docToMarkdown(d).trim();
  assert.match(back, /todo_needs_input/);
  assert.match(back, /node_modules/);
  assert.equal(doc.docToMarkdown(doc.markdownToDoc(back)).trim(), back, "stable");
});

async function tools() {
  const { registerWorkspaceTools } = await import("@/plugins/workspace/mcp");
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  const server = { registerTool: (name: string, _def: unknown, h: (...a: unknown[]) => unknown) => void handlers.set(name, h) };
  const ok = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });
  const run = async (fn: () => unknown) => {
    try {
      return await fn();
    } catch (e) {
      return fail(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  registerWorkspaceTools(server as never, { run, ok, fail } as never);
  type Res = { content: { text: string }[]; isError?: boolean };
  return async (name: string, args: unknown) => {
    const r = (await handlers.get(name)!(args, {})) as Res;
    return { text: r.content.map((c) => c.text).join("\n"), error: !!r.isError };
  };
}

test("the AI proposes a prompt's new text — nothing changes until a person applies it; then the agents are told it, and the problem it repairs is repaired", async () => {
  const { j } = await world();
  const { agentScope } = await import("@/plugins/workspace/agent-scope");
  const { decide, getProposal } = await import("@/lib/proposals");
  const problems = await import("@/lib/problems");
  const call = await tools();
  const dbId = j.createJobsDatabase(null, "Vorschlag");
  const id = j.addJob(dbId, { title: "Tabs", instruction: "Baue die Tabs." });
  const problem = problems.recordProblem({ kind: "job", ref: `${dbId}`, title: "The agent pushed by itself", error: "pushed to origin" })!;

  const listed = await call("workspace_prompts", { group: "Agents board" });
  assert.match(listed.text, /^job-rules — Agents board/m);
  const read = await call("workspace_prompts", { key: "job-plan" });
  assert.match(read.text, /Placeholders: \{\{row\}\}/);

  const out = await agentScope.run(true, () => call("workspace_propose_change", { prompt: { key: "job-rules", text: "- Push nie selbst, Zeile {{row}}.\n- {{environment}}" }, why: "The agent pushed by itself.", problem }));
  assert.equal(out.error, false, out.text);
  const pid = Number(/#(\d+)/.exec(out.text)![1]);
  assert.equal(getProposal(pid)!.status, "open");
  assert.doesNotMatch(await j.jobInstruction(id), /Push nie selbst/, "nothing changed yet");
  assert.deepEqual(problems.getProblem(problem)!.fix?.proposals, [pid]);

  const r = await decide(pid, "accepted");
  assert.match(r.message ?? "", /is changed/);
  const text = await j.jobInstruction(id);
  assert.match(text, new RegExp(`- Push nie selbst, Zeile ${id}\\.`));
  assert.equal(problems.getProblem(problem)!.status, "fixed", "the problem it repairs is repaired");
});

test("the AI proposes a board's agents — a team with a checker; applied, the board has its column; nothing else of the database is touched", async () => {
  const { j, w } = await world();
  const { decide } = await import("@/lib/proposals");
  const call = await tools();
  const dbId = j.createJobsDatabase(null, "Team-Vorschlag");
  const before = w.getDatabase(dbId)!.schema;
  const seen = await call("workspace_board_agents", { database: dbId });
  assert.match(seen.text, /its agents/);
  const team = [{ id: "dev", name: "In Arbeit", instruction: "Setz um." }, { id: "review", name: "Code Review", instruction: "Prüf den Code." }];
  const out = await call("workspace_propose_change", { board: { database: dbId, agents: { team, planning: true, nonsense: 1 } }, why: "A review before you look at it." });
  assert.equal(out.error, false, out.text);
  assert.equal(w.getDatabase(dbId)!.schema.agents?.team, undefined, "nothing changed yet");
  await decide(Number(/#(\d+)/.exec(out.text)![1]), "accepted");
  const after = w.getDatabase(dbId)!.schema;
  assert.deepEqual(after.agents?.team?.map((a) => a.name), ["In Arbeit", "Code Review"]);
  assert.equal(after.agents?.planning, true);
  assert.equal((after.agents as Record<string, unknown>).nonsense, undefined, "only the board's agent settings");
  assert.ok(after.properties.find((p) => p.id === j.JOB.status)!.options!.some((o) => o.name === "Code Review"), "the checker's column");
  assert.equal(after.properties.length >= before.properties.length, true);
  assert.equal((await call("workspace_propose_change", { why: "nothing to change" })).error, true, "a prompt or a board");
});
