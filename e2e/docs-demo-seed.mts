/**
 * Made-up data for the docs' screenshots (docs/extensions/img): the in-app demo (lib/demo.ts) plus what it leaves empty —
 * tickets, merge requests, chats, hours, cases, debts, documents, news, a journal, code runs. For a test server's database
 * only (e2e/docs-shots.mjs runs it). Each block stands for itself: one that fails is reported and the rest still seeds.
 */
import fs from "node:fs";
import path from "node:path";

const dbPath = process.env.DATABASE_PATH;
if (!dbPath || !process.env.ZEFF_TEST_SERVER) throw new Error("Only for a test server's database (DATABASE_PATH + ZEFF_TEST_SERVER).");
const dir = path.dirname(dbPath);

const ME = "Alex Berger";
const JIRA = "https://jira.example.com/browse/";
const GITLAB = "https://gitlab.example.com/acme/webshop";
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const pad = (n: number) => String(n).padStart(2, "0");
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const weekday = (offset: number) => new Date(`${day(offset)}T12:00`).getDay();

const out: Record<string, unknown> = {};
const failed: string[] = [];
const block = async (name: string, fn: () => unknown) => {
  try {
    await fn();
  } catch (e) {
    failed.push(`${name}: ${e instanceof Error ? (e.stack ?? e.message).split("\n").slice(0, 4).join(" | ") : String(e)}`);
  }
};

const { seedDemo } = await import("@/lib/demo");
await seedDemo("en");

const { setInstalled } = await import("@/plugins/state");
await import("@/plugins/contributions");
for (const id of ["jira", "jira-lage", "tickets", "gitlab", "work", "llm", "claude-cli", "teams", "signal", "zeiterfassung", "weekly-report", "monthly-report", "outlook", "outlook-calendar", "documents", "cases", "finances", "revolut", "correlations", "keep", "loops", "entities", "studio"]) {
  await block(`install ${id}`, () => setInstalled(id as never, true));
}

// A mounted time-sheet integration is an employer's own: off, so its names are on no picture.
await block("time-sheet systems off", async () => {
  const { PLUGINS } = await import("@/plugins/catalog");
  for (const p of PLUGINS.filter((p) => p.category === "timesheet")) setInstalled(p.id, false);
});

const { getSqlite } = await import("@/db");
const sql = getSqlite();
const insert = (table: string, v: Record<string, unknown>) => {
  const keys = Object.keys(v);
  return Number(sql.prepare(`insert into ${table} (${keys.join(",")}) values (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => v[k])).lastInsertRowid);
};

// ---- jobs, projects and eight weeks of booked time
const jobs: Record<string, number> = {};
await block("time", () => {
  for (const [number, name, customer] of [["2026-0101", "Webshop relaunch", "Acme"], ["2026-0102", "Maintenance", "Acme"], ["2026-0200", "Internal", "Own company"]]) {
    jobs[number] = insert("jobs", { number, name, customer, active: 1, created_at: ago(200_000) });
  }
  insert("projects", { title: "Webshop relaunch", customer: "Acme", job_id: jobs["2026-0101"], start_date: day(-70), active: 1, created_at: ago(200_000), updated_at: ago(100) });
  const book = (date: string, number: string, hours: number, description: string, type: string, ticket: string | null) =>
    insert("time_entries", { job_id: jobs[number], date, hours, description, type, ticket, reported_by: ME, created_at: ago(500), updated_at: ago(500) });
  const work: [string, string][] = [["SHOP-567", "Tabs and accordion for product details"], ["SHOP-551", "Remember the filters"], ["SHOP-540", "Cart hint"], ["SHOP-533", "Checkout validation"], ["SHOP-529", "Image gallery"]];
  for (let o = -56; o <= 0; o++) {
    const w = weekday(o);
    if (w === 0 || w === 6) continue;
    const a = work[Math.abs(o) % work.length];
    const b = work[Math.abs(o + 2) % work.length];
    book(day(o), "2026-0101", 3.5 + (Math.abs(o) % 3) * 0.5, a[1], "ticket", a[0]);
    if (o === 0) continue;
    book(day(o), w % 2 ? "2026-0102" : "2026-0101", 2.5, b[1], "ticket", b[0]);
    book(day(o), "2026-0200", w === 1 ? 2 : 1, w === 1 ? "Planning and team meeting" : "Daily and mail", "meeting", null);
  }
  insert("entry_suggestions", { date: day(0), hours: 1.5, description: "Keyboard handling for the tabs", ticket: "SHOP-567", job_number: "2026-0101", reported_by: "Claude", status: "open", created_at: ago(60), updated_at: ago(60) });
  insert("entry_suggestions", { date: day(0), hours: 0.75, description: "Review of the filter merge request", ticket: "SHOP-551", job_number: "2026-0101", reported_by: "Claude", status: "open", created_at: ago(40), updated_at: ago(40) });
});

// ---- the meetings Outlook would bring
await block("meetings", async () => {
  const inbox = await import("@/lib/calendar/inbox");
  const monday = -((weekday(0) + 6) % 7);
  const events = [
    [0, "09:30", "10:00", "Daily"], [0, "11:00", "12:00", "Sprint planning"], [1, "09:30", "10:00", "Daily"], [1, "14:00", "15:00", "Design review: product page"],
    [2, "09:30", "10:00", "Daily"], [2, "13:00", "13:45", "Call with Acme"], [3, "09:30", "10:00", "Daily"], [3, "15:00", "16:00", "Retrospective"], [4, "09:30", "10:00", "Daily"],
  ].map(([d, from, to, subject], i) => ({
    id: `m${i}`,
    iCalUId: `m${i}`,
    subject,
    start: { dateTime: `${day(monday + Number(d))}T${from}:00` },
    end: { dateTime: `${day(monday + Number(d))}T${to}:00` },
    organizer: { emailAddress: { name: "Jana Vogt", address: "jana.vogt@example.com" } },
    showAs: "busy",
  }));
  inbox.replaceInboxWeeks([{ weekStartIso: day(monday), events }]);
});

// ---- Jira: a board, its tickets and comments
const TICKETS: [string, string, string, string, string, string, number][] = [
  ["SHOP-567", "Tabs and accordion for product details", "Testing", "inprogress", "Story", ME, 1],
  ["SHOP-572", "Guest checkout fails with an empty company field", "To Do", "todo", "Bug", ME, 1],
  ["SHOP-570", "Wishlist: share by link", "To Do", "todo", "Story", "Tom Krüger", 0],
  ["SHOP-561", "Show delivery time in the cart", "In Progress", "inprogress", "Story", ME, 1],
  ["SHOP-558", "Search suggests sold-out articles", "In Progress", "inprogress", "Bug", "Jana Vogt", 0],
  ["SHOP-551", "Remember the filters", "Review", "inprogress", "Story", "Tom Krüger", 0],
  ["SHOP-540", "Cart hint for free shipping", "Done", "done", "Story", ME, 1],
  ["SHOP-533", "Validate the postcode at checkout", "Done", "done", "Task", "Jana Vogt", 0],
];
await block("jira", () => {
  insert("jira_boards", { id: 1, name: "Webshop", type: "kanban", project_key: "SHOP", job_number: "2026-0101", enabled: 1, member_count: 3, synced_at: ago(3) });
  TICKETS.forEach(([key, summary, status, category, type, assignee, mine], i) =>
    insert("jira_tickets", {
      key, summary, status, status_category: category, issue_type: type, assignee, mine, board_id: 1, active: 1, priority: i === 1 ? "High" : "Medium", url: `${JIRA}${key}`, job_number: "2026-0101",
      description: `${summary}.`, opened_at: ago(30_000 - i * 2000), updated_at: ago(30 + i * 190), responded_at: ago(25_000 - i * 2000), resolved_at: category === "done" ? ago(2000 + i * 100) : null, synced_at: ago(2),
    }),
  );
  insert("jira_comments", { id: "c1", ticket: "SHOP-567", author: "Jana Vogt", at: ago(900), body: "Please check on an iPad in landscape too." });
  insert("jira_comments", { id: "c2", ticket: "SHOP-572", author: "Tom Krüger", at: ago(200), body: "@Alex Berger can you take this one before Friday?" });
  insert("jira_comments", { id: "c3", ticket: "SHOP-561", author: "Jana Vogt", at: ago(1500), body: "Design is in Figma." });
  insert("sync_state", { key: "jira", last_at: ago(2), last_ok: 1, last_message: `${TICKETS.length} tickets` });
});

// ---- the ticket briefing over them (Todos → Tickets)
await block("briefing", async () => {
  const runs = await import("@/lib/runs/store");
  const open = TICKETS.filter((x) => x[3] !== "done" && x[5] === ME);
  const said: Record<string, [string, string, string]> = {
    "SHOP-567": ["check", "In testing: one open question about the iPad.", "Jana Vogt asks for a look in landscape; the merge request is merged."],
    "SHOP-572": ["feedback", "Blocks guest orders and is wanted before Friday.", "Tom Krüger asks you to take it; the branch is there, no merge request yet."],
    "SHOP-561": ["active", "Review comments to answer on the merge request.", "Show the date instead of the number of days, and add a test for orders after 2 pm."],
  };
  const id = runs.startRun("assignee = currentUser() AND resolution = Unresolved", null);
  runs.finishRun(id, {
    status: "ok",
    durationMs: 51_000,
    tickets: open.map(([key, summary, status, category, type, assignee]) => ({
      key, summary, status, statusCategory: category, issueType: type, assignee, url: `${JIRA}${key}`, priority: key === "SHOP-572" ? "High" : "Medium", parent: null, updatedAt: ago(90), comments: 1, analyzed: true,
    })),
    result: {
      lede: "SHOP-572 first: guest orders are blocked. Then the two review comments on SHOP-561; SHOP-567 only needs a check on the iPad.",
      tickets: open.map(([key]) => ({ key, attention: said[key][0] as never, lead: said[key][1], summary: said[key][2], happened: [{ when: day(0), who: "Jana Vogt", what: "commented" }], todos: [] })),
      left: [],
    } as never,
  });
});

// ---- GitLab: merge requests, review comments, branches
await block("gitlab", async () => {
  const gl = await import("@/lib/gitlab/store");
  const item = (v: Record<string, unknown>) => ({ project: "acme/webshop", projectUrl: GITLAB, body: "", author: ME, state: "opened", createdAt: ago(3000), updatedAt: ago(100), branch: null, parent: null, thread: null, resolvedAt: null, ...v });
  const mr = (iid: number, title: string, branch: string, state: string, author: string, mins: number) => item({ key: `mr:acme/webshop!${iid}`, kind: "mr", ref: `!${iid}`, title, branch, state, author, updatedAt: ago(mins), url: `${GITLAB}/-/merge_requests/${iid}` });
  const note = (id: number, iid: number, title: string, author: string, body: string, mins: number, state = "unresolved") =>
    item({ key: `note:${id}`, kind: "comment", ref: `!${iid}`, title, body, author, state, createdAt: ago(mins), updatedAt: ago(mins), parent: `mr:acme/webshop!${iid}`, thread: `t${id}`, url: `${GITLAB}/-/merge_requests/${iid}#note_${id}` });
  const branch = (name: string, mins: number, message: string) => item({ key: `branch:acme/webshop:${name}`, kind: "branch", ref: name, title: message, branch: name, state: null, updatedAt: ago(mins), url: `${GITLAB}/-/tree/${name}` });
  gl.saveGitlabItems([
    mr(285, "SHOP-567: Tabs and accordion for product details", "feature/SHOP-567-tabs", "merged", ME, 120),
    mr(287, "SHOP-561: Delivery time in the cart", "feature/SHOP-561-delivery-time", "opened", ME, 45),
    mr(286, "SHOP-551: Remember the filters", "feature/SHOP-551-filters", "opened", "Tom Krüger", 260),
    note(901, 287, "SHOP-561: Delivery time in the cart", "Jana Vogt", "Can we show the date instead of the number of days?", 50),
    note(902, 287, "SHOP-561: Delivery time in the cart", "Tom Krüger", "Missing a test for orders after 2 pm.", 70),
    note(903, 286, "SHOP-551: Remember the filters", ME, "Filters should reset when the category changes.", 300),
    branch("feature/SHOP-561-delivery-time", 45, "Show the delivery date in the cart"),
    branch("feature/SHOP-572-guest-checkout", 400, "Allow an empty company field"),
  ] as never);
  gl.updateGitlabSettings({ baseUrl: "https://gitlab.example.com", lastSyncAt: ago(4), lastResult: "3 merge requests, 3 comments, 2 branches", lastOk: true } as never);
});

// ---- Teams and Signal
await block("teams", async () => {
  const t = await import("@/lib/teams/store");
  const msg = (i: number, kind: "mention" | "pm", sender: string, place: string, text: string, mins: number, read: boolean) => ({
    key: `t${i}`, kind, mentionType: kind === "mention" ? "person" : null, conversationId: kind === "pm" ? `pm-${sender}` : `ch-${place}`, replyChainId: null, messageId: `m${i}`, place, senderName: sender, senderId: sender,
    sentAt: NOW - mins * 60_000, subject: null, html: `<p>${text}</p>`, text, link: `https://teams.example.com/l/message/${i}`, isRead: read,
  });
  t.saveTeamsMessages([
    msg(1, "mention", "Jana Vogt", "Webshop › Development", "@Alex Berger SHOP-572 blocks guest orders, can you look today?", 25, false),
    msg(2, "pm", "Tom Krüger", "Chat with Tom Krüger", "Got ten minutes for the review of SHOP-561?", 55, false),
    msg(3, "mention", "Tom Krüger", "Webshop › Releases", "@Alex Berger the release is planned for Thursday, 10:00.", 300, true),
    msg(4, "pm", "Jana Vogt", "Chat with Jana Vogt", "Thanks for the quick fix yesterday!", 1300, true),
  ]);
});
await block("signal", async () => {
  const { saveMails } = await import("@/lib/mail/store");
  const msg = (id: string, from: string, body: string, mins: number, unread: boolean) => ({ id: `sig-${id}`, full: true, convId: `signal:${from}`, folder: "Signal", from, fromEmail: null, subject: from, preview: body, receivedAt: ago(mins), unread });
  saveMails([msg("1", "Paula", "Are we still on for the cinema on Friday? I can book the tickets.", 90, true), msg("2", "Chris", "I'll send you the 40 € for the concert next week.", 1500, false), msg("3", "Flat share", "Who takes the paper bin out on Monday?", 2900, false)] as never);
});

// ---- cases, bank bookings, debts
await block("cases", async () => {
  const cases = await import("@/plugins/cases/store");
  const bank = await import("@/lib/bank/bookings");
  const add = (key: string, label: string, summary: Record<string, unknown>, title: string) => {
    const { id } = cases.ensureCase(key, label, ago(4000));
    cases.addSource(id, { ref: `mail:${key}`, kind: "mail", at: ago(4000), title } as never);
    cases.updateCase(id, { compiled: { bic: "", purpose: label, done: false, ...summary } as never });
  };
  add("2026-4471", "2026-4471", { title: "Home contents insurance", party: "Hausrat Direkt", summary: "The annual premium is due.", total: 84.2, open: 84.2, installment: null, nextDue: day(6), nextWhat: "Annual premium", iban: "DE12500105170648489890", payee: "Hausrat Direkt" }, "Invoice no. 2026-4471");
  add("DR-II-789-26", "DR II 789/26", { title: "Instalments: dental treatment", party: "Praxis Dr. Weber", summary: "Payment plan agreed: 60 € a month.", total: 720, open: 480, installment: 60, nextDue: day(12), nextWhat: "Instalment", iban: "DE02120300000000202051", payee: "Praxis Dr. Weber" }, "Your payment plan");
  add("KZ-2026-1188", "2026-1188", { title: "Broadcasting fee", party: "Broadcasting fee office", summary: "Quarterly fee, one reminder received.", total: 55.08, open: 55.08, installment: null, nextDue: day(3), nextWhat: "Reminder deadline", iban: "DE02500105170137075030", payee: "Broadcasting fee office" }, "Payment reminder");
  const b = (offset: number, amount: number, counterparty: string, reference: string) => ({ date: day(offset), amount, currency: "EUR", text: reference, counterparty, iban: "", reference });
  const bookings = [];
  for (let m = 0; m < 4; m++) {
    const o = -m * 30;
    bookings.push(b(o - 6, 2850, "Own company", "Salary"), b(o - 5, -890, "Thomas Berger", "Rent"), b(o - 9, -60, "Praxis Dr. Weber", "DR II 789/26"), b(o - 12, -49, "City transport", "Monthly ticket"), b(o - 15, -320 - m * 14, "Supermarket", "Groceries"), b(o - 20, -12.99, "Film service", "Subscription"));
  }
  bank.addBookings(bookings, "Current account");
});
await block("debts", async () => {
  const fin = await import("@/plugins/finances/database");
  const own = await import("@/plugins/finances/own");
  await fin.ensureDebtsDatabase();
  own.createDebt({ title: "Loan for the bike", creditorName: "Chris", creditorKind: "person", amount: 600, due: day(9), installment: 50 });
  own.createDebt({ title: "New sofa", creditorName: "Furniture house", creditorKind: "organization", amount: 899, due: day(14), installment: 90 });
  own.createDebt({ dir: "owed" as never, title: "Concert tickets", creditorName: "Jonas", creditorKind: "person", amount: 80, due: day(8), installment: null });
});

// ---- documents
await block("documents", async () => {
  const docs = await import("@/plugins/documents/store");
  const add = (name: string, mime: string, text: string, summary: string) => {
    const { doc } = docs.addDocument(name, Buffer.from(text), mime);
    docs.setExtracted(doc.id, text);
    docs.setAbstract(doc.id, summary, "");
    docs.setStatus(doc.id, "ready" as never);
  };
  add("Utilities statement 2025.txt", "text/plain", "Utilities statement 2025. Back payment 64.10 EUR, due within 30 days. Please send the water meter reading.", "Back payment of 64.10 € within 30 days.");
  add("Insurance policy.txt", "text/plain", "Home contents insurance policy 2026-4471. Annual premium 84.20 EUR.", "Home contents policy, 84.20 € a year.");
  add("Meter reading photo.txt", "text/plain", "Water meter: 00482.7 m3", "Water meter at 482.7 m³.");
  add("Tenancy agreement.md", "text/markdown", "# Tenancy agreement\nFlat on Hauptstrasse. Notice period three months.", "Tenancy agreement, three months' notice.");
  add("Voice memo from Michel.txt", "text/plain", "Can you turn my unit converter spreadsheet into a small app?", "Michel asks for a unit converter app.");
});

// ---- Google Keep notes
await block("keep", async () => {
  const keep = await import("@/plugins/keep/store");
  const note = (id: string, title: string, text: string) => ({ id, title, text, kind: "note", labels: [], color: null, pinned: false, archived: false, url: "https://keep.google.com/", createdAt: ago(9000), updatedAt: ago(300) });
  keep.saveKeepNotes([note("k1", "Shopping", "Potatoes, spring onions, yoghurt"), note("k2", "Car", "Book the tyre change"), note("k3", "Gift ideas", "Paula: the climbing course")] as never, true);
});

// ---- a journal for the correlations: energy lower on days full of meetings
await block("journal", async () => {
  const w = await import("@/plugins/workspace/store");
  const { newProperty, newView } = await import("@/plugins/workspace/model");
  const date = newProperty("Date", "date");
  const energy = newProperty("Energy", "number");
  const sleep = newProperty("Hours slept", "number");
  const sport = newProperty("Sport", "checkbox");
  const db = w.createPage({ kind: "database", title: "Journal", icon: "📓", schema: { titleName: "Day", properties: [date, energy, sleep, sport], views: [newView("Table", "table")] } });
  for (let o = -60; o <= 0; o++) {
    const n = Math.abs(o);
    const meetings = weekday(o) === 1 || weekday(o) === 4;
    const sporty = n % 3 === 0;
    const slept = 5.5 + ((n * 7) % 6) * 0.5;
    const e = Math.max(1, Math.min(10, Math.round(2 + slept * 0.8 + (sporty ? 1.5 : 0) - (meetings ? 2.5 : 0) + ((n % 5) - 2) * 0.3)));
    w.addRow(db, { title: day(o), cells: { [date.id]: day(o), [energy.id]: e, [sleep.id]: slept, [sport.id]: sporty } });
  }
  out.journal = db;
});

// ---- code: a repository, finished runs and one waiting
await block("work", async () => {
  const repoDir = path.join(dir, "webshop");
  fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, ".git", "HEAD"), "ref: refs/heads/main\n");
  const { saveRepo } = await import("@/lib/repos");
  saveRepo({ name: "webshop", path: repoDir, gitlabProject: "acme/webshop", boards: [], tickets: ["SHOP-561"], instructions: "Tests first. Never push to main.", delivery: "mr" });
  const run = (ticket: string, text: string, status: string, mins: number, summary: string, branch: string) => {
    const todo = insert("todos", { ticket, text, status: status === "done" ? "done" : "open", created_at: ago(mins), updated_at: ago(mins), done_at: status === "done" ? ago(mins - 20) : null });
    insert("work_runs", { ticket, todo_id: todo, mode: "code", provider: "claude", status, repo: repoDir, cwd: repoDir, branch, prompt: text, summary, queued_at: ago(mins), started_at: ago(mins), finished_at: ago(mins - 18), duration_ms: 18 * 60_000 });
  };
  run("SHOP-561", "Show the delivery date in the cart", "done", 80, "The cart shows the delivery date; 4 tests added, all green.", "feature/SHOP-561-delivery-time");
  run("SHOP-572", "Fix guest checkout with an empty company field", "done", 420, "The field is optional now; regression test added.", "feature/SHOP-572-guest-checkout");
  run("SHOP-567", "Tabs and accordion for product details", "done", 2900, "Tabs from 768 px, accordion below.", "feature/SHOP-567-tabs");
});

// ---- the board databases Jira briefing keeps, each card with where it stands
await block("jira-lage", async () => {
  const lage = await import("@/plugins/jira-lage/to-workspace");
  await lage.syncJiraBoardDatabases();
  const w = await import("@/plugins/workspace/store");
  const id = lage.jiraBoardDatabase("jira-1");
  if (!id) throw new Error("no board database");
  out.jiraBoard = id;
});

// ---- the screens that are plugins now (zeff-plugins, beside this checkout): switched over as your own Zeff does it
const plugins = process.env.ZEFF_PLUGINS_DIR!;
await block("plugins folder", async () => {
  fs.cpSync(path.resolve(process.cwd(), "..", "zeff-plugins", "plugins"), plugins, { recursive: true });
  (await import("@/lib/ext/registry")).scanPlugins(true);
});
const switches: Record<string, () => Promise<unknown>> = {
  zeiterfassung: async () => (await import("@/plugins/zeiterfassung/to-plugin")).switchZeiterfassungToPlugin(),
  work: async () => (await import("@/plugins/work/to-plugin")).switchWorkToPlugin(),
  todos: async () => (await import("@/plugins/todos/to-plugin")).switchTodosToPlugin(),
  cases: async () => {
    await (await import("@/plugins/cases/database")).ensureCasesDatabase();
    out.cases = (await (await import("@/plugins/cases/to-plugin")).switchCasesToPlugin()).db;
  },
  finances: async () => (await import("@/plugins/finances/to-plugin")).switchFinancesToPlugin(),
  documents: async () => (await import("@/plugins/documents/to-plugin")).switchDocumentsToPlugin(),
};
for (const [name, run] of Object.entries(switches)) await block(`switch ${name}`, run);

// ---- News: the plugin, its page, and what it would have gathered
await block("news", async () => {
  const reg = await import("@/lib/ext/registry");
  reg.setEnabled("news-ext", true);
  const { ensureAdoptedTables } = await import("@/lib/ext/adopted-tables");
  ensureAdoptedTables("news_items");
  const src = (name: string, category: string) => insert("news_sources", { name, url: `https://${name.toLowerCase().replace(/\W+/g, "-")}.example/feed`, created_at: ago(9000), category });
  const sources: Record<string, number> = { "Daily Ledger": src("Daily Ledger", "World"), "Byte Weekly": src("Byte Weekly", "Tech"), "City Courier": src("City Courier", "Local") };
  const items: [string, string, string, string[], string][] = [
    ["Byte Weekly", "Browsers agree on a common accordion element", "Native tabs and accordions arrive in all major browsers, with keyboard support built in.", ["Web"], "work: SHOP-567"],
    ["City Courier", "Tram line 4 gets a new stop at the market", "The stop opens in spring; construction starts in January.", ["Transport"], "profile: your city"],
    ["Daily Ledger", "Home insurance premiums rise next year", "Insurers announce higher contributions for contents policies.", ["Money"], "work: pay the insurance"],
    ["Byte Weekly", "SQLite adds faster full-text search", "A new release speeds up search on large local databases.", ["Databases"], "SQLite ×2"],
    ["City Courier", "Open-air cinema announces its winter programme", "Films on Friday evenings, blankets provided.", ["Culture"], "profile: cinema · Paula"],
    ["Daily Ledger", "Shops report a strong start to the season", "Online orders grew most for furniture and books.", ["Economy"], "fresh"],
    ["Byte Weekly", "A guide to testing checkout forms", "Which cases break guest checkout most often.", ["Web"], "work: SHOP-572"],
  ];
  items.forEach(([source_name, title, summary, tags, why], i) =>
    insert("news_items", { source_id: sources[source_name], source_name, guid: `g${i}`, url: `https://news.example/${i}`, url_key: `k${i}`, title, title_key: title.toLowerCase(), summary, published_at: ago(40 + i * 110), fetched_at: ago(10), state: "new", vote: 0, score: 20 - i, reasons: JSON.stringify([why]), tags: JSON.stringify(tags) }),
  );
  const life = await import("@/plugins/workspace/package-life");
  const pkg = await life.offeredPackage("news-ext");
  if (!pkg) throw new Error("no news package");
  await life.installTracked(pkg, null, { allow: true });
  out.news = await (await import("@/plugins/workspace/news-app")).newsApp();
  if (!out.news) throw new Error("no news page");
});

await block("databases", async () => {
  out.finances = await (await import("@/plugins/finances/database")).debtsDatabase();
  const { runPipeline } = await import("@/plugins/workspace/pipeline");
  for (const r of sql.prepare("select id from ws_pages where kind = 'database'").all() as { id: number }[]) {
    try {
      await runPipeline(r.id, { ai: false });
    } catch {
      // no pipeline of its own
    }
  }
});

await block("timeline", async () => {
  const { indexTimeline } = await import("@/plugins/timeline/indexer");
  await indexTimeline({ maxBatches: 50 });
  // (the pages this seed made are not what a day looks like)
  sql.prepare("delete from tl_events where source in ('pages', 'workspace', 'page')").run();
});

fs.writeFileSync(path.join(dir, "docs-demo.json"), JSON.stringify(out));
console.log(failed.length ? `seeded with ${failed.length} problems:\n${failed.join("\n")}` : "seeded: docs demo");
process.exit(0);
