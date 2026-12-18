/**
 * The assistant's tools for lambdas — the functions of the Studio (lambdas/types.ts): which there are, one's code, a new one or a
 * change written, an earlier state brought back. What the AI writes here is held: kept, shown, versioned and undoable, but nothing
 * runs it until the user switches it on (Studio → Functions, or the change card under the answer). Server only.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { guarded, type Helpers } from "./mcp";
import { lambdaReach, type Lambda, type LambdaManifest } from "./lambdas/types";

export { lambdaReach };

const where = (l: Lambda): string => (l.builtin ? `${l.plugin ?? "a plugin"}${l.changed ? ", changed here" : ""}` : "yours");

export const LAMBDA_DOCS = `A LAMBDA (the Studio's "function") is a few files run in a Node.js process of their own, one fresh process per call.

FILES: index.mjs exports the handler; more files beside it (.mjs, .js, .json, .txt, .md) are imported relatively ("./lib.mjs").
  export async function handler(event, context) { … return { … } }   // what it returns must be JSON
  - event: what it is called with (a flow's lambda.invoke gives { name, event }; a view's <data lambda="name" with="a={{ … }}"/> gives { a }).
  - context.log(...): a line in the run's log. context.language: the user's language ("de", "en").
  - context.secrets: the secrets its manifest names (never log them). context.remainingMs(): time left.
  - fetch(url, init): the web — only the domains the manifest names in "web", never a private address.
  - await context.zeff.call(name, input): a Zeff function the manifest names in "zeff" — only ones that read (a lambda never writes:
    what it returns, a flow writes with db.insert / db.update). The names are the flow actions (workspace_flow_docs lists them).
  It reads no files but its own, writes nothing, starts no process.

MANIFEST (the "manifest" argument, kept as lambda.json):
  name      "my-app.totals" — lowercase letters, digits, - and _, parts joined by dots; how it is called
  label     its name for people            what   one line: what it does
  kind      "function" (any JSON out) | "lookup" (a search source: needs "fields": { name: "what it is" }; handler gets
            { mode: "search", query } → { hits: [{ id, title, subtitle }] } and { mode: "details", id } → { fields: { … } })
  output    a function's result as a JSON schema (type, properties, required, items) — checked on every call
  web       ["api.example.org", "*.wikipedia.org"] the domains fetch may reach      zeff   ["web.search", "sql.query"] what it may call
  sql       ["todos"] the tables the functions it calls may read                     secrets ["MY_KEY"] (the user enters them in the Studio)
  dependencies { "cheerio": "^1.0.0" } npm packages (installed without install scripts)   timeoutMs (1000–120000, 20000; a function up to 1800000 — run for a view still stopped after 120000)   memoryMb (32–1024, 128)
Ask for as little as it needs: the user reads this list before switching it on.

HOW IT IS USED: a flow step { kind: "action", action: "lambda.invoke", input: { name, event } }; a view <data name="x" lambda="name" with="…"/>
(data.x holds what it returned); a lookup as a database's source.

WHAT YOU WRITE STAYS SWITCHED OFF: workspace_save_lambda keeps it (a version of what was there before too), but nothing runs it until the
user switches it on — in the Studio under Functions, or on the card under your answer. Say so, and say what it may reach.

RECORDED AND REPLAYED: every run's calls out — each fetch with its answer, each Zeff function with its value — are recorded in order; a
failed run's problem keeps the event and that recording (workspace_problem_situation). Played again (a test, a repair's check), every
call is answered from the recording: no network, nothing done — also for a function that is switched off. TESTS of a function
(workspace_repro_test, saved only when they fail now; workspace_run_tests) are such replays with what must hold: { ok: true },
{ error: "…" } or { result: {…} }. Everything you write or change is strict TDD (workspace_repro_test): the test first — red: the failure, an optimization's target (expect.maxMs, expect.maxCalls), a new function's test before it exists; for a refactor a pin that passes now (mode green) — then the change, then every test of it and of what is built on it green. workspace_save_lambda refuses without that, and puts a change back that breaks what is built on it (unless it says so: breaks).`;

/** A syntax error in a lambda's code, with its place — or null. (esbuild ships with Zeff: no code is run.) */
export async function syntaxProblem(files: Record<string, string>): Promise<string | null> {
  const esbuild = (await import(/* turbopackIgnore: true */ "esbuild")) as typeof import("esbuild");
  for (const [name, code] of Object.entries(files)) {
    if (!/\.(mjs|js)$/.test(name)) {
      if (name.endsWith(".json")) {
        try {
          JSON.parse(code);
        } catch (e) {
          return `${name}: not JSON — ${e instanceof Error ? e.message : String(e)}`;
        }
      }
      continue;
    }
    try {
      await esbuild.transform(code, { loader: "js", format: "esm", logLevel: "silent" });
    } catch (e) {
      const first = (e as { errors?: { text: string; location?: { line: number; column: number } | null }[] }).errors?.[0];
      return first ? `${name}${first.location ? `, line ${first.location.line}` : ""}: ${first.text}` : `${name}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (!/export\s+(async\s+)?function\s+handler\b|export\s+(const|let)\s+handler\b|export\s+default\b|export\s*\{[^}]*\bhandler\b/.test(files["index.mjs"] ?? "")) return "index.mjs exports no handler (export async function handler(event, context) { … }).";
  return null;
}

export function registerLambdaTools(server: McpServer, h: Helpers): void {
  server.registerTool(
    "workspace_lambdas",
    {
      title: "The lambdas (the Studio's functions)",
      description: "Every lambda: name, kind, what it does, whose it is (a plugin's, or the user's), what it may reach, and whether it is switched off because the AI wrote it. Read one with workspace_lambda_source; how one is written: workspace_lambda_docs.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () =>
      guarded(h, async () => {
        const list = (await import("./lambdas/store")).listLambdas();
        if (!list.length) return h.ok("There are no lambdas.");
        return h.ok(list.map((l) => `${l.manifest.name} (${l.manifest.kind}, ${where(l)})${l.held ? " — SWITCHED OFF (written by the AI, not switched on yet)" : ""}: ${l.manifest.what || l.manifest.label}${lambdaReach(l.manifest).length ? ` · ${lambdaReach(l.manifest).join("; ")}` : ""}`).join("\n"));
      }),
  );

  server.registerTool(
    "workspace_lambda_docs",
    {
      title: "How a lambda is written",
      description: "Read this before workspace_save_lambda: a lambda's files and handler, what it can reach, its manifest, how flows and views use it.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => guarded(h, async () => h.ok(LAMBDA_DOCS)),
  );

  server.registerTool(
    "workspace_lambda_source",
    {
      title: "A lambda's manifest and code",
      description: "A lambda whole: its manifest (lambda.json), every file, and its earlier states (id, when, by whom). With version (an id from that list): that earlier state instead. Read it before you change it.",
      inputSchema: z.object({ name: z.string(), version: z.number().int().positive().optional() }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ name, version }) =>
      guarded(h, async () => {
        const store = await import("./lambdas/store");
        const show = (manifest: LambdaManifest, files: Record<string, string>) => `lambda.json:\n${JSON.stringify(manifest, null, 2)}\n\n${Object.entries(files).map(([f, code]) => `--- ${f} ---\n${code}`).join("\n\n")}`;
        if (version) {
          const v = store.lambdaVersion(version);
          if (!v || v.name !== name.trim().toLowerCase()) return h.fail(`“${name}” has no version ${version} — workspace_lambda_source without version lists them.`);
          return h.ok(`${v.name} as it was on ${v.at.slice(0, 16).replace("T", " ")}:\n\n${show(v.manifest, v.files)}`);
        }
        const l = store.getLambda(name.trim().toLowerCase());
        if (!l) return h.fail(`There is no lambda “${name}” — see workspace_lambdas.`);
        const versions = store.lambdaVersions(l.manifest.name);
        return h.ok(`${l.manifest.name} (${where(l)})${l.held ? " — switched off: the AI wrote it, the user hasn't switched it on" : ""}\n\n${show(l.manifest, l.files)}${versions.length ? `\n\nEarlier states (newest first): ${versions.map((v) => `${v.id} (${v.at.slice(0, 16).replace("T", " ")}, ${v.by || "you"})`).join(", ")}` : ""}`);
      }),
  );

  server.registerTool(
    "workspace_save_lambda",
    {
      title: "Write or change a lambda",
      description:
        "Saves a lambda — a new one, or a change of one that is there (send every file: what you leave out is gone; a plugin's lambda changed is kept beside the plugin's own). Read workspace_lambda_docs first. The code must parse and index.mjs must export handler, or nothing is saved. What was there before is kept as a version (workspace_restore_lambda). It is saved SWITCHED OFF: nothing runs it until the user switches it on — tell them what it does and what it may reach.",
      inputSchema: z.object({
        manifest: z.record(z.string(), z.unknown()),
        files: z.record(z.string(), z.string().max(400000)),
        change: z.enum(["fix", "optimize", "refactor", "new"]).optional().describe("What the change is — it goes red first (workspace_repro_test): a fix has a failing test, an optimization a target test (maxMs, maxCalls) that fails now, a refactor tests that pass now (mode green), a new one its test saved before it exists. Left out: Zeff takes it from the tests."),
        breaks: z.array(z.string()).optional().describe('Parts built on it that this change is meant to break: "flow:name", "lambda:name", "plugin:id". Zeff keeps the change and offers to adapt each; any other break puts the change back.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ manifest, files, change, breaks }) =>
      guarded(h, async () => {
        const { normalizeFiles, normalizeManifest } = await import("./lambdas/types");
        const m = normalizeManifest(manifest);
        if (m.kind === "driver") return h.fail("A driver runs outside the sandbox with the account's browser — the AI doesn't write one here. Write a function, or ask the user to make the driver in the Studio.");
        const clean = normalizeFiles(files);
        const bad = await syntaxProblem(clean);
        if (bad) return h.fail(`Not saved — ${bad}`);
        const store = await import("./lambdas/store");
        const had = store.getLambda(m.name);
        // Strict TDD for everything the assistant writes (rsi/change.ts): the test first, the change, the chain still green.
        const { guardedChange } = await import("@/rsi/change");
        const { runTestsOf } = await import("@/rsi/tests");
        const part = { kind: "lambda" as const, name: m.name };
        const kind = change ?? (!had ? "new" : (await runTestsOf(part)).some((r) => !r.outcome.ok) ? "fix" : "refactor");
        let saved: ReturnType<typeof store.saveLambda> | null = null;
        const gate = await guardedChange({
          part,
          kind,
          breaks,
          apply: () => void (saved = store.saveLambda({ manifest: m, files: clean }, { by: "ai" })),
          revert: () => (had ? void store.saveLambda({ manifest: had.manifest, files: had.files }, { by: had.held ? "ai" : "you" }) : store.deleteLambda(m.name, { by: "ai" })),
        });
        if (!gate.ok) return h.fail(`Not saved — ${gate.why}`);
        const l = saved!;
        const reach = lambdaReach(l.manifest);
        const { withEmbeds } = await import("./chat-embed");
        return withEmbeds(
          h.ok(`Saved the lambda “${l.manifest.name}” (${had ? "changed — what it was is kept as a version" : "new"}). Its ${gate.green} test(s) pass; ${gate.dependents} part(s) built on it checked${gate.unverified.length ? ` (no tests to check: ${gate.unverified.join(", ")} — save some)` : ""}${gate.expected.length ? `; declared breaks kept, adapting offered: ${gate.expected.join(", ")}` : ""}. It is SWITCHED OFF until the user switches it on (Studio → Functions, or the card under your answer). It may reach: ${reach.length ? reach.join("; ") : "nothing but its own files"}.`),
          [{ kind: "lambda", href: "/studio", name: l.manifest.name, label: l.manifest.label, what: l.manifest.what, reach, isNew: !had }],
        );
      }),
  );

  server.registerTool(
    "workspace_restore_lambda",
    {
      title: "Bring a lambda's earlier state back",
      description: "Puts an earlier state of a lambda back (workspace_lambda_source lists them); what it is now is kept as a version in turn. Like every change of yours it is switched off until the user switches it on.",
      inputSchema: z.object({ name: z.string(), version: z.number().int().positive() }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ name, version }) =>
      guarded(h, async () => {
        const store = await import("./lambdas/store");
        const v = store.lambdaVersion(version);
        if (!v || v.name !== name.trim().toLowerCase()) return h.fail(`“${name}” has no version ${version}.`);
        store.restoreLambdaVersion(version, { by: "ai" });
        return h.ok(`“${v.name}” is back as it was on ${v.at.slice(0, 16).replace("T", " ")} — switched off until the user switches it on.`);
      }),
  );
}
