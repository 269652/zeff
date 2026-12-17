import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A worker should not spend its round finding out again how the tests run here, nor reading the whole job again for one instruction:
 * the test recipe a run reported is kept for the repo and told to the next; a round from the job's chat gets that instruction first and the
 * job in a few lines.
 */
setupTempData();

test("the test recipe a run reports is kept for its repo — a worktree's repo is the main one; no recipe, nothing kept", async () => {
  const { keepRecipe, recipeFor } = await import("@/lib/work/known");
  const summary = ["Hover umgesetzt.", "", "## Testrezept", "- `docker run --rm -e TYPO3_PATH_ROOT=/var/www/html/public ... phpunit -c Build/phpunit/UnitTests.xml` — Unit-Tests", "- `npm --prefix packages/shop-core/Build run lint` — Lint", "", "## Ort", "Branch feature/SHOP-567-x"].join("\n");
  assert.equal(keepRecipe("C:/Coding/SHOP/.zeff-worktrees/shop-relaunch-w247", 247, summary), true);
  const r = recipeFor("C:/Coding/SHOP/shop-relaunch");
  assert.ok(r, "the worktree's main repo has it");
  assert.match(r!.text, /phpunit -c Build\/phpunit\/UnitTests\.xml[\s\S]*run lint/);
  assert.doesNotMatch(r!.text, /Branch feature/, "only its own section");
  assert.equal(r!.runId, 247);
  assert.equal(keepRecipe("C:/Coding/SHOP/shop-relaunch", 248, "Nichts getestet."), false);
  assert.equal(keepRecipe("C:/Coding/SHOP/shop-relaunch", 249, "## Testrezept\n- `curl -H 'Authorization: Bearer x'`"), false, "nothing with a secret in it");
  assert.equal(recipeFor("C:/Coding/SHOP/shop-relaunch")!.runId, 247, "the good one stays");
});

test("the environment a checker built is kept for its repo apart from the test recipe — nothing with a secret in it", async () => {
  const { keepRecipe, envRecipeFor, recipeFor } = await import("@/lib/work/known");
  const repo = "C:/Coding/SHOP2/shop-two";
  const summary = ["FREIGEGEBEN — alles geprüft.", "", "## Umgebungsrezept", "- `ddev start` — Umgebung", "- `ddev mysql < qa-pages.sql` — Seiten mit den IDs der Site-Konfiguration", "- Index: `php qa-index.php` — 7 Meldungen", "- offen: https://qa.example.test:33001/meldungen", "", "## Sonstiges", "nicht Teil des Rezepts"].join("\n");
  assert.equal(keepRecipe("C:/Coding/SHOP2/.zeff-worktrees/shop-two-review-gitlab-9", 300, summary), true);
  const env = envRecipeFor(repo);
  assert.match(env!.text, /ddev start[\s\S]*qa-index\.php[\s\S]*qa\.example\.test/);
  assert.doesNotMatch(env!.text, /nicht Teil des Rezepts/, "only its own section");
  assert.equal(recipeFor(repo), null, "the test recipe is another page");
  assert.equal(keepRecipe(repo, 301, "## Umgebungsrezept\n- `curl -H 'Authorization: Bearer x'`"), false, "nothing with a secret in it");
  assert.equal(envRecipeFor(repo)!.runId, 300, "the good one stays");
});

test("a recipe kept under a review's own folder (before it counted as its repo's) is found for the repo", async () => {
  const { recipeFor } = await import("@/lib/work/known");
  const { getSqlite } = await import("@/db");
  const db = getSqlite();
  db.exec("create table if not exists work_test_recipes (repo text primary key, text text not null, run_id integer, at text not null)");
  const old = path.resolve("C:/Coding/SHOP3/.zeff-worktrees/shop-three-review-gitlab-4");
  db.prepare("insert into work_test_recipes (repo, text, run_id, at) values (?, ?, ?, ?)").run(process.platform === "win32" ? old.toLowerCase() : old, "- `npm test` — Tests", 77, "2026-12-01T10:00:00.000Z");
  assert.equal(recipeFor("C:/Coding/SHOP3/shop-three")?.runId, 77);
  assert.equal(recipeFor("C:/Coding/SHOP3/.zeff-worktrees/shop-three-w9")?.runId, 77, "and for another worktree of it");
});

test("what Zeff knows about a review's folder: the environments running for it (with their address), a project name shared with the main checkout, what the main checkout has that git doesn't", async () => {
  const known = await import("@/lib/work/known");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-known-"));
  const main = path.join(root, "shop-four");
  fs.mkdirSync(path.join(main, ".ddev"), { recursive: true });
  fs.writeFileSync(path.join(main, ".ddev", "config.yaml"), "name: shop-four\ntype: typo3\n");
  fs.writeFileSync(path.join(main, ".gitignore"), ".local.resources/\n");
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  sh(main, "init", "-q", "-b", "main");
  sh(main, "-c", "user.email=t@example.test", "-c", "user.name=T", "add", ".");
  sh(main, "-c", "user.email=t@example.test", "-c", "user.name=T", "commit", "-qm", "start");
  fs.mkdirSync(path.join(main, ".local.resources"));
  fs.writeFileSync(path.join(main, ".local.resources", "dump.sql.gz"), "");
  const review = path.join(root, ".zeff-worktrees", "shop-four-review-gitlab-5");
  sh(main, "worktree", "add", "-q", "--detach", review, "HEAD");
  const was = known.ddevProbe.list;
  known.ddevProbe.list = async () => `{"level":"info","msg":"…","raw":[{"name":"shop-four","status":"running","status_desc":"running","approot":${JSON.stringify(main)},"primary_url":"https://shop-four.example.test:33001"},{"name":"elsewhere","status":"running","approot":${JSON.stringify(path.join(root, "other"))},"primary_url":"https://elsewhere.example.test"}]}`;
  try {
    const text = await known.knownAbout({ cwd: review, repo: review, ticket: "ABC-1", runId: 99999 });
    assert.match(text, /DDEV-Projekt „shop-four“ \(der Haupt-Checkout\): running — https:\/\/shop-four\.example\.test:33001/);
    assert.doesNotMatch(text, /elsewhere/, "only this repo's");
    assert.match(text, /heißt als DDEV-Projekt wie der Haupt-Checkout/, "the name both share");
    assert.match(text, /nicht im Git[\s\S]*`\.local\.resources\/` \(`dump\.sql\.gz`\)/);
    // its own name (a local file git doesn't track): no clash
    fs.writeFileSync(path.join(review, ".ddev", "config.zzz-qa.yaml"), "name: shop-four-qa\n");
    assert.equal(known.ddevName(review), "shop-four-qa");
    assert.doesNotMatch(await known.knownAbout({ cwd: review, repo: review, ticket: "ABC-1", runId: 99999 }), /heißt als DDEV-Projekt wie/);

    // DDEV slow (it asks docker about every project): the start waits 3 s at most, says so — and the answer, once it comes, is kept
    let asked = 0;
    let answer: (s: string) => void = () => {};
    const listed = await known.ddevProbe.list();
    known.ddevProbe.list = () => (asked++, new Promise<string>((r) => (answer = r)));
    const t0 = Date.now();
    const slow = await known.knownAbout({ cwd: review, repo: review, ticket: "ABC-1", runId: 99999 });
    assert.ok(Date.now() - t0 < 6000, "not waiting for DDEV's whole answer");
    assert.match(slow, /DDEV hat noch nicht geantwortet/);
    answer(listed);
    await new Promise((r) => setTimeout(r, 10));
    const kept = await known.knownAbout({ cwd: review, repo: review, ticket: "ABC-1", runId: 99999 });
    assert.match(kept, /DDEV-Projekt „shop-four“/);
    known.ddevWarm();
    assert.equal(asked, 1, "kept for a minute: asked once");
  } finally {
    known.ddevProbe.list = was;
  }
});

test("a round from the job's chat: its instruction first, the job in a few lines — no plan, no earlier reports on the page", async () => {
  const j = await import("@/plugins/workspace/jobs");
  const w = await import("@/plugins/workspace/store");
  const dbId = j.createJobsDatabase(null, "Schlank");
  const id = j.addJob(dbId, { title: "Tab-Akkordeon Liste", instruction: "Baue die Tabs nach Figma." });
  w.setCell(id, j.JOB.result, "Tabs gebaut, Storybook grün.");
  const said = "### Anweisung des Nutzers aus dem Chat — nur diese\nStell das Rendering auf GSB11-Fluid um.";
  const lean = await j.leanJobInstruction(id, said);
  assert.ok(lean.startsWith(said), "the instruction comes first");
  assert.match(lean, /Tab-Akkordeon Liste/);
  assert.match(lean, /Tabs gebaut, Storybook grün/, "the last round's result, as material");
  assert.match(lean, /Prüf gezielt/, "checked with what touches the change");
  assert.match(lean, /workspace_update_row \(row: \d+\)/);
  assert.doesNotMatch(lean, /Freigegebener Plan/, "the plan the first round worked through isn't told again");
  assert.doesNotMatch(lean, /arbeite alle offenen ab/, "not the whole todo list");
  assert.ok(lean.length < (await j.jobInstruction(id)).length + said.length, "shorter than the whole job");
});

test("a round leaves the next what it changed, what ran and what failed", async () => {
  const { handoverOf } = await import("@/plugins/workspace/worker-activity");
  const h = handoverOf([
    { kind: "file", verb: "Read", target: "a.php" },
    { kind: "file", verb: "Read", target: "b.php" },
    { kind: "file", verb: "Edit", target: "b.php" },
    { kind: "shell", code: "npm run lint" },
    { kind: "shell", code: "phpunit", failed: true },
  ]);
  assert.match(h, /Geändert:\n- b\.php/);
  assert.match(h, /Angesehen[^\n]*\n- a\.php\n\n/, "a changed file isn't listed twice");
  assert.match(h, /liefen:\n- npm run lint/);
  assert.match(h, /Fehlgeschlagen[^\n]*\n- phpunit/);
});

test("an instruction while the implementer works goes into its session — no round queued behind it", async () => {
  const j = await import("@/plugins/workspace/jobs");
  const w = await import("@/plugins/workspace/store");
  const { sendJobChat } = await import("@/plugins/workspace/job-chat");
  const dbId = j.createJobsDatabase(null, "Steuern");
  const id = j.addJob(dbId, { title: "Liste umbauen" });
  w.setCell(id, j.JOB.run, "W-7");
  const told: string[] = [];
  let dispatched = 0;
  const deps = {
    addTodo: () => ({ id: 1 }),
    dispatch: () => ({ id: 100 + ++dispatched }),
    run: () => ({ status: "running", todoId: 1, summary: null, error: null, result: null }),
    closeTodo: () => {},
    message: async (_run: number, text: string) => void told.push(text),
  };
  await sendJobChat(id, { text: "Nimm Fluid.", mode: "work" }, deps);
  assert.equal(dispatched, 0);
  assert.match(told[0], /Nimm Fluid\./);
});

test("a model of the AI you had before doesn't go to the one you have now", async () => {
  const { modelFits } = await import("@/lib/ai/shared");
  assert.equal(modelFits("claude", "mai-code-2"), false);
  assert.equal(modelFits("claude", "claude-sonnet-4.5"), false, "Copilot's dotted name isn't the Claude CLI's");
  for (const m of ["", "opus", "claude-opus-5-5", "claude-opus-5-5[1m]"]) assert.equal(modelFits("claude", m), true, m);
  assert.equal(modelFits("copilot", "opus"), false);
  assert.equal(modelFits("copilot", "mai-code-2"), true);
});

test("a Claude model named Copilot's way still holds after switching to the Claude CLI", async () => {
  const { modelFor } = await import("@/lib/ai/shared");
  assert.equal(modelFor("claude", "claude-sonnet-5.5"), "sonnet");
  assert.equal(modelFor("claude", "opus"), "opus");
  assert.equal(modelFor("copilot", "claude-sonnet-5.5"), "claude-sonnet-5.5");
});

test("a Claude worker's log is read as steps too", async () => {
  const { parseActivity } = await import("@/plugins/workspace/worker-activity");
  const line = (o: unknown) => JSON.stringify(o);
  const steps = parseActivity(
    [
      "",
      line({ type: "assistant", message: { content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "npm test" } }] } }),
      line({ type: "system", subtype: "thinking_tokens" }),
      line({ type: "assistant", message: { content: [{ type: "tool_use", id: "b", name: "Read", input: { file_path: "a.php" } }] } }),
      line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a", is_error: true }] } }),
      line({ type: "assistant", message: { content: [{ type: "text", text: "Der Test schlägt fehl." }] } }),
      line({ type: "assistant", message: { content: [{ type: "tool_use", id: "c", name: "ToolSearch", input: {} }] } }),
    ].join("\n"),
  );
  assert.deepEqual(steps, [
    { kind: "shell", code: "npm test", failed: true },
    { kind: "file", verb: "Read", target: "a.php" },
    { kind: "said", text: "Der Test schlägt fehl." },
  ]);
});

test("a reply given to what the worker said is kept in the job's chat under its words", async () => {
  const j = await import("@/plugins/workspace/jobs");
  const { recordFeedback, jobChat } = await import("@/plugins/workspace/job-chat");
  const dbId = j.createJobsDatabase(null, "Antwort");
  const id = j.addJob(dbId, { title: "Rückfrage" });
  recordFeedback(id, 9, "Soll ich die Tabs ändern?\nOder nur den Abstand?", "Nur den Abstand.", 3);
  const deps = { addTodo: () => ({ id: 1 }), dispatch: () => ({ id: 1 }), run: () => ({ status: "done", todoId: 3, summary: null, error: null, result: null }), closeTodo: () => {} };
  const chat = await jobChat(id, deps as never);
  assert.equal(chat.length, 1);
  assert.equal(chat[0].text, "Nur den Abstand.");
  assert.equal(chat[0].feedback, "Soll ich die Tabs ändern?\nOder nur den Abstand?");
  assert.equal(chat[0].status, "done");
});

test("a worker's last words are a question when they ask one — else they are its report", async () => {
  const { endsOnQuestion } = await import("@/plugins/workspace/jobs");
  assert.equal(endsOnQuestion("Implementiert und committet. Nicht gepusht — wenn du Push meinst, sag es und ich mache es."), false);
  assert.equal(endsOnQuestion("Fertig. Soll ich die Überschriften-Ebene auch für Tabs einbauen?"), true);
  assert.equal(endsOnQuestion("Welche Variante?\n▸ Nur den Abstand\n▸ Beides"), true);
});
