/**
 * Demo data for the ticket workbench's screenshot (docs/screenshots/ticket-workbench.png): a made-up ticket in the Testing
 * stage of an agent board — its change merged, main's pipeline running — with its comments, runs, history and booked time.
 * For a test server's database only (e2e/ticket-demo.mjs runs it).
 */
import fs from "node:fs";
import path from "node:path";

const dbPath = process.env.DATABASE_PATH;
if (!dbPath || !process.env.ZEFF_TEST_SERVER) throw new Error("Only for a test server's database (DATABASE_PATH + ZEFF_TEST_SERVER).");
const dir = path.dirname(dbPath);

const KEY = "SHOP-567";
const ME = "Alex Berger";
const JIRA = "https://jira.example.com/browse/";
const GITLAB = "https://gitlab.example.com/acme/webshop";
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const { setInstalled } = await import("@/plugins/state");
for (const id of ["workspace", "jira", "work", "todos", "llm", "claude-cli", "gitlab"] as const) setInstalled(id, true);

const { getSqlite } = await import("@/db");
const w = await import("@/plugins/workspace/store");
const j = await import("@/plugins/workspace/jobs");
const { sendRow } = await import("@/plugins/workspace/links");
const { newProperty, newView } = await import("@/plugins/workspace/model");
const { logEvent } = await import("@/plugins/workspace/activity");
const sql = getSqlite();

const insert = (table: string, v: Record<string, unknown>) => {
  const keys = Object.keys(v);
  return Number(sql.prepare(`insert into ${table} (${keys.join(",")}) values (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => v[k])).lastInsertRowid);
};

// ---- the code project, with the tool its tickets need
const repoDir = path.join(dir, "webshop");
fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
fs.writeFileSync(path.join(repoDir, ".git", "HEAD"), "ref: refs/heads/main\n");
fs.writeFileSync(path.join(repoDir, ".mcp.json"), JSON.stringify({ mcpServers: { figma: { type: "http", url: "https://mcp.figma.com/mcp" } } }));
const { saveRepo } = await import("@/lib/repos");
const repo = saveRepo({ name: "webshop", path: repoDir, gitlabProject: "acme/webshop", boards: [], tickets: [KEY], instructions: "", delivery: "mr" });
(await import("@/plugins/work/mcp-tools")).setMcpNeed(repo.id, "figma", {});

// ---- the Jira ticket and its comments
const description = [
  "Die Produktseite zeigt Details als Tabs, auf dem Handy als Akkordeon.",
  "",
  "## Akzeptanzkriterien",
  "- Ab 768 px Breite erscheinen die Inhalte als Tabs",
  "- Darunter als Akkordeon, ein Abschnitt ist offen",
  "- Tastaturbedienung mit Pfeiltasten und Enter",
].join("\n");
const ticket = (key: string, summary: string, assignee: string, mine: number, status = "Testing", body: string | null = null) =>
  insert("jira_tickets", { key, summary, description: body, status, status_category: "inprogress", issue_type: "Story", priority: "Schwerwiegend", assignee, url: `${JIRA}${key}`, mine, opened_at: ago(12_000), updated_at: ago(5), synced_at: ago(2) });
ticket(KEY, "Tab-Akkordeon Liste", ME, 1, "Testing", description);
ticket("SHOP-540", "Warenkorb-Hinweis", "Jana Vogt", 0);
ticket("SHOP-551", "Filter merken", "Tom Krüger", 0);
insert("jira_comments", { id: "demo-1", ticket: KEY, author: "Jana Vogt", at: ago(4300), body: "Bitte auch auf dem iPad quer prüfen." });
insert("jira_comments", { id: "demo-2", ticket: KEY, author: "Tom Krüger", at: ago(1500), body: "Design in Figma ist aktualisiert: https://www.figma.com/design/demo/Webshop" });
insert("sync_state", { key: "jira", last_at: ago(1), last_ok: 1, last_message: "3 tickets" });

// ---- the Jira board's row, sent to the agents
const sprint = newProperty("Sprint", "text");
const status = newProperty("Status", "text");
const keyProp = { ...newProperty("Key", "text"), id: "ticketkey" };
const board = w.createPage({ kind: "database", title: "Mein Sprint", icon: "🎯", schema: { titleName: "Ticket", properties: [keyProp, status, sprint], views: [newView("Tabelle", "table")] } });
const source = w.addRow(board, { title: "Tab-Akkordeon Liste", cells: { ticketkey: KEY, [status.id]: "In Arbeit", [sprint.id]: "Herbst-Sprint" } });
w.setCell(source, status.id, "Testing");

const jobsDb = j.createJobsDatabase(null);
w.updateSchema(jobsDb, {
  ...w.getDatabase(jobsDb)!.schema,
  agents: {
    parallel: 1,
    perDay: 20,
    jira: { "In Arbeit": "In Arbeit", Testing: "Testing" },
    after: [
      {
        id: "testing",
        name: "Testing",
        steps: [
          { id: "deploy", kind: "reachable", name: "Auf Test deployt", url: "https://test.shop.example.com/" },
          { id: "check", kind: "agent", name: "Auf Test prüfen", instruction: "Prüf die Akzeptanzkriterien auf dem Testsystem." },
          { id: "howto", kind: "jira-draft", name: "Testanleitung in Jira" },
          { id: "hand", kind: "handoff", name: "An Kollegen weitergeben" },
          { id: "feedback", kind: "feedback", name: "Auf Rückmeldung warten" },
        ],
      },
      { id: "abnahme", name: "Abnahme", steps: [{ id: "ok", kind: "manual", name: "Abgenommen" }] },
    ],
  },
});
j.ensureJobStates(jobsDb);
const job = sendRow(source, jobsDb).row;

// ---- the agents' work: a todo, its runs, the time booked
const todo = (text: string) => insert("todos", { ticket: KEY, text, status: "done" });
const run = (text: string, v: { from: number; mins: number; summary: string; git?: string }) =>
  insert("work_runs", {
    ticket: KEY, todo_id: todo(text), mode: "code", provider: "claude", status: "done", repo: repoDir, cwd: repoDir, branch: "feature/SHOP-567-tabs", prompt: text,
    summary: v.summary, git_summary: v.git ?? null, queued_at: ago(v.from), started_at: ago(v.from), finished_at: ago(v.from - v.mins), duration_ms: v.mins * 60_000,
  });
const impl = run("Tabs und Akkordeon umsetzen", { from: 2900, mins: 42, summary: "Tabs ab 768 px, darunter Akkordeon; Tastaturbedienung ergänzt, Tests grün.", git: " src/components/Tabs.tsx | 118 ++++++++++\n src/components/Accordion.tsx | 64 ++++++\n src/styles/tabs.css | 31 +++" });
run("Code Review: Tabs", { from: 2800, mins: 11, summary: "Eine Änderung nötig: Fokus bleibt beim Wechsel nicht am Tab." });
run("Review-Anmerkungen einarbeiten", { from: 1400, mins: 17, summary: "Fokus bleibt am gewählten Tab.", git: " src/components/Tabs.tsx | 9 +++--" });
for (const [from, minutes, note] of [[2860, 390, "Umsetzung Tabs"], [1380, 240, "Akkordeon und Tastatur"], [300, 180, "Review und Screenshots"]] as const)
  insert("todo_time", { todo_id: 0, ticket: KEY, minutes, note, reported_by: "Claude", at: ago(from), created_at: ago(from) });

// ---- where the job stands: Testing, its change merged, main's pipeline running
const jobRow = (id: string, stage: string, status: string, n: number) => ({ id: n, name: id, stage, status, url: `${GITLAB}/-/jobs/${n}`, allowFailure: false });
const jobsList = [
  jobRow("setup", ".pre", "success", 1), jobRow("cache", ".pre", "success", 2), jobRow("install", "prepare", "success", 3),
  jobRow("schema", "validate", "success", 4), { ...jobRow("audit", "validate", "failed", 5), allowFailure: true },
  jobRow("eslint", "lint", "success", 6), jobRow("stylelint", "lint", "success", 7), jobRow("types", "lint", "success", 8),
  jobRow("unit", "test", "success", 9), jobRow("assets", "build", "running", 10), jobRow("image", "build", "success", 11), jobRow("deploy-test", "release", "created", 12),
];
const deploy = {
  host: "gitlab", project: "acme/webshop", main: "main",
  mr: { iid: 285, url: `${GITLAB}/-/merge_requests/285`, title: "SHOP-567: Tabs und Akkordeon für die Produktdetails", state: "merged" },
  pipeline: { id: 901, status: "running", ref: "main", url: `${GITLAB}/-/pipelines/901`, jobs: jobsList },
};
w.setCell(job, j.JOB.run, `W-${impl}`);
// (coming into the column starts its check: let that finish before the picture's state is put over it)
j.setState(job, "Testing");
await new Promise((r) => setTimeout(r, 8000));
w.setCell(job, j.JOB.result, "Tabs ab 768 px, darunter Akkordeon. Tastaturbedienung mit Pfeiltasten und Enter, Tests grün.");
// (the todos' history where their runs were, not all at this minute)
for (const [i, from] of [2900, 2800, 1400].entries()) sql.prepare("update todo_events set at = ? where todo_id = (select id from todos where ticket = ? order by id limit 1 offset ?)").run(ago(from), KEY, i);
logEvent(job, "🤖 Code Review asks for changes: focus is lost when the tab changes");
logEvent(job, "🤖 Code Review approved");
logEvent(job, "🤖 Testing: Auf Test prüfen — retry (by you)");
logEvent(job, `🤖 Testing: Auf Test deployt — !285 merged (by you) ${GITLAB}/-/merge_requests/285`);

// (its time lies ahead: the check isn't run again, so no code host is asked and the picture stays as it is)
w.setCell(job, j.JOB.steps, JSON.stringify({ "testing.deploy": { s: "waiting", note: "!285 is merged — main's pipeline runs (10/12 jobs done).", deploy, at: new Date(Date.now() + 86_400_000).toISOString() } }));
fs.writeFileSync(path.join(dir, "ticket-demo.json"), JSON.stringify({ job, jobsDb }));
console.log(`seeded: ticket demo (job row ${job})`);
process.exit(0);
