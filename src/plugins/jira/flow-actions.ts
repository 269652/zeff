import type { FlowAction } from "@/plugins/workspace/flows/actions";

/**
 * What flows can do in Jira — through Zeff's Jira connection (the Jira MCP server, Jira settings): comment on a ticket, move it, give it to
 * someone, sync the tickets. What an app built in the Workspace (Jira's own view, one the AI makes) does with a button. Changing Jira is
 * sending out: a flow needs the permission "send" for it, and a dry run only says what it would do.
 */

const TICKET = /^[A-Z][A-Z0-9]+-\d+$/;
const ticketOf = (v: unknown) => {
  const key = String(v ?? "").trim().toUpperCase();
  if (!TICKET.test(key)) throw new Error(`“${String(v ?? "")}” is not a Jira ticket key (like PROJ-123).`);
  return key;
};

type Op = Parameters<typeof import("./run").runJiraOps>[0][number];

/** One operation on Jira, as the todos' actions do it (run.ts) — the tickets read anew afterwards. */
async function change(op: Op, ctx: Parameters<FlowAction["run"]>[1]) {
  ctx.may("send");
  if (ctx.dryRun) return { dryRun: true, would: op };
  const done = await (await import("./run")).runJiraOps([op], (line) => ctx.log(line));
  return { done: done.join("\n") };
}

const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/**
 * A board as a view hands it over: its number, { id, name, type }, or "id|type|name" (what a <check value=…> keeps for a board — a
 * name may have | in it); null for anything else.
 */
export function boardOf(v: unknown): { id: number; name: string; type?: string } | null {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? { id: v, name: "" } : null;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const id = Number(o.id);
    return Number.isInteger(id) && id > 0 ? { id, name: str(o.name).slice(0, 200), ...(str(o.type) ? { type: str(o.type) } : {}) } : null;
  }
  const m = /^\s*(\d+)\s*(?:\|([^|]*)\|([\s\S]*))?$/.exec(str(v));
  if (!m || Number(m[1]) <= 0) return null;
  return { id: Number(m[1]), name: (m[3] ?? "").trim().slice(0, 200), ...(m[2]?.trim() ? { type: m[2].trim() } : {}) };
}

/**
 * The capabilities Jira's setup is made of (the setup steps are blocks of a plugin's package — the Team setup plugin — whose buttons do
 * these): where Jira and Confluence are, the tokens made in the automation Chrome after you signed in there, the boards to follow.
 * What they show, in which order and with which words is the blocks'; here is only what reaches Jira and keeps its secrets.
 */
const SETUP_ACTIONS: FlowAction[] = [
  {
    name: "jira.connection", view: "auto",
    group: "jira",
    label: "Jira's connection, for its setup",
    summary:
      "Where Jira and Confluence are — this account's address, else the .env file's, the environment's or .env.example's example (from: account | env-file | env | example) — and whose their tokens are (token: account | env | null; never the token), whether a .env file is there, whether Zeff reaches Jira's REST API (rest) and as whom it was connected.",
    input: [],
    output: "{ jira: { url, from, token }, confluence: { url, from, token }, envFile, example: { jira, confluence }, saved (the address is this account's), rest, connected: { user, at } | null }",
    run: async () => {
      const state = (await import("./setup")).atlassianState();
      const { jiraRestOn } = await import("@/lib/jira/connection");
      return { ...state, saved: state.jira.from === "account", rest: jiraRestOn() };
    },
  },
  {
    name: "jira.health", view: "auto",
    group: "jira",
    label: "How Jira holds up",
    summary:
      "For the probes that keep an eye on a team's setup: whether Zeff's token still answers (who it signs in as), each followed board still found in Jira under its name (renamed or gone: readable false), and each with its database in the Workspace. Names and numbers only; asked again after a minute at the earliest. configured false: Jira isn't set up here (nothing to check).",
    input: [],
    output: "{ configured, ok, user, error, boards: [{ id, name, readable, href }], boardsOk, databasesOk }",
    run: async () => (await import("./setup")).jiraHealth(),
  },
  {
    name: "jira.signin", view: "auto",
    group: "jira",
    label: "Whether you're signed in to Jira and Confluence",
    summary:
      "Whether you're signed in to Jira (and Confluence) in the automation Chrome — each site's own \"who am I\" asked with your session there; no token made, nothing typed. open=true: a tab may be opened at a site that has none; else only tabs already there are asked and nothing in the browser changes — what a view asks again and again while you sign in. Each site: { user } signed in, { signin } not yet, { closed } no tab to ask, { error }; null: no address in use.",
    input: [{ name: "open", type: "boolean", help: "A tab may be opened at a site that has none" }],
    output: "{ jira, confluence, signedIn, user }",
    run: async (i) => (await import("./setup")).signinState(i.open === true || i.open === "true"),
  },
  {
    name: "jira.save-addresses", view: "click",
    group: "jira",
    label: "Keep Jira's and Confluence's addresses",
    summary: "Jira's address (https://…) and Confluence's (empty: none) kept for this account — what its sync, its tokens and the agents' Jira MCP use.",
    input: [
      { name: "jira", type: "text", required: true, help: "https://jira.example.com" },
      { name: "confluence", type: "text", help: "https://confluence.example.com — empty: none" },
    ],
    output: "{ what }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      (await import("./setup")).saveAddresses({ jira: str(i.jira), confluence: str(i.confluence) });
      const { t } = await import("@/lib/i18n/server");
      return { what: t("Saved.") };
    },
  },
  {
    name: "jira.make-tokens", view: "click",
    group: "jira",
    label: "Make Jira's and Confluence's tokens",
    summary:
      "Signed in to Jira (and Confluence) in the automation Chrome: a personal access token made there for each (Jira Server / Data Center) and kept in this account's Secrets — what Zeff and the agents' Jira MCP use; then the connection checked. Answers who it signed in as, never a token. Not signed in yet: it says so.",
    input: [],
    output: "{ what, user, jira: { ok, user, signin, error }, confluence: { ok, signin, error } | null }",
    writes: true,
    needs: ["api"],
    run: async () => {
      const report = await (await import("./setup")).makeTokens();
      const { t } = await import("@/lib/i18n/server");
      if (!report.jira.ok) throw new Error(report.jira.signin ? t("Not signed in to Jira in the automation Chrome yet — sign in there, then try again.") : (report.jira.error ?? t("Didn't work.")));
      return { what: t("Connected to Jira as {user}.", { user: report.user ?? "?" }), ...report };
    },
  },
  {
    name: "jira.boards", view: "auto",
    group: "jira",
    label: "Jira's boards",
    summary:
      "Jira's boards by a part of their name (all you may see; empty: the first fifty) — each { id, name, type, on } (on: followed in Zeff). followed=true: only the ones followed now, without asking Jira — each with href, its database in the Workspace (null until it is made). A board shown here may be followed by its number alone (jira.follow-boards).",
    input: [
      { name: "q", type: "text", help: "A part of the board's name" },
      { name: "followed", type: "boolean", help: "Only the ones followed now" },
    ],
    output: "{ boards: [{ id, name, type, on, href? }] }",
    run: async (i) => {
      const setup = await import("./setup");
      if (i.followed === true || i.followed === "true") return { boards: (await setup.followedBoards()).map((b) => ({ ...b, on: true })) };
      return { boards: await setup.searchBoards(str(i.q)) };
    },
  },
  {
    name: "jira.follow-boards", view: "click",
    group: "jira",
    label: "Follow Jira boards",
    summary:
      "The boards Zeff follows from now on — exactly these (the ones followed before and not named any more are followed no longer): each board a database in the Workspace, made at once (what failed there is said in what, and kept as a problem), their tickets come in with each Jira sync — the first starts at once. A board: its number (one jira.boards showed, or one followed — its name is known), { id, name, type } or \"id|type|name\".",
    input: [{ name: "boards", type: "json", required: true, help: "The boards: [12, 7], [\"12\", \"7\"] or [{ \"id\": 12, \"name\": \"Shop Team\", \"type\": \"scrum\" }]" }],
    output: "{ what, followed, boards: [{ id, name, type, href }] }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const setup = await import("./setup");
      const raw: unknown[] = Array.isArray(i.boards) ? i.boards : typeof i.boards === "string" && i.boards.trim() ? i.boards.split(",") : [];
      const wanted = [...new Map(raw.map(boardOf).filter((b): b is NonNullable<typeof b> => !!b).map((b) => [b.id, b])).values()];
      const before = await setup.followedBoards();
      // (a board named only by its number: the name and kind a search showed, else the name Zeff knows it by)
      const named = await Promise.all(
        wanted.map(async (b) => {
          if (b.name) return b;
          const seen = await setup.seenBoard(b.id);
          const known = before.find((x) => x.id === b.id);
          return { ...b, name: seen?.name || known?.name || `#${b.id}`, ...(b.type || seen?.type || known?.type ? { type: b.type || seen?.type || known?.type } : {}) };
        }),
      );
      const n = await setup.chooseBoards(named, before.filter((b) => !wanted.some((w) => w.id === b.id)).map((b) => b.id));
      // (each board a database in the Workspace at once — a ticket can go to the agents from it —, then its tickets read: a new team needs not wait for the next sync)
      const made = n ? await setup.boardDatabasesNow() : {};
      if (n) await (await import("@/lib/sync/registry")).startSync("jira").catch(() => null);
      const { t } = await import("@/lib/i18n/server");
      const what = n === 0 ? t("No board followed now.") : n === 1 ? t("1 board followed — its tickets are being read now.") : t("{n} boards followed — their tickets are being read now.", { n });
      return { what: made.error ? `${what} ${t("Its database in the Workspace couldn't be made yet: {error}", { error: made.error })}` : what, followed: n, boards: await setup.followedBoards() };
    },
  },
];

export const JIRA_FLOW_ACTIONS: FlowAction[] = [
  ...SETUP_ACTIONS,
  {
    name: "jira.settings",
    group: "jira",
    label: "What the Jira reader needs to know",
    summary: "The boards chosen for reading (their ids) and the tickets booked in Zeff that have no title yet — what a Jira reader reads besides your own tickets.",
    input: [],
    output: "{ boardIds, titleKeys }",
    run: async () => {
      const store = await import("@/lib/jira/store");
      return { boardIds: store.enabledBoardIds(), titleKeys: store.bookedTicketKeysMissingTitle() };
    },
  },
  {
    name: "jira.keep",
    group: "jira",
    label: "Keep what was read from Jira",
    summary: "Tickets a Jira reader brought — { myTickets, boardTickets, members [{ key, boardId }], titleOnly, unreadBoards } as its normalizing made them — kept: upserted (those no longer returned inactive, unless a board wasn't read to the end), their boards, which are yours, the titles of booked tickets; then the boards' databases and the pipelines. A reader that failed says so (ok: false, message): a sign-in it wants is asked of you. Needs the flow's sync permission for jira.",
    input: [{ name: "read", type: "json" }, { name: "ok", type: "boolean" }, { name: "message", type: "text" }],
    output: "{ ok, message }",
    writes: true,
    needs: ["sync"],
    run: async (i, ctx) => {
      if (!(ctx.perms.sync ?? []).includes("jira")) throw new Error("This flow may not keep Jira's tickets — grant “jira” under the flow's permissions (sync).");
      if (ctx.dryRun) return { ok: true, message: "dry run" };
      const { clearAttention, raiseLogin } = await import("@/lib/attention");
      const sync = await import("@/lib/jira/sync");
      const { jiraDown } = await import("@/lib/jira/mcp-client");
      if (i.ok === false || i.ok === "false") {
        const message = String(i.message ?? "").slice(0, 300);
        if (/\b40[13]\b|unauthori[sz]ed|forbidden|not authenticated/i.test(message)) raiseLogin("jira", message, (await import("@/lib/jira/connection")).jiraRestAuth() ? "token" : "browser");
        return { ok: false, message: jiraDown(message) ?? message };
      }
      const r = (i.read && typeof i.read === "object" ? i.read : {}) as Record<string, unknown>;
      const kept = sync.keepJiraRead({ myTickets: list(r.myTickets), boardTickets: list(r.boardTickets), members: list(r.members), titleOnly: list(r.titleOnly), unreadBoards: Number(r.unreadBoards) || 0 });
      clearAttention("login:jira");
      return sync.jiraStepOutcome(kept);
    },
  },
  {
    name: "jira.comment",
    group: "jira",
    label: "Comment on a Jira ticket",
    summary: "Writes a comment on a ticket in Jira (Zeff's Jira connection). Changes Jira: the flow needs “send”.",
    input: [
      { name: "ticket", type: "text", required: true, help: "The ticket's key, e.g. PROJ-123" },
      { name: "body", type: "text", required: true, help: "The comment (Markdown)" },
    ],
    output: "{ done } — what happened, in words",
    needs: ["send"],
    writes: true,
    // (a view's <draft> or button posts it on your click — nothing by itself)
    view: "click",
    run: (i, ctx) => change({ type: "jira-comment", ticket: ticketOf(i.ticket), body: String(i.body ?? "").trim() || (() => { throw new Error("The comment is empty."); })() }, ctx),
  },
  {
    name: "jira.transition",
    group: "jira",
    label: "Move a Jira ticket",
    summary: "Moves a ticket to a status (the transition that leads there, by its name or the status it goes to — e.g. “In Progress”, “Testing”, “Done”). Changes Jira: the flow needs “send”.",
    input: [
      { name: "ticket", type: "text", required: true, help: "The ticket's key" },
      { name: "to", type: "text", required: true, help: "The status (or the transition's name)" },
    ],
    output: "{ done }",
    needs: ["send"],
    writes: true,
    run: (i, ctx) => change({ type: "jira-transition", ticket: ticketOf(i.ticket), to: String(i.to ?? "").trim() }, ctx),
  },
  {
    name: "jira.assign",
    group: "jira",
    label: "Assign a Jira ticket",
    summary: "Gives a ticket to someone (their Jira user name). Changes Jira: the flow needs “send”.",
    input: [
      { name: "ticket", type: "text", required: true, help: "The ticket's key" },
      { name: "assignee", type: "text", required: true, help: "The Jira user name" },
    ],
    output: "{ done }",
    needs: ["send"],
    writes: true,
    run: (i, ctx) => change({ type: "jira-assign", ticket: ticketOf(i.ticket), assignee: String(i.assignee ?? "").trim() }, ctx),
  },
  {
    name: "jira.create",
    group: "jira",
    label: "Create a Jira ticket",
    summary:
      "Creates a ticket in Jira: from a ticket (its key — in its project, linked to it, with its labels and components: it lands on its board) or in a project (its key — `like`: a ticket whose labels and components it takes). `parent`: a sub-task of that ticket (in its project, as a sub-task type). The type as asked (Task, Story, Bug …), else one this Jira has. Changes Jira: the flow needs “send”.",
    input: [
      { name: "ticket", type: "text", required: true, help: "The ticket it comes from (PROJ-12), or its project (PROJ)" },
      { name: "summary", type: "text", required: true, help: "Its title" },
      { name: "body", type: "text", help: "Its description (Markdown)" },
      { name: "issueType", type: "text", help: "Task, Story, Bug … (default Task; a sub-task: its own type)" },
      { name: "parent", type: "text", help: "A sub-task of this ticket (PROJ-40)" },
      { name: "like", type: "text", help: "From a project: the ticket whose labels and components it takes" },
      { name: "assignee", type: "text", help: "Who works on it (Jira user name)" },
    ],
    output: "{ key, url, done } — the new ticket and what happened, in words",
    needs: ["send"],
    writes: true,
    run: async (i, ctx) => {
      const from = String(i.ticket ?? "").trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9]+(-\d+)?$/.test(from)) throw new Error(`“${String(i.ticket ?? "")}” is neither a Jira ticket (PROJ-12) nor a project (PROJ).`);
      const summary = String(i.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 250);
      if (!summary) throw new Error("The new ticket has no title.");
      const key = (v: unknown) => (String(v ?? "").trim() ? ticketOf(v) : undefined);
      const op: Op = { type: "jira-create", ticket: from, summary, body: String(i.body ?? "").trim(), issueType: String(i.issueType ?? "").trim() || "Task", ...(key(i.parent) ? { parent: key(i.parent) } : {}), ...(key(i.like) ? { like: key(i.like) } : {}), ...(String(i.assignee ?? "").trim() ? { assignee: String(i.assignee).trim() } : {}) };
      const r = await change(op, ctx);
      if (!("done" in r)) return r;
      const { createdKeyOf } = await import("./run");
      const made = createdKeyOf(r.done, op.type === "jira-create" ? (op.parent ?? from) : from);
      if (!made) throw new Error(`Jira answered, but which ticket it made isn't known: ${r.done.slice(0, 200)}`);
      const { getJiraTicket } = await import("@/lib/jira/store");
      return { key: made, url: getJiraTicket(made)?.url ?? (/https?:\/\/\S+/.exec(r.done)?.[0] ?? ""), done: r.done };
    },
  },
  {
    name: "jira.sync",
    group: "jira",
    label: "Sync the Jira tickets",
    summary: "Reads the tickets from Jira now (the chosen boards; Jira settings) — what Jira's app and the databases of Jira tickets show.",
    input: [],
    output: "{ done } — how many tickets were read",
    writes: true,
    needs: ["api"],
    run: async (_i, ctx) => {
      if (ctx.dryRun) return { dryRun: true, would: "sync" };
      const r = await (await import("@/lib/sync/registry")).syncAndWait("jira");
      if (!r.lastOk) throw new Error(r.lastMessage ?? "The sync failed.");
      return { done: r.lastMessage ?? "" };
    },
  },
];
