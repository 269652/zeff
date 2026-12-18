/**
 * The assistant's tools for problems (lib/problems): what went wrong in Zeff, read whole — the part, the error, its stack and log, what
 * was repaired before — and a problem handed to the developer when only Zeff's own code can repair it. Server only.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { guarded, type Helpers } from "./mcp";

export function registerProblemTools(server: McpServer, h: Helpers): void {
  server.registerTool(
    "workspace_kit_gap",
    {
      title: "Report a missing kit capability",
      description: "When the kit cannot express a requested app or connector, report the smallest missing generic capability instead of changing Zeff itself. Use a minimal made-up reproduction, never personal data or credentials.",
      inputSchema: z.object({
        tried: z.string().trim().min(1).max(1500),
        missing: z.string().trim().min(1).max(180),
        suggestion: z.string().trim().min(1).max(1000),
      }),
    },
    (a) =>
      guarded(h, async () => {
        const { getProblem, markForDeveloper, recordProblem, redact } = await import("@/lib/problems");
        const missing = redact(a.missing);
        const id = recordProblem({
          kind: "other", ref: "kit-gap", title: `Kit gap: ${missing}`, error: missing,
          owner: { layer: "os", part: "kit" },
        });
        if (!id) return h.fail("Could not record this kit gap.");
        if (getProblem(id)?.status === "dismissed") return h.ok(`Kit gap ${id} remains dismissed.`);
        markForDeveloper(id, { analysis: redact(a.tried), suggestion: redact(a.suggestion) });
        return h.ok(`Kit gap ${id} recorded for the developer.`);
      }),
  );

  server.registerTool(
    "workspace_problem_situation",
    {
      title: "The situation a problem happened in",
      description:
        "What a problem's part was doing when it failed, and where: its situation (a function's event and the recording of what its calls got — each fetch with its answer —, a flow's input, a sync's job, a tool's arguments, a request), the environment (Zeff's version and build, Node, the system) and the situations of its last times. Read it to reproduce the failure in a test (workspace_repro_test) before you change anything. Answers' bodies are shown short; full: true shows them whole (long).",
      inputSchema: z.object({ id: z.number().int(), full: z.boolean().optional() }),
      annotations: { readOnlyHint: true },
    },
    (a) =>
      guarded(h, async () => {
        const { getProblem } = await import("@/lib/problems");
        const p = getProblem(a.id);
        if (!p) return h.fail(`There is no problem ${a.id}.`);
        const text = (b64: string) => {
          const s = Buffer.from(String(b64 ?? ""), "base64").toString("utf8");
          return a.full ? s : s.length > 1500 ? `${s.slice(0, 1500)}…[${s.length - 1500} more]` : s;
        };
        const sit = p.detail.situation as Record<string, unknown> | undefined;
        const tape = sit?.tape as { fetches?: { method: string; url: string; status: number; body: string; error?: string }[]; calls?: unknown[] } | undefined;
        const shown = sit ? { ...sit, ...(tape ? { tape: { fetches: (tape.fetches ?? []).map((f) => ({ ...f, body: text(f.body) })), calls: tape.calls ?? [] } } : {}) } : null;
        const out = JSON.stringify({ situation: shown, env: p.detail.env ?? null, seen: p.detail.seen ?? [] }, null, 1);
        return h.ok(shown ? out.slice(0, a.full ? 200_000 : 40_000) : `Problem ${a.id} was recorded without its situation (before situations were kept, or where none is known): reproduce it from its error, stack and log — or from the next time it happens.\n${out.slice(0, 4000)}`);
      }),
  );

  server.registerTool(
    "workspace_repro_test",
    {
      title: "Save a test that reproduces a problem (red first)",
      description:
        "Strict TDD's first step, before any change: a test of a function (lambda) or a flow that fails NOW the way the problem does. A function is played from a recording of what its calls got — no network, nothing done; a flow runs dry. from_situation: true takes the event and the recording from the problem's situation (workspace_problem_situation); else give event (function) or input (flow), and for a function its recording (tape: { fetches: [{ method, url, status, headers, body: base64 }], calls: [{ name, input, value }] }) if it calls out. expect: what must hold once repaired — { ok: true } (it works), { error: \"…\" } (its error says …), { result: {…} } (its result has these fields). It is saved only when it fails now (red); one that passes already is refused — it wouldn't reproduce anything. Then repair the part, and run workspace_run_tests: every test of the part must pass (green). A test stays with the part; you never remove or change one (a new one gets a new name). Not only repairs: every change you make goes red first — a new part's test before the part, an optimization's target (maxMs, maxCalls) before it, a refactor's pin (mode green) before it.",
      inputSchema: z.object({
        problem: z.number().int().optional().describe("The problem it reproduces. None: a test for a new part, an optimization's target or a refactor's pin."),
        mode: z.enum(["red", "green"]).optional().describe('red (default): saved only when it fails now — the failure, an optimization\'s target (expect.maxMs, expect.maxCalls: "ai." → 1), a new part\'s test (before the part exists). green: a refactor\'s pin of what it does now — saved only when it passes now.'),
        part: z.object({ kind: z.enum(["lambda", "flow", "block"]), name: z.string().min(1).max(200) }),
        params: z.record(z.string(), z.string()).optional().describe("A block: the parameters it is drawn with."),
        data: z.record(z.string(), z.unknown()).optional().describe("A block: the data its view has (<data name=…>)."),
        use: z.string().max(2000).optional().describe('A block: the markup that draws it, when it isn\'t just <use block="…"/> — one made for a row stands in a list: <list source="rows"><use block="x.y"/></list>.'),
        database: z.number().int().optional().describe("A block made for rows: the database (page id) it is drawn on — its rows and fields."),
        secrets: z.record(z.string(), z.string()).optional().describe("A function: made-up secrets for the run (never real ones)."),
        name: z.string().trim().min(1).max(120),
        from_situation: z.boolean().optional(),
        event: z.unknown().optional(),
        input: z.record(z.string(), z.unknown()).optional(),
        tape: z.object({ fetches: z.array(z.record(z.string(), z.unknown())).default([]), calls: z.array(z.record(z.string(), z.unknown())).default([]) }).optional(),
        expect: z.object({ contains: z.array(z.string()).optional(), notContains: z.array(z.string()).optional(), ok: z.boolean().optional(), error: z.string().max(500).optional(), result: z.unknown().optional(), maxMs: z.number().positive().optional(), maxCalls: z.record(z.string(), z.number().int().min(0)).optional() }).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    (a) =>
      guarded(h, async () => {
        const { getProblem } = await import("@/lib/problems");
        const p = a.problem ? getProblem(a.problem) : null;
        if (a.problem && !p) return h.fail(`There is no problem ${a.problem}.`);
        const t = await import("@/rsi/tests");
        const from = a.from_situation && p ? t.specFromProblem(p) : null;
        if (a.from_situation && !from) return h.fail(`There is no problem with a situation a test can be made from — give event / input (and tape) yourself.`);
        const part = { kind: a.part.kind, name: a.part.name.trim() } as import("@/rsi/tests").TestPart;
        const spec: import("@/rsi/tests").TestSpec = {
          ...(from?.spec ?? {}),
          ...(a.event !== undefined ? { event: a.event } : {}),
          ...(a.input ? { input: a.input } : {}),
          ...(a.tape ? { tape: a.tape as never } : {}),
          ...(a.params ? { params: a.params } : {}),
          ...(a.data ? { data: a.data } : {}),
          ...(a.database ? { database: a.database } : {}),
          ...(a.use ? { use: a.use } : {}),
          ...(a.secrets ? { secrets: a.secrets } : {}),
          expect: a.expect ?? { ok: true },
        };
        const r = await t.addReproTest({ part, name: a.name, spec, problemId: a.problem ?? null, mode: a.mode });
        return r.saved ? h.ok(`Saved the test “${a.name}” (${part.kind} ${part.name}) — ${a.mode === "green" ? "GREEN now: the refactor's pin" : "RED now, as it should be"}: ${r.why}. Now change the part (workspace_save_${part.kind === "lambda" ? "lambda" : "flow"}); every test of it, and of what is built on it, must be green.`) : h.fail(`Not saved: ${r.why}`);
      }),
  );

  server.registerTool(
    "workspace_run_tests",
    {
      title: "Run a part's tests",
      description: "Runs every test of a function (lambda) or a flow (workspace_repro_test saved them): a function played from its recordings (nothing done), a flow dry. Each one green or red, with why. After a repair every one must be green.",
      inputSchema: z.object({ kind: z.enum(["lambda", "flow", "block"]), name: z.string().min(1).max(200) }),
      annotations: { readOnlyHint: true },
    },
    (a) =>
      guarded(h, async () => {
        const { runTestsOf } = await import("@/rsi/tests");
        const rs = await runTestsOf({ kind: a.kind, name: a.name.trim() });
        if (!rs.length) return h.ok(`${a.kind} ${a.name} has no tests yet — save one with workspace_repro_test.`);
        const red = rs.filter((r) => !r.outcome.ok).length;
        return h.ok([`${rs.length - red} green, ${red} red`, ...rs.map((r) => `${r.outcome.ok ? "✓" : "✗"} ${r.test.name}${r.test.problemId ? ` (problem ${r.test.problemId})` : ""}${r.outcome.ok ? "" : ` — ${r.outcome.why ?? "fails"}`}`)].join("\n"));
      }),
  );

  server.registerTool(
    "workspace_test_report",
    {
      title: "The test report: what is covered, what fails",
      description: "Every test of a plugin's parts (functions, flows, blocks) run now, and the coverage: a part is covered when it has tests and all pass. plugin: a plugin's id (its files' parts); none: every part there is. A plugin that offers or uses building blocks, or brings tests, must be covered 100% — a part with NO TEST is the next thing to write (workspace_repro_test, a block: its params and what it must draw). Kept as the last report of its scope.",
      inputSchema: z.object({ plugin: z.string().optional() }),
      annotations: { readOnlyHint: true },
    },
    (a) =>
      guarded(h, async () => {
        const { testReport, reportText } = await import("@/rsi/coverage");
        const r = await testReport({ plugin: a.plugin?.trim() || undefined });
        return h.ok(reportText(r));
      }),
  );

  server.registerTool(
    "workspace_problems",
    {
      title: "Problems in Zeff",
      description:
        "What went wrong in Zeff and still needs someone: failed flows, functions (lambdas), views, widgets, syncs, pages and server calls — each with its number, kind, the part (ref), how often and when. With id: that one whole (error, stack, log, the step, what was repaired before, what the AI found for the developer). all: true lists the ones that are over too.",
      inputSchema: z.object({ id: z.number().int().optional(), all: z.boolean().optional() }),
      annotations: { readOnlyHint: true },
    },
    (a) =>
      guarded(h, async () => {
        const { developerReport, getProblem, listProblems } = await import("@/lib/problems");
        if (a.id) {
          const p = getProblem(a.id);
          if (!p) return h.fail(`There is no problem ${a.id}.`);
          return h.ok([`Status: ${p.status}${p.returned ? " (came back after a repair)" : ""}`, ...(p.fix?.reply ? [`Last repair said: ${p.fix.reply}`] : []), "", developerReport(p)].join("\n"));
        }
        const list = listProblems({ all: a.all === true, limit: 60 });
        if (!list.length) return h.ok(a.all ? "No problems kept." : "No open problems.");
        return h.ok(list.map((p) => `#${p.id} [${p.status}] ${p.kind}${p.ref ? ` ${p.ref}` : ""} — ${p.title} — ${p.count}×, last ${p.lastAt.slice(0, 16).replace("T", " ")}: ${p.error.slice(0, 160)}`).join("\n"));
      }),
  );

  server.registerTool(
    "workspace_problem_for_developer",
    {
      title: "A problem only Zeff's own code can repair",
      description:
        "Hands a problem to Zeff's developer: what you found (analysis), where in Zeff's code (file, function — as far as you can tell from the stack), and the change you suggest. Use it instead of a mod or a workaround when the cause is in Zeff's own TypeScript, not in what was built in it. The Problems page shows it under “For the developer”, with a report to copy.",
      inputSchema: z.object({ problem: z.number().int(), analysis: z.string().min(10), where: z.string().optional(), suggestion: z.string().optional() }),
    },
    (a) =>
      guarded(h, async () => {
        const { markForDeveloper } = await import("@/lib/problems");
        markForDeveloper(a.problem, { analysis: a.analysis, ...(a.where ? { where: a.where } : {}), ...(a.suggestion ? { suggestion: a.suggestion } : {}) });
        // (not an end: with several problems to look at — Fix all — the others come next; the reply names it with the rest)
        return h.ok(`Problem ${a.problem} is with the developer now. Go on with any other problem you were given; in your reply, say in a sentence that this one waits for the developer.`);
      }),
  );
}
