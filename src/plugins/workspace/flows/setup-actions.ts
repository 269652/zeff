import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * The kernel's capabilities a setup is made of (the setup steps and Today's cards are blocks of a plugin's package — lib/setup/steps.ts,
 * lib/today/cards.ts — whose buttons do these): a page brought to the front in the automation Chrome to sign in there, the addresses
 * in Zeff's .env file (and a .env made from .env.example), the agents board. Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export const SETUP_ACTIONS: FlowAction[] = [
  {
    name: "chrome.open", view: "click",
    group: "connectors",
    label: "Open a page in the automation Chrome",
    summary: "A web address brought to the front in this account's automation Chrome (started when it isn't running) — to sign in there yourself (single sign-on, an authenticator), so Zeff can read it afterwards.",
    input: [f("url", "text", { required: true, help: "https://…" }), f("label", "text", { help: "Its name, in what is said" })],
    output: "{ what }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const url = str(i.url);
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        throw new Error(`“${url}” is no web address.`);
      }
      if (!/^https?:$/.test(u.protocol)) throw new Error("Only http(s) addresses are opened.");
      const r = await (await import("@/lib/attention")).openInAutomationChrome(u.toString(), str(i.label) || u.host);
      if (!r.ok) throw new Error(r.message);
      return { what: r.message };
    },
  },
  {
    name: "env.addresses", view: "auto",
    group: "setup",
    label: "The addresses in Zeff's .env",
    summary: "Whether Zeff's .env file is there, the service addresses it names (JIRA_URL, CONFLUENCE_URL, GITLAB_URL — never another key) and .env.example's examples of them.",
    input: [],
    output: "{ exists, file: { JIRA_URL, CONFLUENCE_URL, GITLAB_URL }, example: { … } }",
    run: async () => {
      const env = await import("@/lib/env-file");
      return { exists: env.envFileExists(), file: env.envAddresses(), example: env.exampleAddresses() };
    },
  },
  {
    name: "env.create", view: "click",
    group: "setup",
    label: "Make Zeff's .env",
    summary: "No .env yet: one made from .env.example with these addresses (JIRA_URL, CONFLUENCE_URL, GITLAB_URL — only addresses, never a token), so the next account and the next colleague on this computer start from them. Never over a .env that is there.",
    input: [f("JIRA_URL", "text"), f("CONFLUENCE_URL", "text"), f("GITLAB_URL", "text")],
    output: "{ what, file }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const file = (await import("@/lib/env-file")).createEnvFile({ JIRA_URL: str(i.JIRA_URL), CONFLUENCE_URL: str(i.CONFLUENCE_URL), GITLAB_URL: str(i.GITLAB_URL) });
      const { t } = await import("@/lib/i18n/server");
      return { what: t("{file} made from .env.example — the next account starts from these addresses.", { file }), file };
    },
  },
  {
    name: "workspace.agents-board", view: "auto",
    group: "workspace",
    label: "The agents board",
    summary: "The jobs board a team's daily work with the agents happens on — the one made for the team, else the first there is (board: { id, title, href } or null); team: the setup made or took it for the team; seen: its introduction was dismissed (workspace.agents-board-seen); gone: one was made for the team, but it is no longer there (archived, or no jobs board any more).",
    input: [],
    output: "{ board, team, seen, gone }",
    run: async () => {
      const { agentsBoard, teamAgentsBoard, INTRO_SEEN } = await import("../agents-board");
      const { getPref } = await import("@/lib/prefs");
      const team = !!teamAgentsBoard();
      return { board: agentsBoard(), team, seen: !!getPref<string | null>(INTRO_SEEN, null), gone: !team && !!getPref<number | null>("workspace.agentsBoard", null) };
    },
  },
  {
    name: "workspace.make-agents-board", view: "click",
    group: "workspace",
    label: "Make the agents board",
    summary: "The agents board there — made when there is none (a jobs board at the top of the Workspace, a favorite, at /workspace/agents-board), else the one there taken for the team.",
    input: [],
    output: "{ what, board: { id, title, href }, made }",
    writes: true,
    needs: ["api"],
    run: async () => {
      const b = (await import("../agents-board")).ensureAgentsBoard();
      const { t } = await import("@/lib/i18n/server");
      return { what: b.made ? t("“{title}” is in the Workspace.", { title: b.title }) : t("“{title}” is there already.", { title: b.title }), board: { id: b.id, title: b.title, href: b.href }, made: b.made };
    },
  },
  {
    name: "workspace.agents-board-seen", view: "click",
    group: "workspace",
    label: "The agents board's introduction dismissed",
    summary: "“Got it”: the introduction to the agents board (a card in Today) is not shown any more.",
    input: [],
    output: "{ seen }",
    writes: true,
    needs: ["api"],
    run: async () => {
      const { setPref } = await import("@/lib/prefs");
      setPref((await import("../agents-board")).INTRO_SEEN, new Date().toISOString());
      return { seen: true };
    },
  },
  {
    name: "workspace.review-mr", view: "click",
    group: "workspace",
    label: "Send a merge request to review on the agents board",
    summary:
      "A merge request (GitLab) or pull request (GitHub) of your team onto the agents board as a review: no implementer — its job starts in the first checker's column (Code Review; start=qa: in the last one's, QA, when a colleague reviewed the code already), the checkers work in a worktree at its newest commit (fetched from the host into the repo of its project, as Code → Repos knows it), QA makes screenshots and a test guide with local links, and once all are through the comment for it is drafted on the card — posted only on your click (GitLab by Zeff with its pictures; another host through the flow its plugin names in post: { flow, input }, run with { …input, body, files }). Sent before: a job resting is checked again at the newest commit; one at work stays. { ok, what, row, href, board, existing, state, error }.",
    input: [
      f("host", "text", { required: true, help: "gitlab | github" }),
      f("url", "text", { required: true, help: "The merge request's link" }),
      f("project", "text", { required: true, help: "group/project (GitLab) or owner/repo (GitHub)" }),
      f("iid", "number", { required: true, help: "Its number (!167, #12)" }),
      f("title", "text"),
      f("author", "text"),
      f("source", "text", { help: "Its branch" }),
      f("target", "text", { help: "The branch it goes into" }),
      f("sha", "text", { help: "Its newest commit" }),
      f("description", "text"),
      f("approvedBy", "json", { help: "Who approved it already: names" }),
      f("repo", "text", { help: "The local repo's folder (found by the project when not given)" }),
      f("post", "json", { help: "{ flow, input }: how the review is posted when the host isn't GitLab" }),
      f("start", "text", { help: "review (default) | qa — Code Review skipped" }),
    ],
    output: "{ ok, what, row, href, board, existing, state, error }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const { t } = await import("@/lib/i18n/server");
      const jr = await import("../job-review");
      const target = jr.cleanReview(i);
      if (!target) return { ok: false, error: t("That isn't a merge request to review (host, link, project and number are needed).") };
      return reviewSent(target, i.start === "qa" ? "qa" : "review");
    },
  },
  {
    name: "workspace.review-jobs", view: "auto",
    group: "workspace",
    label: "Where the merge requests sent to review stand",
    summary:
      "The merge requests and pull requests sent to review on the agents board (workspace.review-mr), by their link: the column each job is in and its card — for a plugin's list to show beside each one (<data name=\"jobs\" do=\"workspace.review-jobs\"/>, then {{ data.jobs.state | get(url) }} and {{ data.jobs.href | get(url) }}). Reads only. { state: { <link>: column }, href: { <link>: card } }.",
    input: [],
    output: "{ state: { <link>: column }, href: { <link>: card } }",
    run: async () => {
      const jobs = await (await import("../job-review")).reviewJobs();
      return { state: Object.fromEntries([...jobs].map(([url, j]) => [url, j.state])), href: Object.fromEntries([...jobs].map(([url, j]) => [url, j.href])) };
    },
  },
  {
    name: "workspace.send-ticket", view: "click",
    group: "workspace",
    label: "Send a Jira ticket to the agents board",
    summary:
      "A Jira ticket (its key) sent to the agents board: its row on a Jira board of the Workspace goes there as a job, linked, as the ticket's workbench sends it — once (sent again: the job it has). A ticket on no Workspace board yet (one made a moment ago): Jira's sync runs first and brings it onto its board, then it is sent; one still on none (a sprint board's backlog — a collective ticket just made) becomes a job of its own, with its key, title and description as Zeff knows them. start: true (\"🤖 Send to agent\" — one click) — its agent starts at once too, as \"▶ Hand it to the agents\" (planned first where the board plans first); only a job still waiting is started, never one at work or past it. { ok, what, existing, row, href, board, started, error } — started: the worker's run (W-12).",
    input: [f("ticket", "text", { required: true, help: "PROJ-12" }), f("start", "boolean", { help: "its agent starts at once too (one click: “🤖 Send to agent”)" })],
    output: "{ ok, what, existing, row, href, board, started, error }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const { t } = await import("@/lib/i18n/server");
      const key = str(i.ticket).toUpperCase();
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return { ok: false, error: t("“{ticket}” is no Jira ticket key.", { ticket: key }) };
      const start = i.start === true || i.start === "true" || i.start === "yes";
      if (start && !(await import("@/plugins/state")).isInstalled("work")) return { ok: false, error: t("Code is not installed (Menu → Plugins) — without it no worker takes a job.") };
      const { ticketPlaces } = await import("../ticket-places");
      let p = await ticketPlaces(key);
      if (!p.agents) return { ok: false, error: t("There is no agents board yet — make one in the Workspace.") };
      const sent = async (r: Record<string, unknown> & { row: number; board: string }) => (start ? { ...r, ...(await startSent(key, r.row, r.board)) } : r);
      const already = (job: NonNullable<typeof p.job>) => sent({ ok: true, existing: true, row: job.id, href: job.href, board: job.board, what: t("{ticket} is on “{board}” already ({state}).", { ticket: key, board: job.board, state: job.state }) });
      if (p.job) return already(p.job);
      // On no Workspace board yet (made a moment ago): Jira's sync brings it onto its board first — then it goes like any other.
      if (!p.row) {
        const last = await (await import("@/lib/sync/registry")).syncAndWait("jira");
        p = await ticketPlaces(key);
        if (p.job) return already(p.job);
        if (!p.row) {
          // Still on none (a sprint board's backlog: a collective ticket just made): the ticket itself becomes the job — its key, and its
          // title and text as Zeff knows them. Unknown to Zeff and Jira's sync failing: said, nothing made.
          const known = (await import("@/lib/jira/store")).getJiraTicket(key);
          if (!known && last.lastOk === false && last.lastMessage) return { ok: false, error: t("Jira's sync didn't bring {ticket} onto a Workspace board: {why}", { ticket: key, why: last.lastMessage }) };
          const { markdownToDoc } = await import("../doc");
          const text = known?.description?.trim() ?? "";
          const r = (await import("../links")).receiveTicket(p.agents!.id, key, { title: known?.summary || key, ...(text ? { doc: markdownToDoc(text) } : {}) });
          const { pageHref } = await import("../slugs");
          return sent({ ok: true, existing: r.existing, row: r.row, href: pageHref(r.row), board: p.agents!.title, what: r.existing ? t("{ticket} is on “{board}” already.", { ticket: key, board: p.agents!.title }) : t("{ticket} is on “{board}” — hand it to the agents there.", { ticket: key, board: p.agents!.title }) });
        }
      }
      const r = (await import("../links")).sendRow(p.row.id, p.agents!.id);
      const { pageHref } = await import("../slugs");
      return sent({ ok: true, existing: r.existing, row: r.row, href: pageHref(r.row), board: p.agents!.title, what: r.existing ? t("{ticket} is on “{board}” already.", { ticket: key, board: p.agents!.title }) : t("{ticket} is on “{board}” — hand it to the agents there.", { ticket: key, board: p.agents!.title }) });
    },
  },
];

/**
 * A ticket's job on the agents board started after sending it ("🤖 Send to agent"): what is said then — its worker at it, one at it
 * already or past waiting (left as it is), or why it didn't start (the job stays on the board, said; ok: false).
 */
async function startSent(key: string, row: number, board: string): Promise<{ ok: boolean; what: string; started?: string; error?: string }> {
  const { t } = await import("@/lib/i18n/server");
  const jobs = await import("../jobs");
  try {
    const r = await jobs.startWaitingJob(row);
    if (r) return { ok: true, started: `W-${r.run}`, what: t("{ticket} is on “{board}” — its agent is at it ({run}).", { ticket: key, board, run: `W-${r.run}` }) };
    return { ok: true, what: t("{ticket} is on “{board}” already ({state}).", { ticket: key, board, state: jobs.stateOf(row) ?? "" }) };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { ok: false, what: "", error: t("{ticket} is on “{board}”, but its agent didn't start: {why}", { ticket: key, board, why }) };
  }
}

/** A merge request onto the agents board (job-review.ts), and what is said about it — for the review actions of any host. */
export async function reviewSent(target: import("../jobs").ReviewTarget, start: "review" | "qa"): Promise<{ ok: boolean; what: string; row: number; href: string; board: string; existing: boolean; state: string }> {
  const { t } = await import("@/lib/i18n/server");
  const { addReviewJob, reviewRef } = await import("../job-review");
  const { pageHref } = await import("../slugs");
  const r = await addReviewJob(target, { start });
  const ref = reviewRef(target);
  const what = !r.existing
    ? t("{ref} is on “{board}” — {state} starts.", { ref, board: r.board, state: r.state })
    : r.again
      ? t("{ref} is checked again on “{board}” — {state} starts.", { ref, board: r.board, state: r.state })
      : t("{ref} is on “{board}” already ({state}).", { ref, board: r.board, state: r.state });
  return { ok: true, what, row: r.row, href: pageHref(r.row), board: r.board, existing: r.existing, state: r.state };
}

// The kernel's own: always there (read with the other flow actions — flows/actions.ts flowActions()).
extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:setup", SETUP_ACTIONS);
