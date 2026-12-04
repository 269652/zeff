import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * What a run is told without having to find it out: the folders' state, what is installed, the scripts, what earlier runs on the
 * ticket checked — and a team's checker gets a short task of its own instead of the ticket's whole todo list.
 */
setupTempData();

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

/** A stand-in for the Claude CLI: answers the first message with one check reported (a live session keeps its input open). */
const FAKE_CLI = [
  "let answered = false;",
  "process.stdin.on('data', () => {",
  "  if (answered) return;",
  "  answered = true;",
  "  const out = { outcome: 'done', summary: 'ok', entry: 'ok', completedTodos: [], followUps: [], checks: ['npm test: bestanden, 3/3'] };",
  "  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: out, result: JSON.stringify(out), session_id: 's', num_turns: 1, total_cost_usd: 0 }));",
  "  setTimeout(() => process.exit(0), 300);",
  "});",
].join("\n");

async function waitDone(id: number) {
  const { getRun } = await import("@/lib/work/store");
  for (let i = 0; i < 300; i++) {
    const r = getRun(id)!;
    if (r.status !== "queued" && r.status !== "running") return r;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.fail("run didn't finish");
}

test("the commands of a worker's log: what builds and tests, from Copilot's lines and Claude's calls — not looking around, not failures, nothing secret", async () => {
  const { commandsIn } = await import("@/lib/work/known");
  const log = [
    "[Zeff] Mode: Autopilot",
    "",
    "▸ git status --short; npm --prefix packages/app test -- a.test.ts",
    "",
    "▸ ddev exec vendor/bin/typo3 cache:flush; ddev exec cat composer.json; ddev exec php -v; ddev exec 'test -x vendor/bin/phpunit'",
    "",
    "▸ npm run broken",
    "✗ failed",
    "",
    "▸ npm login --token=abc123",
    "",
    "PHPUnit meldet eine Deprecation.",
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "composer test 2>&1 | tail -5" } }] } }),
  ].join("\n");
  assert.deepEqual(commandsIn(log).sort(), ["composer test", "ddev exec vendor/bin/typo3 cache:flush", "npm --prefix packages/app test -- a.test.ts"]);
});

test("a checker is told what Zeff knows: the folders, what is installed, the scripts, earlier checks — and no other todos", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-known-"));
  const cli = path.join(base, "fake-claude.js");
  fs.writeFileSync(cli, FAKE_CLI);
  process.env.CLAUDE_CLI = cli;
  delete process.env.ZEFF_WORK_HOST;
  const repo = path.join(base, "app");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  fs.writeFileSync(path.join(repo, ".gitignore"), "node_modules\n");
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ scripts: { "test:watch": "x --watch", build: "tsc", test: "node --test" } }));
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  fs.mkdirSync(path.join(repo, "node_modules"));
  const wt = path.join(base, "wt");
  git(repo, "worktree", "add", "-q", "-b", "feature/ABC-9-tabs", wt);
  fs.writeFileSync(path.join(wt, "tabs.js"), "1");
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "add tabs");
  try {
    const { setInstalled } = await import("@/plugins/state");
    for (const p of ["work", "llm", "claude-cli"] as const) setInstalled(p, true);
    const { updateClaudeSessionSettings } = await import("@/lib/work/store");
    updateClaudeSessionSettings({ live: false });
    const { addSessionTodo, addManualTodo } = await import("@/lib/todos/store");
    const { dispatchTodo } = await import("@/lib/work/runner");
    addManualTodo({ ticket: "ABC-9", text: "Write the release notes" });

    // The implementer: its report says what it checked.
    const first = addSessionTodo({ ticket: "ABC-9", text: "Build the tabs" });
    const impl = await waitDone(dispatchTodo(first.id, { instruction: "build", repoPath: wt, workspace: "checkout" }).id);
    assert.equal(impl.status, "done", impl.error ?? "");
    assert.match(impl.prompt, /Weitere offene Todos zu diesem Ticket[\s\S]*release notes/, "a worker that builds still sees the ticket's todos");
    assert.match(impl.prompt, /einem Git-Worktree: nicht committen/, "a worktree isn't called your checkout");

    // The checker. (Its prompt is kept before its CLI starts: how the stand-in's session ends doesn't matter here.)
    const second = addSessionTodo({ ticket: "ABC-9", text: "QA: the tabs" });
    const qa = await waitDone(dispatchTodo(second.id, { instruction: "check", repoPath: wt, workspace: "checkout", session: { readOnly: true, setup: true } }).id);
    assert.match(qa.prompt, /## Was Zeff schon weiß/, qa.error ?? "");
    assert.match(qa.prompt, /Dein Ordner `[^`]*wt`: Branch `feature\/ABC-9-tabs`, HEAD `[0-9a-f]+` „add tabs“; sauber/);
    assert.match(qa.prompt, /Haupt-Checkout `[^`]*app`: Branch `main`, HEAD `[0-9a-f]+` „init“; sauber/);
    assert.match(qa.prompt, /Gegenüber `main`: 1 Commit\(s\), 1 Datei\(en\)/);
    assert.match(qa.prompt, /`package\.json`: node_modules hier fehlt, im Haupt-Checkout vorhanden\. Skripte: `test` = `node --test`, `build` = `tsc`$/m);
    assert.match(qa.prompt, new RegExp(`\\*\\*W-${impl.id}\\*\\* · Build the tabs · begann auf \`[0-9a-f]{8}\`\\n- npm test: bestanden, 3/3`));
    assert.match(qa.prompt, new RegExp(`todo_clock_start \\{ todo: "T-${second.id}", agent: "W-${qa.id}" \\}`), "the calls, ready to make");
    assert.doesNotMatch(qa.prompt, /Weitere offene Todos|Todos dieser Session|release notes/);
  } finally {
    delete process.env.CLAUDE_CLI;
  }
});
