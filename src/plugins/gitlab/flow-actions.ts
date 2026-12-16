import type { FlowAction } from "@/plugins/workspace/flows/actions";

/**
 * What flows can do in GitLab — through Zeff's GitLab connection (GitLab settings): answer a comment, mark its thread resolved, merge a
 * merge request, sync. What an app built in the Workspace (GitLab's own view, one the AI makes) does with a button. Changing GitLab is
 * sending out: a flow needs "send", and a dry run only says what it would do.
 */

const noteOf = (v: unknown) => {
  const m = /(\d+)\s*$/.exec(String(v ?? ""));
  if (!m) throw new Error(`“${String(v ?? "")}” is not a GitLab comment (note:123 or its number).`);
  return `note:${m[1]}`;
};

type Ctx = Parameters<FlowAction["run"]>[1];
/** What GitLab's run said it did (it throws when it couldn't). */
const done = (r: { what: string }) => ({ done: r.what });
/** Changing GitLab: allowed to send? A dry run: what it would do. */
const guard = (ctx: Ctx, would: unknown) => {
  ctx.may("send");
  return ctx.dryRun ? { dryRun: true, would } : null;
};

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/**
 * The capabilities GitLab's setup is made of (the setup steps are blocks of a plugin's package — the Team setup plugin — whose buttons
 * do these): your GitLab's address, your projects there, each cloned next to Zeff and added to Repos with its Jira board.
 */
/** Projects to clone: [{ path, ssh, http, board }], their paths (["group/project"] — where a search said they are), or the paths by commas. */
export function projectsOf(v: unknown): Record<string, unknown>[] {
  const raw: unknown[] = Array.isArray(v) ? v : typeof v === "string" && v.trim() ? v.split(",") : v ? [v] : [];
  return raw.flatMap((p) => {
    if (p && typeof p === "object") return [p as Record<string, unknown>];
    const path = str(p).trim();
    return path ? [{ path }] : [];
  });
}

/**
 * A project's own Jira board from boards= — { "group/project": 12 } (a key may be "board:group/project": the view's state for it); "" or
 * 0: none; not named: undefined (the board= for all).
 */
export function boardFor(boards: unknown, project: string): number | null | undefined {
  if (!boards || typeof boards !== "object" || Array.isArray(boards)) return undefined;
  const o = boards as Record<string, unknown>;
  const v = project in o ? o[project] : `board:${project}` in o ? o[`board:${project}`] : undefined;
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const SETUP_ACTIONS: FlowAction[] = [
  {
    name: "gitlab.setup", view: "auto",
    group: "gitlab",
    label: "GitLab's connection, for its setup",
    summary:
      "Your GitLab's address and where it is from (account | env-file — GITLAB_URL in .env | env | example — .env.example's, not in use | default — GitLab.com), whether it is in use (saved: all but the example), whether Zeff reaches GitLab with a token (api) or through the automation Chrome, the folder projects are cloned into, the Jira boards followed (one goes with each project), the repos set up already and whether one of them is a GitLab project that is there (cloned).",
    input: [],
    output:
      "{ base, from, saved, api, folder, boards: [{ id, name }], boardOptions ([[id, name]] with [\"\", \"— no Jira board —\"] first — a <select>'s options), board (with exactly one followed: it — what a project gets unless another is picked; else \"\"), repos: [{ id, name, path, project, boards, boardNames, ok }], cloned, signedIn: { user, at } | null (Zeff read your projects at this address) }",
    run: async () => {
      const s = await (await import("./setup")).gitlabSetupState();
      const { t } = await import("@/lib/i18n/server");
      const name = (id: number) => s.boards.find((b) => b.id === id)?.name ?? `#${id}`;
      return {
        ...s,
        saved: s.from !== "example",
        boardOptions: [["", t("— no Jira board —")], ...s.boards.map((b) => [String(b.id), b.name])],
        board: s.boards.length === 1 ? String(s.boards[0].id) : "",
        repos: s.repos.map((r) => ({ ...r, boardNames: r.boards.map(name).join(", ") })),
        cloned: s.repos.some((r) => r.ok && !!r.project),
      };
    },
  },
  {
    name: "gitlab.health", view: "auto",
    group: "gitlab",
    label: "How GitLab holds up",
    summary:
      "For the probes that keep an eye on a team's setup: whether Zeff still reaches your GitLab (through the token, or a GitLab tab already open in the automation Chrome — nothing is opened, nothing typed) and whether each GitLab project in Repos is still a clone where Repos says. signedInOk: reached, or not asked (no token and no tab: nothing to tell); reposOk: every project's folder is there.",
    input: [],
    output: "{ configured, api, state, ok, signedInOk, error, user, repos: [{ name, path, project, ok }], missing: [name], reposOk }",
    run: async () => {
      const setup = await import("./setup");
      const s = await setup.gitlabSetupState();
      const configured = s.from !== "example";
      const sign = configured ? await setup.signinCheck(false).catch((e: unknown) => ({ signedIn: null, state: "error" as const, error: e instanceof Error ? e.message : String(e), api: s.api })) : { signedIn: null, state: "none" as const, api: s.api };
      const repos = s.repos.filter((r) => !!r.project).map((r) => ({ name: r.name, path: r.path, project: r.project, ok: r.ok }));
      const missing = repos.filter((r) => !r.ok).map((r) => r.name);
      return {
        configured,
        api: sign.api,
        state: sign.state,
        ok: sign.state === "ok",
        signedInOk: sign.state !== "signin" && sign.state !== "error",
        error: "error" in sign && sign.error ? sign.error : null,
        user: sign.signedIn?.user ?? null,
        repos,
        missing,
        reposOk: missing.length === 0,
      };
    },
  },
  {
    name: "gitlab.save-address", view: "click",
    group: "gitlab",
    label: "Keep your GitLab's address",
    summary: "Your GitLab's address (https://git.example.com) kept for this account — what the GitLab sync and the agents' merge requests use.",
    input: [{ name: "base", type: "text", required: true, help: "https://git.example.com" }],
    output: "{ what, base }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const base = await (await import("./setup")).saveGitlabAddress(str(i.base));
      const { t } = await import("@/lib/i18n/server");
      return { what: t("Reads {host}.", { host: new URL(base).host }), base };
    },
  },
  {
    name: "gitlab.signin", view: "auto",
    group: "gitlab",
    label: "Whether you're signed in to GitLab",
    summary:
      "Whether Zeff reaches your GitLab — through the token, else your session in the automation Chrome (GitLab's own \"who am I\", asked in a tab of it; nothing typed, no token made). open=true: a tab may be opened at GitLab when none is (a step's first look: the company's single sign-on often counts there at once); else only a tab already there is asked and nothing in the browser changes — what a view asks again and again while you sign in. Signed in: noted for its setup step (signedIn: { user, at }, also in gitlab.setup). state: ok | signin (not yet) | closed (no GitLab tab to ask) | error | none (no address yet).",
    input: [{ name: "open", type: "boolean", help: "A tab may be opened at GitLab when none is" }],
    output: "{ signedIn: { user, at } | null, state, error, api }",
    run: async (i) => (await import("./setup")).signinCheck(i.open === true || i.open === "true"),
  },
  {
    name: "gitlab.make-token", view: "click",
    group: "gitlab",
    label: "Make GitLab's token",
    summary:
      "Signed in to GitLab in the automation Chrome: a personal access token made there for Zeff through GitLab's own form (full access a person has — api, read_user, read_repository, write_repository, fewer when GitLab refuses one; for a year, shorter when GitLab allows less) and kept as GitLab's connection — from then on Zeff reaches GitLab through its API (quicker, no browser). Checked first; a token GitLab doesn't take changes nothing. Answers as whom, what it may do and until when — never the token. Not signed in yet: it says so.",
    input: [],
    output: "{ what, user, scopes, expires }",
    writes: true,
    needs: ["api"],
    run: async (_i, ctx) => {
      if (ctx.dryRun) return { dryRun: true, would: "make GitLab's token" };
      const r = await (await import("./setup")).makeGitlabToken();
      const { t } = await import("@/lib/i18n/server");
      return { what: t("Connected to GitLab as {user} — through its API from now on.", { user: r.user }), ...r };
    },
  },
  {
    name: "gitlab.projects", view: "auto",
    group: "gitlab",
    label: "Your GitLab projects",
    summary: "The projects you are a member of, the ones you worked on last first — by a part of their name (q). Through the token, else GitLab in the automation Chrome (sign in there first).",
    input: [{ name: "q", type: "text", help: "A part of the project's name — empty: the ones you worked on last" }],
    output: "{ projects: [{ id, path, name, ssh, http, web, branch, at, inRepos }] } — inRepos: in Repos already; one shown here may be cloned by its path alone (gitlab.clone)",
    run: async (i) => {
      const setup = await import("./setup");
      const have = new Set((await setup.gitlabSetupState()).repos.filter((r) => r.ok && r.project).map((r) => r.project));
      return { projects: (await setup.searchProjects(str(i.q))).map((p) => ({ ...p, inRepos: have.has(p.path) })) };
    },
  },
  {
    name: "gitlab.clone", view: "click",
    group: "gitlab",
    label: "Clone GitLab projects to work on",
    summary:
      "Projects cloned one after another in the background, each into <folder>/<its name> (SSH first when this computer has a key, else HTTPS; only from your GitLab; a clone there already is taken as it is) and added to Repos with the Jira board whose tickets go to it — where the agents do a ticket's work. gitlab.cloning says how far each got.",
    input: [
      { name: "projects", type: "json", required: true, help: "[{ path, ssh, http }] as gitlab.projects gives them, or the paths of ones it showed [\"group/project\"]" },
      { name: "board", type: "number", help: "The Jira board whose tickets go to them" },
      { name: "boards", type: "json", help: "A project's own board: { \"group/project\": 12 } (\"\": none) — before board=" },
      { name: "folder", type: "text", required: true, help: "A full path: the folder they are cloned into" },
    ],
    output: "{ what, queued }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const list = projectsOf(i.projects).slice(0, 50);
      const board = Number(i.board);
      const n = await (await import("./setup")).queueClones(
        list.map((p) => {
          const project = str(p.path ?? p.project);
          const own = p.board !== undefined ? boardFor({ [project]: p.board }, project) : boardFor(i.boards, project);
          return { project, ssh: str(p.ssh), http: str(p.http), ...(own !== undefined ? { board: own } : {}) };
        }),
        { board: Number.isInteger(board) && board > 0 ? board : null, folder: str(i.folder) },
      );
      const { t } = await import("@/lib/i18n/server");
      return { what: n === 1 ? t("Cloning 1 project …") : t("Cloning {n} projects …", { n }), queued: n };
    },
  },
  {
    name: "gitlab.cloning", view: "auto",
    group: "gitlab",
    label: "How far the cloning got",
    summary: "The projects gitlab.clone was given since Zeff started, each with its status (queued | cloning | ok | failed) and what happened, and whether it still runs.",
    input: [],
    output: "{ running, items: [{ project, status, text }] }",
    run: async () => (await import("./setup")).cloneProgress(),
  },
];

/** A merge request's link on your GitLab: its project and number — else an error that says why. */
async function mrOfLink(v: unknown): Promise<{ project: string; iid: number }> {
  const { gitlabMrOfUrl } = await import("@/lib/gitlab/shared");
  const { getGitlabSettings } = await import("@/lib/gitlab/store");
  const { t } = await import("@/lib/i18n/server");
  const mr = gitlabMrOfUrl(str(v));
  if (!mr) throw new Error(t("That isn't a merge request's link (…/-/merge_requests/<n>)."));
  let base = "";
  try {
    base = new URL(getGitlabSettings().baseUrl).origin;
  } catch {
    // (no address saved: the link is taken as it is)
  }
  if (base && mr.origin !== base) throw new Error(t("The merge request isn't on {base}.", { base }));
  return mr;
}

/** A merge request read from GitLab, kept with the synced ones (as your team's — one of yours stays yours): the list shows it. */
async function fetchMr(v: unknown) {
  const { project, iid } = await mrOfLink(v);
  return (await import("./setup")).readMr(project, iid);
}

export const GITLAB_FLOW_ACTIONS: FlowAction[] = [
  {
    name: "gitlab.follow-project",
    view: "click",
    group: "gitlab",
    label: "Follow a project's merge requests",
    summary: "A GitLab project (group/project, or a link into it) whose open merge requests are your team's — they show in the Team tab with the next sync, which starts now, whether or not Zeff has a repo of the project. remove=true: not any more. { ok, projects, what }.",
    input: [
      { name: "project", type: "text", required: true, help: "group/project, or a link into it" },
      { name: "remove", type: "boolean", help: "stop following it" },
    ],
    output: "{ ok, projects, what }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      if (ctx.dryRun) return { dryRun: true, would: `follow ${str(i.project)}` };
      const { t } = await import("@/lib/i18n/server");
      const sync = await import("@/lib/gitlab/sync");
      const remove = i.remove === true || i.remove === "true";
      const projects = sync.followProject(str(i.project), remove);
      // (its merge requests come with a sync of their own — started now, not waited for)
      if (!remove) void sync.syncGitlab().catch(() => undefined);
      return { ok: true, projects, what: remove ? t("{project} is not followed any more.", { project: sync.projectOfText(str(i.project)) ?? "" }) : t("{project} is followed — its open merge requests come in a moment (Team).", { project: sync.projectOfText(str(i.project)) ?? "" }) };
    },
  },
  {
    name: "gitlab.fetch-mr",
    view: "click",
    group: "gitlab",
    label: "Fetch a merge request by its link",
    summary: "Any merge request on your GitLab, by its link (…/-/merge_requests/<n>), read now and kept with the synced ones — GitLab's list shows it (as your team's, unless it is yours). Read only in GitLab. { ok, ref, key, title, state, approvedBy, what }.",
    input: [{ name: "url", type: "text", required: true, help: "https://git.example.com/group/project/-/merge_requests/12" }],
    output: "{ ok, ref, key, title, state, approvedBy, what }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      if (ctx.dryRun) return { dryRun: true, would: `fetch ${str(i.url)}` };
      const { t } = await import("@/lib/i18n/server");
      const d = await fetchMr(i.url);
      return { ok: true, ref: `!${d.iid}`, key: `mr:${d.project}!${d.iid}`, title: d.title, state: d.state, approvedBy: d.approvedBy, what: t("!{iid} fetched: {title}", { iid: d.iid, title: d.title }) };
    },
  },
  {
    name: "gitlab.review",
    view: "click",
    group: "gitlab",
    label: "Review a merge request on the agents board",
    summary:
      "A merge request (its link) onto the agents board as a review — read from GitLab first (its branches, its newest commit, who approved it), kept in GitLab's list, then as workspace.review-mr: Code Review and QA in a worktree at its newest commit, QA's screenshots and a test guide with local links, the comment for it drafted on the card and posted on your click. start=qa: Code Review skipped (a colleague reviewed it already). { ok, what, row, href, board, existing, state }.",
    input: [
      { name: "url", type: "text", required: true, help: "The merge request's link" },
      { name: "start", type: "text", help: "review (default) | qa" },
    ],
    output: "{ ok, what, row, href, board, existing, state }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      if (ctx.dryRun) return { dryRun: true, would: `review ${str(i.url)}` };
      // (at once: the card on the agents board with what the list knows — its job reads the merge request from GitLab, clones its project when
      // Zeff has no repo of it and starts its checkers, each step in the card's log; nothing here waits for GitLab)
      const { project, iid } = await mrOfLink(i.url);
      const known = (await import("@/lib/gitlab/store")).gitlabItemsByKeys([`mr:${project}!${iid}`]).get(`mr:${project}!${iid}`);
      const { reviewSent } = await import("@/plugins/workspace/flows/setup-actions");
      return reviewSent(
        { host: "gitlab", url: known?.url || str(i.url).split("#")[0], project, iid, title: known?.title || `${project}!${iid}`, author: known?.author ?? null, source: known?.branch ?? null, description: known?.body ?? null },
        i.start === "qa" ? "qa" : "review",
      );
    },
  },
  ...SETUP_ACTIONS,
  {
    name: "gitlab.reply",
    group: "gitlab",
    label: "Answer a GitLab comment",
    summary: "Writes an answer in a comment's thread in GitLab. Changes GitLab: the flow needs “send”.",
    input: [
      { name: "note", type: "text", required: true, help: "The comment: note:123 (an item's key) or its number" },
      { name: "body", type: "text", required: true, help: "The answer (Markdown)" },
    ],
    output: "{ done }",
    needs: ["send"],
    writes: true,
    run: async (i, ctx) => {
      const op = { type: "gitlab-reply" as const, note: noteOf(i.note), body: String(i.body ?? "").trim().slice(0, 8000) };
      if (!op.body) throw new Error("The answer is empty.");
      return guard(ctx, op) ?? done(await (await import("./run")).runGitlabNote(op));
    },
  },
  {
    name: "gitlab.resolve",
    group: "gitlab",
    label: "Resolve a GitLab thread",
    summary: "Marks a comment's thread resolved in GitLab. Changes GitLab: the flow needs “send”.",
    input: [{ name: "note", type: "text", required: true, help: "The comment: note:123 or its number" }],
    output: "{ done }",
    needs: ["send"],
    writes: true,
    run: async (i, ctx) => {
      const op = { type: "gitlab-resolve" as const, note: noteOf(i.note) };
      return guard(ctx, op) ?? done(await (await import("./run")).runGitlabNote(op));
    },
  },
  {
    name: "gitlab.merge",
    group: "gitlab",
    label: "Merge a merge request",
    summary: "Merges a merge request in GitLab (its project path, its number). Changes GitLab: the flow needs “send”.",
    input: [
      { name: "project", type: "text", required: true, help: "The project's path, e.g. group/app" },
      { name: "iid", type: "number", required: true, help: "The merge request's number (!167 → 167)" },
      { name: "source", type: "text", help: "Its branch (when known)" },
    ],
    output: "{ done }",
    needs: ["send"],
    writes: true,
    run: async (i, ctx) => {
      const iid = Number(String(i.iid ?? "").replace(/^!/, ""));
      if (!(iid > 0)) throw new Error("The merge request's number is missing.");
      const op = { type: "gitlab-merge" as const, project: String(i.project ?? "").trim(), iid, source: String(i.source ?? "") };
      return guard(ctx, op) ?? done(await (await import("./run")).runGitlabMerge(op));
    },
  },
  {
    name: "gitlab.settings",
    group: "gitlab",
    label: "How GitLab is set up for reading",
    summary: "Where your GitLab is (its address), how it is read (api: a token or sign-in — cdp: the automation Chrome), from when to read again (a day before the last good sync; none: everything), and the projects whose open merge requests are your team's (teamProjects: those of the repos you set up — the reader's teamProjects).",
    input: [],
    output: "{ baseUrl, via, sinceIso, teamProjects }",
    run: async () => {
      const { getGitlabSettings } = await import("@/lib/gitlab/store");
      const { driverOf } = await import("@/lib/connectors/store");
      const s = getGitlabSettings();
      const teamProjects = await (await import("@/lib/gitlab/sync")).teamProjectsOf();
      return { baseUrl: s.baseUrl.replace(/\/+$/, ""), via: driverOf("gitlab"), sinceIso: s.lastOk && s.lastSyncAt ? new Date(new Date(s.lastSyncAt).getTime() - 864e5).toISOString() : "", teamProjects };
    },
  },
  {
    name: "gitlab.keep",
    group: "gitlab",
    label: "Keep what was read from GitLab",
    summary: "Merge requests, comments and branches a reader brought, kept — and what the todos and the work do with them (merges waiting for an approval, the buttons on todos, the branches as context); how the sync went is noted for the GitLab page. team: the projects whose open merge requests the reader read whole (its `team`) — the team's merge requests of these it didn't bring are gone. Needs the flow's sync permission for gitlab.",
    input: [{ name: "items", type: "json", required: true }, { name: "team", type: "json" }, { name: "ok", type: "boolean" }, { name: "message", type: "text" }],
    output: "{ ok, message }",
    writes: true,
    needs: ["sync"],
    run: async (i, ctx) => {
      if (!(ctx.perms.sync ?? []).includes("gitlab")) throw new Error("This flow may not keep GitLab's items — grant “gitlab” under the flow's permissions (sync).");
      if (ctx.dryRun) return { ok: true, message: "dry run" };
      const sync = await import("@/lib/gitlab/sync");
      const { clearAttention, needsSignIn, raiseLogin } = await import("@/lib/attention");
      const { t } = await import("@/lib/i18n/server");
      // (a failure the reader had: noted — a sign-in it wants asked of you)
      if (i.ok === false || i.ok === "false") {
        const message = String(i.message ?? "").slice(0, 300);
        if (needsSignIn(message) && !/reachable/i.test(message)) raiseLogin("gitlab", message);
        return sync.recordGitlabSync(false, message);
      }
      const r = await sync.keepGitlabItems(Array.isArray(i.items) ? (i.items as never[]) : [], { team: Array.isArray(i.team) ? (i.team as unknown[]).map(String) : undefined });
      clearAttention("login:gitlab");
      return sync.recordGitlabSync(true, t("{added} new · {total} in all", { added: r.added, total: r.total }));
    },
  },
  {
    name: "gitlab.sync",
    group: "gitlab",
    label: "Sync GitLab",
    summary: "Reads the merge requests, comments and branches from GitLab now — what GitLab's app shows.",
    input: [],
    output: "{ done }",
    writes: true,
    needs: ["api"],
    run: async (_i, ctx) => {
      if (ctx.dryRun) return { dryRun: true, would: "sync" };
      const r = await (await import("@/lib/sync/registry")).syncAndWait("gitlab");
      if (!r.lastOk) throw new Error(r.lastMessage ?? "The sync failed.");
      return { done: r.lastMessage ?? "" };
    },
  },
];
