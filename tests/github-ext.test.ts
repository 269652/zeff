import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

setupTempData();

/**
 * The GitHub connector (zeff-plugins/plugins/github-ext), against a GitHub kept in memory with made-up repositories: what needs you
 * becomes todos that show their pull request or issue, and they settle by themselves — merged, closed, reviewed, green again, answered,
 * no longer yours. A failed read settles nothing; a refused token asks for a new one. A project board becomes a Workspace board with
 * GitHub's columns; a card dropped into another column is moved on GitHub — the plugin's only write, and only then.
 */
const skip = skipWithoutRepo("github-ext");

type Comment = { id: number; user: string; body: string; created_at: string };
type Item = { repo: string; number: number; title: string; body?: string; user: string; pr: boolean; state: "open" | "closed"; merged?: boolean; reviewers?: string[]; assignee?: string; failing?: boolean; reviews?: string[]; comments?: Comment[]; created_at?: string; branch?: string };
type Card = { id: string; option: string | null; content: { __typename: string; title: string; url?: string; number?: number; state?: string; repository?: { nameWithOwner: string }; assignees?: { nodes: { login: string }[] } } };
type Board = { id: string; title: string; url: string; fieldId: string; options: { id: string; name: string }[]; cards: Card[] };

const ME = "me-test";
const gh = {
  items: [] as Item[],
  boards: {} as Record<string, Board>,
  token: "ghp_test",
  down: new Set<string>(),
  calls: [] as string[],
  writes: [] as unknown[],
  mayWrite: false,
  scopes: "repo, read:org, project",
};
const realFetch = globalThis.fetch;
const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const issueOf = (i: Item) => ({
  number: i.number,
  title: i.title,
  body: i.body ?? "",
  user: { login: i.user },
  state: i.state,
  html_url: `https://github.example/${i.repo}/${i.pr ? "pull" : "issues"}/${i.number}`,
  repository_url: `https://api.github.com/repos/${i.repo}`,
  updated_at: "2026-03-01T08:00:00Z",
  created_at: i.created_at ?? daysAgo(40),
  ...(i.pr ? { pull_request: { merged_at: i.merged ? "2026-03-02T08:00:00Z" : null } } : {}),
});
const mentionsMe = (i: Item) => [i.body ?? "", ...(i.comments ?? []).map((c) => c.body)].some((b) => b.includes(`@${ME}`));

function graphql(body: { query: string; variables: Record<string, unknown> }): Response {
  const q = body.query;
  const v = body.variables;
  if (q.includes("updateProjectV2ItemFieldValue")) {
    assert.ok(gh.mayWrite, "a write to GitHub only when a card is dropped");
    gh.writes.push(v);
    const board = Object.values(gh.boards).find((b) => b.id === v.project)!;
    const card = board.cards.find((c) => c.id === v.item)!;
    assert.equal(v.field, board.fieldId);
    card.option = String(v.option);
    return json({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: card.id } } } });
  }
  if (q.includes("viewer")) {
    // The board picker: your boards, and an organization's that the token may not read (single sign-on) — said, the rest listed.
    const mine = Object.entries(gh.boards).filter(([part]) => part.startsWith(`users/${ME}/`));
    const node = ([part, b]: [string, Board]) => ({ number: Number(part.split("/")[2]), title: b.title, url: b.url, closed: false, updatedAt: "2026-12-01T00:00:00Z", items: { totalCount: b.cards.length } });
    const orgs = Object.entries(gh.boards).filter(([part]) => part.startsWith("orgs/acme/"));
    return json({
      data: { viewer: { login: ME, projectsV2: { nodes: mine.map(node) }, organizations: { nodes: [{ login: "acme", projectsV2: { nodes: orgs.map(node) } }, { login: "sso-org", projectsV2: null }] } } },
      errors: [{ message: "Resource protected by organization SAML enforcement." }],
    });
  }
  const owner = q.includes("organization(login") ? "organization" : "user";
  const board = gh.boards[`${owner === "user" ? "users" : "orgs"}/${v.login}/${v.number}`];
  if (!board) return json({ data: { [owner]: { projectV2: null } }, errors: [{ message: "Could not resolve to a ProjectV2" }] });
  const field = { id: board.fieldId, name: "Status", options: board.options };
  const items = {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: board.cards.map((c) => ({
      id: c.id,
      type: c.content.__typename === "DraftIssue" ? "DRAFT_ISSUE" : c.content.__typename === "Issue" ? "ISSUE" : "PULL_REQUEST",
      createdAt: daysAgo(3),
      updatedAt: daysAgo(1),
      content: c.content,
      fieldValueByName: c.option ? { optionId: c.option, name: board.options.find((o) => o.id === c.option)!.name } : null,
    })),
  };
  return json({ data: { [owner]: { projectV2: { id: board.id, title: board.title, url: board.url, field, ...(q.includes("items(") ? { items } : {}) } } } });
}

function fakeGitHub(input: string | URL, init?: RequestInit): Response {
  const url = new URL(String(input));
  assert.equal(url.hostname, "api.github.com", "only GitHub's API");
  const method = String(init?.method ?? "GET");
  gh.calls.push(`${method} ${url.pathname}${url.search}`);
  if (new Headers(init?.headers).get("authorization") !== `Bearer ${gh.token}`) return json({ message: "Bad credentials" }, 401);
  if (url.pathname === "/graphql") {
    assert.equal(method, "POST");
    return graphql(JSON.parse(String(init?.body)));
  }
  const posted = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/.exec(url.pathname);
  if (posted && method === "POST") {
    assert.ok(gh.mayWrite, "a comment only on your click");
    gh.writes.push({ comment: `${posted[1]}#${posted[2]}`, body: (JSON.parse(String(init?.body)) as { body: string }).body });
    return json({ id: 9001, html_url: `https://github.com/${posted[1]}/pull/${posted[2]}#issuecomment-9001` }, 201);
  }
  assert.equal(method, "GET", "REST: reads only");
  if (url.pathname === "/user") return new Response(JSON.stringify({ login: ME, name: "Me Test", avatar_url: "https://avatars.example/me.png", html_url: "https://github.example/me-test" }), { status: 200, headers: { "content-type": "application/json", "x-oauth-scopes": gh.scopes } });
  if (url.pathname === "/search/issues") {
    const q = url.searchParams.get("q") ?? "";
    const kind = q.includes("review-requested:@me") ? "review" : q.includes("assignee:@me") ? "assigned" : q.includes("mentions:@me") ? "mentioned" : q.includes("status:failure") ? "checks" : q.includes("author:@me") ? "mine" : q.includes("involves:@me") ? "involves" : "repos";
    if (gh.down.has(kind)) return json({ message: "Server Error" }, 500);
    const open = gh.items.filter((i) => i.state === "open");
    const found =
      kind === "review"
        ? open.filter((i) => i.pr && i.reviewers?.includes(ME))
        : kind === "assigned"
          ? open.filter((i) => i.assignee === ME)
          : kind === "mentioned"
            ? open.filter(mentionsMe)
            : kind === "mine"
              ? open.filter((i) => i.pr && i.user === ME)
              : kind === "involves"
                ? gh.items.filter((i) => i.pr && (i.user === ME || i.reviewers?.includes(ME) || i.assignee === ME))
                : kind === "repos"
                  ? open.filter((i) => i.pr && [...q.matchAll(/repo:(\S+)/g)].some((r) => r[1] === i.repo))
                  : open.filter((i) => i.pr && i.user === ME && i.failing);
    return json({ total_count: found.length, incomplete_results: false, items: found.map(issueOf) });
  }
  let m = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/.exec(url.pathname);
  if (m) {
    const i = gh.items.find((x) => x.repo === m![1] && x.number === Number(m![2]));
    const since = url.searchParams.get("since") ?? "";
    return json((i?.comments ?? []).filter((c) => c.created_at >= since).map((c) => ({ id: c.id, user: { login: c.user }, body: c.body, created_at: c.created_at, html_url: `https://github.example/${m![1]}/issues/${m![2]}#issuecomment-${c.id}` })));
  }
  m = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(url.pathname);
  if (m) {
    const i = gh.items.find((x) => x.repo === m![1] && x.number === Number(m![2]));
    return i ? json(issueOf(i)) : json({ message: "Not Found" }, 404);
  }
  m = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(url.pathname);
  if (m) {
    const i = gh.items.find((x) => x.repo === m![1] && x.number === Number(m![2]) && x.pr);
    if (!i) return json({ message: "Not Found" }, 404);
    return json({ ...issueOf(i), html_url: `https://github.com/${i.repo}/pull/${i.number}`, head: { ref: i.branch ?? `feature/${i.number}`, sha: "0123456789abcdef0123456789abcdef01234567" }, base: { ref: "main" }, draft: false, merged_at: i.merged ? "2026-03-02T08:00:00Z" : null });
  }
  m = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/reviews$/.exec(url.pathname);
  if (m) {
    const i = gh.items.find((x) => x.repo === m![1] && x.number === Number(m![2]));
    return json((i?.reviews ?? []).map((login, n) => ({ id: n + 1, user: { login }, state: "APPROVED" })));
  }
  return json({ message: "Not Found" }, 404);
}

const FLOWS = ["github.sync", "github.sync-boards", "github.move-card", "github.review", "github.pr-comment"];

before(async () => {
  if (skip) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-github-ext-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("github-ext"), path.join(dir, "github-ext"), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  await import("@/plugins/workspace/server");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("github-ext", true);
  (await import("@/lib/ext/plugin-settings")).saveSettings("github-ext", reg.getPlugin("github-ext")!.manifest, { GITHUB_TOKEN: "ghp_test", GITHUB_BOARDS: "https://github.com/users/me-test/projects/1, and not a board" });
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => fakeGitHub(input, init)) as typeof fetch;
  // The package installed, its flows allowed what they ask (as “install and allow” does) — run by hand here, not by their schedules.
  const life = await import("@/plugins/workspace/package-life");
  const pkg = await life.offeredPackage("github-ext");
  assert.ok(pkg, "the plugin brings its package");
  await life.installTracked(pkg!, null, { allow: true });
  const flows = await import("@/plugins/workspace/flows/store");
  const sync = flows.flowByName("github.sync")!;
  assert.deepEqual(sync.permissions?.commands, ["login.notice", "todos.add-by-ref", "todos.settle-by-ref"], "just the commands it uses — not api");
  for (const name of FLOWS) {
    const f = flows.flowByName(name)!;
    assert.ok(f, name);
    assert.equal(f.permissions?.api, undefined, `${name}: not api`);
    flows.saveFlow(f.pageId, { ...f, triggers: [] });
  }
});
after(() => {
  globalThis.fetch = realFetch;
});

type SyncOut = { ok: boolean; message: string; added: number; done: number; dismissed: number };
const runIt = async (name: string): Promise<Record<string, unknown>> => {
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const r = await runFlow(name, {});
  assert.equal(r.status, "done", r.error ?? JSON.stringify(r.output));
  return r.output as Record<string, unknown>;
};
const sync = async () => (await runIt("github.sync")) as unknown as SyncOut;
const todo = async (ref: string) => (await import("@/lib/todos/store")).todoByRef(ref);
const todosLike = async (prefix: string) => (await import("@/lib/todos/store")).listTodos({ status: "all" }).filter((t) => t.refs.some((r) => r.startsWith(prefix)));

test("what needs you on GitHub becomes todos that show their pull request or issue — once each", { skip }, async () => {
  gh.items = [
    { repo: "acme/web", number: 12, title: "Fix the login redirect", body: "<!-- template -->\nRedirects back to the page you came from.", user: "a-colleague", pr: true, state: "open", reviewers: [ME] },
    { repo: "acme/web", number: 31, title: "Faster search", user: "a-colleague", pr: true, state: "open", reviewers: [ME] },
    { repo: "acme/web", number: 32, title: "New icons", user: "a-colleague", pr: true, state: "open", reviewers: [ME] },
    { repo: "acme/api", number: 7, title: "Rate limit the export", user: "someone", pr: false, state: "open", assignee: ME },
    { repo: "acme/web", number: 20, title: "Upgrade the router", user: ME, pr: true, state: "open", failing: true },
    { repo: "acme/web", number: 21, title: "Not mine", user: "someone", pr: true, state: "open" },
  ];
  const out = await sync();
  assert.equal(out.ok, true);
  assert.equal(out.added, 5, JSON.stringify(out));
  assert.match(out.message, /3 to review · 1 assigned · 1 with failing checks · 0 mentions to answer/);

  const review = await todo("github:review:acme/web#12");
  assert.ok(review, "a review asked of you");
  assert.equal(review.text, "Review: Fix the login redirect (acme/web#12)");
  assert.equal(review.source, "GitHub · review requested");
  assert.equal((await todo("github:assigned:acme/api#7"))?.source, "GitHub · assigned");
  assert.equal((await todo("github:checks:acme/web#20"))?.text, "Fix the failing checks: Upgrade the router (acme/web#20)");
  assert.equal(await todo("github:review:acme/web#21"), undefined, "nothing of others'");

  const { todoSources } = await import("@/lib/todos/sources");
  const card = todoSources([review], [])["github:review:acme/web#12"];
  assert.equal(card?.source, "item");
  if (card?.source !== "item") return;
  assert.deepEqual(
    { site: card.item.site, title: card.item.title, url: card.item.url, author: card.item.author, state: card.item.state, excerpt: card.item.excerpt },
    { site: "GitHub", title: "Fix the login redirect", url: "https://github.example/acme/web/pull/12", author: "a-colleague", state: "review requested", excerpt: "Redirects back to the page you came from." },
    "its card: where, what, who, its first lines without the template's comment, a link",
  );

  const again = await sync();
  assert.equal(again.added, 0, "once per ref");
  assert.equal(again.done + again.dismissed, 0);
});

test("they settle by themselves: merged, reviewed, green → done; review request removed, unassigned → taken away", { skip }, async () => {
  const set = (repo: string, number: number, patch: Partial<Item>) => Object.assign(gh.items.find((i) => i.repo === repo && i.number === number)!, patch);
  set("acme/web", 12, { state: "closed", merged: true });
  set("acme/web", 31, { reviewers: [], reviews: [ME] });
  set("acme/web", 32, { reviewers: [] });
  set("acme/api", 7, { assignee: undefined });
  set("acme/web", 20, { failing: false });
  gh.items.push({ repo: "acme/api", number: 8, title: "Document the export", user: "someone", pr: false, state: "open", assignee: ME });
  const out = await sync();
  assert.deepEqual({ added: out.added, done: out.done, dismissed: out.dismissed }, { added: 1, done: 3, dismissed: 2 }, JSON.stringify(out));
  const status = async (ref: string) => (await todo(ref))?.status;
  assert.equal(await status("github:review:acme/web#12"), "done");
  assert.equal(await status("github:review:acme/web#31"), "done", "you reviewed it");
  assert.equal(await status("github:review:acme/web#32"), "dismissed", "the request was taken back");
  assert.equal(await status("github:assigned:acme/api#7"), "dismissed");
  assert.equal(await status("github:checks:acme/web#20"), "done");
  const { todoSources } = await import("@/lib/todos/sources");
  const merged = todoSources([(await todo("github:review:acme/web#12"))!], [])["github:review:acme/web#12"];
  assert.equal(merged?.source === "item" && merged.item.state, "merged", "its card says what became of it");

  const { setTodoStatus } = await import("@/lib/todos/store");
  setTodoStatus((await todo("github:assigned:acme/api#8"))!.id, "dismissed");
  assert.equal((await sync()).added, 0, "one you took away stays away while it is open");
  setTodoStatus((await todo("github:assigned:acme/api#8"))!.id, "open");
});

test("a mention is a todo until you answer it; a new mention after your answer is a new todo; an old one makes none", { skip }, async () => {
  gh.items.push(
    { repo: "acme/api", number: 40, title: "Export format", user: "someone", pr: false, state: "open", comments: [{ id: 901, user: "a-colleague", body: `@${ME} which format do we need?`, created_at: daysAgo(2) }] },
    { repo: "acme/api", number: 41, title: "Old thread", user: "someone", pr: false, state: "open", comments: [{ id: 902, user: "a-colleague", body: `@${ME} ping`, created_at: daysAgo(60) }] },
    { repo: "acme/api", number: 42, title: "Not you", user: "someone", pr: false, state: "open", comments: [{ id: 903, user: "a-colleague", body: `@${ME}-bot ping`, created_at: daysAgo(1) }] },
  );
  const first = await sync();
  assert.match(first.message, /1 mentions to answer/);
  const ask = await todo("github:mentioned:acme/api#40@901");
  assert.ok(ask, "the mention's todo");
  assert.equal(ask.text, "Answer a-colleague: Export format (acme/api#40)");
  assert.equal(ask.source, "GitHub · mentioned");
  const { todoSources } = await import("@/lib/todos/sources");
  const card = todoSources([ask], [])[ask.refs[0]];
  assert.equal(card?.source === "item" && card.item.url, "https://github.example/acme/api/issues/40#issuecomment-901", "it opens the comment");
  assert.equal(card?.source === "item" && card.item.excerpt, `@${ME} which format do we need?`);
  assert.equal((await todosLike("github:mentioned:acme/api#41")).length, 0, "a mention older than 30 days: none");
  assert.equal((await todosLike("github:mentioned:acme/api#42")).length, 0, "another name that starts like yours: none");

  const thread = gh.items.find((i) => i.number === 40)!;
  thread.comments!.push({ id: 904, user: ME, body: "CSV, please.", created_at: daysAgo(1) });
  const answered = await sync();
  assert.equal(answered.done, 1, JSON.stringify(answered));
  assert.equal((await todo("github:mentioned:acme/api#40@901"))?.status, "done", "answered");

  thread.comments!.push({ id: 905, user: "a-colleague", body: `Thanks @${ME} — and the encoding?`, created_at: new Date().toISOString() });
  const next = await sync();
  assert.equal(next.added, 1);
  assert.equal((await todo("github:mentioned:acme/api#40@905"))?.status, "open", "a new mention: a new todo");
  assert.equal((await sync()).added, 0, "once");
});

test("a failed read settles nothing; a refused token asks for a new one; the page draws what the last sync saw", { skip }, async () => {
  gh.down.add("assigned");
  Object.assign(gh.items.find((i) => i.repo === "acme/api" && i.number === 8)!, { assignee: undefined });
  const out = await sync();
  assert.equal(out.ok, false);
  assert.match(out.message, /didn't answer for assigned/);
  assert.equal((await todo("github:assigned:acme/api#8"))?.status, "open", "not settled on a failed read");
  gh.down.clear();

  gh.token = "ghp_other";
  const refused = await sync();
  assert.equal(refused.ok, false);
  assert.match(refused.message, /sign in again/);
  const { listAttention } = await import("@/lib/attention");
  const notice = (await listAttention()).find((a) => a.key === "login:github");
  assert.ok(notice, "a sign-in notice");
  assert.match(String((notice as { body?: string }).body), /token was refused: make a new one/, "it says to renew the token — not to sign in in a browser");
  assert.doesNotMatch(String((notice as { body?: string }).body), /automation Chrome/);
  assert.equal((await todo("github:assigned:acme/api#8"))?.status, "open", "nothing settled without a read");
  gh.token = "ghp_test";
  const fine = await sync();
  assert.equal(fine.ok, true);
  assert.equal((await todo("github:assigned:acme/api#8"))?.status, "dismissed", "settled once GitHub answers");
  assert.ok(!(await listAttention()).some((a) => a.key === "login:github"), "the notice goes once it works");

  const pkg = JSON.parse(fs.readFileSync(path.join(repoPlugin("github-ext"), "github.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const { renderView } = await import("@/plugins/workspace/view-template");
  const { viewMay } = await import("@/os/rights");
  const blocks = pkg.blocks.map((b) => ({ params: [], description: "", ...b.def }));
  const counts = { review: 1, assigned: 2, checks: 0, mentioned: 1 };
  const account = { tokenSet: true, connected: true, login: ME, signedIn: "Signed in as @me-test", avatar: "https://avatars.example/me.png", boardsReadOnly: true };
  const picker = { ok: true, message: "Some boards couldn't be read", projects: [{ part: "users/me-test/1", owner: ME, title: "Roadmap", url: "https://github.example/users/me-test/projects/1", cards: 3, closed: false, chosen: true }] };
  const states: [string, Record<string, unknown>, Record<string, string>][] = [
    ["the wizard (no token)", { s: { tokenSet: false, boardsSet: false, ...counts, boards: [] } }, {}],
    ["the dashboard, boards to pick", { s: { tokenSet: true, boardsSet: false, ...counts, boards: [] }, a: account, p: picker }, {}],
    ["the dashboard with boards, the picker and the token dialog open", { s: { tokenSet: true, boardsSet: true, ...counts, boards: [{ part: "users/me-test/1", title: "Roadmap", url: "https://github.example/users/me-test/projects/1", database: 7, syncedAt: new Date().toISOString() }] }, a: { ...account, refused: true }, p: picker }, { pick: "true", swap: "true" }],
    ["the dashboard, your team's pull requests — one sent to review", { s: { tokenSet: true, boardsSet: false, ...counts, boards: [] }, a: account, p: picker, prs: { ok: true, message: "0 to review · 0 yours · 2 of your team", counts: { review: 0, mine: 0, team: 2 }, items: [{ key: "acme/web#40", kind: "team", repo: "acme/web", number: 40, ref: "#40", title: "Dark mode", author: "a-colleague", status: "open", url: "https://github.com/acme/web/pull/40", updatedAt: new Date().toISOString() }, { key: "acme/web#42", kind: "team", repo: "acme/web", number: 42, ref: "#42", title: "Draft thing", author: "a-colleague", status: "draft", url: "https://github.com/acme/web/pull/42", updatedAt: new Date().toISOString() }] }, jobs: { state: { "https://github.com/acme/web/pull/40": "QA" }, href: { "https://github.com/acme/web/pull/40": "/workspace/9" } } }, { prkind: "team" }],
  ];
  for (const b of pkg.blocks) {
    for (const [what, data, state] of states) {
      const r = renderView(b.def.template, { rows: [], props: [], titleName: "Name", state, app: {}, data, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks: blocks as never });
      assert.deepEqual(r.errors, [], `${b.def.name}: ${what}`);
      const drawn = JSON.stringify(r.nodes ?? r);
      if (what.startsWith("the wizard")) assert.match(drawn, /Create token on GitHub/, "the wizard: make a token, paste it");
      else assert.doesNotMatch(drawn, /Connect GitHub/, "a token is set: no wizard");
      if (what.includes("pull requests")) {
        assert.match(drawn, /"#40"," ","Dark mode"/);
        assert.match(drawn, /"href":"\/workspace\/9"},"c":\[{"t":"chip","a":{"color":"purple"},"c":\["🤖 ","QA"\]/, "where the job sent stands, linked to its card");
        assert.equal((drawn.match(/start=qa/g) ?? []).length, 3, "QA only: for the link and on each one");
        assert.match(drawn, /Draft/);
      }
    }
    for (const m of b.def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), `${b.def.name}: a view can't read ${m[1]}`);
    for (const m of b.def.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), `${b.def.name}: a button can't do ${m[1]}`);
  }
});

test("a project board becomes a Workspace board with GitHub's columns; a card dropped into another column is moved on GitHub — the only write", { skip }, async () => {
  gh.boards["users/me-test/1"] = {
    id: "PVT_board1",
    title: "Roadmap",
    url: "https://github.example/users/me-test/projects/1",
    fieldId: "PVTSSF_status",
    options: [
      { id: "opt-todo", name: "Todo" },
      { id: "opt-doing", name: "In Progress" },
      { id: "opt-done", name: "Done" },
    ],
    cards: [
      { id: "PVTI_a", option: "opt-todo", content: { __typename: "Issue", title: "Export as CSV", url: "https://github.example/acme/api/issues/40", number: 40, state: "OPEN", repository: { nameWithOwner: "acme/api" }, assignees: { nodes: [{ login: ME }] } } },
      { id: "PVTI_b", option: "opt-doing", content: { __typename: "PullRequest", title: "Faster search", url: "https://github.example/acme/web/pull/31", number: 31, state: "MERGED", repository: { nameWithOwner: "acme/web" }, assignees: { nodes: [] } } },
      { id: "PVTI_c", option: null, content: { __typename: "DraftIssue", title: "An idea" } },
    ],
  };
  gh.writes = [];
  const out = await runIt("github.sync-boards");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.match(String(out.message), /1 boards mirrored/);
  assert.equal(gh.writes.length, 0, "mirroring only reads");

  const { getPref } = await import("@/lib/prefs");
  const db = getPref<number | null>("ext.mirror.github-ext.projects#users/me-test/1", null)!;
  assert.ok(db, "the board's database");
  const ws = await import("@/plugins/workspace/store");
  const d = ws.getDatabase(db)!;
  assert.equal(d.page.title, "Roadmap");
  const board = d.schema.views.find((v) => v.type === "board")!;
  assert.equal(board.groupBy, "status", "a board by GitHub's Status");
  assert.deepEqual(d.schema.properties.find((p) => p.id === "status")!.options!.map((o) => o.name), ["Todo", "In Progress", "Done"], "GitHub's columns in GitHub's order");
  const rows = ws.rawRows(db);
  const statusOf = (key: string) => {
    const r = rows.find((x) => x.cells.key === key)!;
    return d.schema.properties.find((p) => p.id === "status")!.options!.find((o) => o.id === r.cells.status)?.name ?? null;
  };
  assert.equal(rows.length, 3);
  assert.equal(statusOf("PVTI_a"), "Todo");
  assert.equal(statusOf("PVTI_c"), null, "a draft without a column: “No value”");
  const csv = rows.find((x) => x.cells.key === "PVTI_a")!;
  assert.equal(csv.title, "Export as CSV");
  assert.equal(csv.cells.ref, "acme/api#40");
  assert.equal(csv.cells.url, "https://github.example/acme/api/issues/40");
  assert.equal(csv.cells.assignees, ME);

  const status = await (await import("@/plugins/workspace/lambdas/run")).runLambda((await import("@/plugins/workspace/lambdas/store")).getLambda("github.status")!, {}, {});
  assert.ok(status.ok, JSON.stringify(status));
  assert.deepEqual((status.ok ? (status.result as { boards: unknown[] }).boards : []).map((b) => (b as { database: unknown }).database), [db], "the page lists the board, with its database");

  // Your drag: moved on GitHub, then the board mirrored again — the card is in its new column.
  gh.mayWrite = true;
  const done = d.schema.properties.find((p) => p.id === "status")!.options!.find((o) => o.name === "Done")!.id;
  const { moveMirroredCardAction } = await import("@/plugins/workspace/actions/flows");
  const moved = await moveMirroredCardAction(csv.id, done);
  gh.mayWrite = false;
  assert.equal(moved.ok, true, moved.ok ? "" : moved.error);
  assert.equal(moved.ok && moved.message, "Moved to “Done” on GitHub.");
  assert.deepEqual(gh.writes, [{ project: "PVT_board1", item: "PVTI_a", field: "PVTSSF_status", option: "opt-done" }]);
  const after2 = ws.rawRows(db).find((x) => x.cells.key === "PVTI_a")!;
  assert.equal(d.schema.properties.find((p) => p.id === "status")!.options!.find((o) => o.id === after2.cells.status)?.name, "Done", "mirrored again: in its new column");

  // GitHub's columns change: the board follows on the next sync.
  gh.boards["users/me-test/1"].options.splice(1, 0, { id: "opt-review", name: "In Review" });
  await runIt("github.sync-boards");
  assert.deepEqual(ws.getDatabase(db)!.schema.properties.find((p) => p.id === "status")!.options!.map((o) => o.name), ["Todo", "In Review", "In Progress", "Done"]);
});

test("the page's board picker: your boards and your organizations' (one it can't read said); a board picked is mirrored at once, one dropped no longer", { skip }, async () => {
  const { runLambda } = await import("@/plugins/workspace/lambdas/run");
  const { getLambda } = await import("@/plugins/workspace/lambdas/store");
  const lam = async <T>(name: string): Promise<T> => {
    const r = await runLambda(getLambda(name)!, {}, {});
    assert.ok(r.ok, JSON.stringify(r));
    return (r.ok ? r.result : null) as T;
  };
  gh.boards["orgs/acme/2"] = {
    id: "PVT_board2",
    title: "Team plan",
    url: "https://github.example/orgs/acme/projects/2",
    fieldId: "PVTSSF_s2",
    options: [
      { id: "o-a", name: "Backlog" },
      { id: "o-b", name: "Shipped" },
    ],
    cards: [{ id: "PVTI_x", option: "o-a", content: { __typename: "DraftIssue", title: "Plan Q1" } }],
  };
  const listed = await lam<{ ok: boolean; message: string; projects: { part: string; title: string; chosen: boolean; cards: number }[] }>("github.projects");
  assert.deepEqual(
    listed.projects.map((p) => [p.part, p.title, p.cards, p.chosen]),
    [
      ["users/me-test/1", "Roadmap", 3, true],
      ["orgs/acme/2", "Team plan", 1, false],
    ],
    "yours and your organization's; the one linked in the settings is mirrored already",
  );
  assert.match(listed.message, /SAML/, "an organization it can't read is said — the rest listed");

  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const { getPref } = await import("@/lib/prefs");
  const ws = await import("@/plugins/workspace/store");
  const pick = async (part: string, on: boolean) => {
    const r = await runFlow("github.choose-board", { part, on });
    assert.equal(r.status, "done", r.error ?? JSON.stringify(r.output));
  };
  await pick("orgs/acme/2", true);
  const db2 = getPref<number | null>("ext.mirror.github-ext.projects#orgs/acme/2", null)!;
  assert.ok(db2, "picked: mirrored at once");
  assert.deepEqual(ws.getDatabase(db2)!.schema.properties.find((p) => p.id === "status")!.options!.map((o) => o.name), ["Backlog", "Shipped"]);
  const boardsNow = async () => (await lam<{ boards: { part: string }[] }>("github.status")).boards.map((b) => b.part).sort();
  assert.deepEqual(await boardsNow(), ["orgs/acme/2", "users/me-test/1"]);
  assert.equal((await lam<{ projects: { part: string; chosen: boolean }[] }>("github.projects")).projects.find((p) => p.part === "orgs/acme/2")?.chosen, true);
  await pick("orgs/acme/2", false);
  assert.deepEqual(await boardsNow(), ["users/me-test/1"], "dropped: no longer on the page");
  await runIt("github.sync-boards");
  assert.deepEqual(await boardsNow(), ["users/me-test/1"], "and not mirrored again");

  const me = await lam<{ connected: boolean; login: string; signedIn: string; canMove: boolean; boardsReadOnly: boolean }>("github.account");
  assert.deepEqual({ c: me.connected, l: me.login, s: me.signedIn, m: me.canMove, r: me.boardsReadOnly }, { c: true, l: ME, s: "Signed in as @me-test", m: true, r: false });
  gh.scopes = "repo, read:project";
  assert.equal((await lam<{ boardsReadOnly: boolean }>("github.account")).boardsReadOnly, true, "a token that can't move cards: said");
  gh.scopes = "repo, read:org, project";
});

test("a plugin's page keeps a setting itself — a pasted token sealed, never said back — and tells which are set; only a click may keep one", { skip }, async () => {
  const { viewMay } = await import("@/os/rights");
  assert.equal(viewMay("plugin.save-setting", "click"), true);
  assert.equal(viewMay("plugin.save-setting", "view"), false, "never by a view by itself");
  assert.equal(viewMay("plugin.settings-state", "view"), true);
  const { doViewAction } = await import("@/plugins/workspace/flows/view-actions");
  const { pluginSettings } = await import("@/lib/ext/plugin-settings");
  const reg = await import("@/lib/ext/registry");
  const manifest = reg.getPlugin("github-ext")!.manifest;
  const saved = await doViewAction("plugin.save-setting", { plugin: "github-ext", key: "GITHUB_TOKEN", value: " ghp_pasted " });
  assert.ok(!JSON.stringify(saved).includes("ghp_pasted"), "the token isn't said back");
  assert.equal(pluginSettings("github-ext", manifest).GITHUB_TOKEN, "ghp_pasted", "kept, trimmed");
  const state = (await doViewAction("plugin.settings-state", { plugin: "github-ext" }, { auto: true })) as { set: Record<string, boolean>; complete: boolean };
  assert.deepEqual({ token: state.set.GITHUB_TOKEN, complete: state.complete }, { token: true, complete: true });
  assert.ok(!JSON.stringify(state).includes("ghp_pasted"));
  await assert.rejects(doViewAction("plugin.save-setting", { plugin: "github-ext", key: "NOT_A_SETTING", value: "x" }), /has no setting/);
  await assert.rejects(doViewAction("plugin.save-setting", { plugin: "github-ext", key: "GITHUB_TOKEN", value: "  " }), /paste it first/);
  await assert.rejects(doViewAction("plugin.save-setting", { plugin: "no-such-plugin", key: "X", value: "x" }), /no plugin/);
  await assert.rejects(doViewAction("plugin.save-setting", { plugin: "github-ext", key: "GITHUB_TOKEN", value: "x" }, { auto: true }), "not without a click");
  await doViewAction("plugin.save-setting", { plugin: "github-ext", key: "GITHUB_TOKEN", clear: true });
  assert.equal(((await doViewAction("plugin.settings-state", { plugin: "github-ext" }, { auto: true })) as { set: Record<string, boolean> }).set.GITHUB_TOKEN, false, "disconnected");
  await doViewAction("plugin.save-setting", { plugin: "github-ext", key: "GITHUB_TOKEN", value: "ghp_test" });
});

test("a pull request — waiting for your review, yours, your team's, any by its link — goes to the agents board for Code Review and QA with one click; their review is posted on GitHub on your click only", { skip }, async () => {
  gh.items.push(
    { repo: "acme/web", number: 40, title: "Dark mode", body: "Adds a dark theme.", user: "a-colleague", pr: true, state: "open", branch: "feature/dark-mode", reviews: ["b-colleague"] },
    { repo: "acme/web", number: 41, title: "My own change", user: ME, pr: true, state: "open" },
    { repo: "other/elsewhere", number: 3, title: "Not the team's", user: "someone", pr: true, state: "open" },
  );
  const { getLambda } = await import("@/plugins/workspace/lambdas/store");
  const { runLambda } = await import("@/plugins/workspace/lambdas/run");
  const listed = await runLambda(getLambda("github.prs")!, {});
  assert.ok(listed.ok, listed.ok ? "" : listed.error);
  const out = (listed as { result: { ok: boolean; items: { key: string; kind: string; status: string; url: string }[] } }).result;
  assert.equal(out.ok, true);
  const kinds = Object.fromEntries(out.items.map((i) => [i.key, i.kind]));
  assert.equal(kinds["acme/web#41"], "mine");
  assert.equal(kinds["acme/web#40"], "team", "the open pull requests of a repository you took part in: your team's");
  assert.equal(kinds["other/elsewhere#3"], undefined, "not of a repository you work in");
  assert.equal(new Set(out.items.map((i) => i.key)).size, out.items.length, "each once");

  // One click (QA only — a colleague approved the code): on the agents board as a review, how it is posted named by the plugin.
  const j = await import("@/plugins/workspace/jobs");
  const { addManualTodo } = await import("@/lib/todos/store");
  j.useJobDeps({ addTodo: (v: { ticket: string; text: string }) => ({ id: addManualTodo(v).id }), dispatch: () => ({ id: 1 }), run: () => undefined, closeTodo: () => {}, cancel: () => {} } as never);
  try {
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const sent = await runFlow("github.review", { url: "https://github.com/acme/web/pull/40", start: "qa" }, { trigger: { kind: "button" } });
    assert.equal(sent.status, "done", sent.error ?? "");
    const o = sent.output as { message: string; href: string; state: string };
    assert.equal(o.state, "QA");
    assert.match(o.message, /#40 is on .* QA starts/);
    const jr = await import("@/plugins/workspace/job-review");
    const job = (await jr.reviewJobs()).get("https://github.com/acme/web/pull/40");
    assert.ok(job, "its job, found by its link — what the page's list shows beside it");
    const w = await import("@/plugins/workspace/store");
    const review = j.reviewOf(w.getPage(job!.row)!.props)!;
    assert.deepEqual(
      { host: review.host, project: review.project, iid: review.iid, source: review.source, target: review.target, sha: review.sha, approvedBy: review.approvedBy, post: review.post, skipped: review.skipped },
      { host: "github", project: "acme/web", iid: 40, source: "feature/dark-mode", target: "main", sha: "0123456789abcdef0123456789abcdef01234567", approvedBy: ["b-colleague"], post: { flow: "github.pr-comment", input: { repo: "acme/web", number: 40 } }, skipped: ["review"] },
    );
    // (no clone of acme/web in Code → Repos here: the job says so, and how to go on)
    for (let i = 0; i < 200 && j.stateOf(job!.row) === "QA"; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(j.stateOf(job!.row), "Fehlgeschlagen");
    const { viewMay } = await import("@/os/rights");
    assert.equal(viewMay("workspace.review-jobs", "view"), true, "the list reads where the jobs stand by itself");
  } finally {
    j.useJobDeps(undefined);
  }

  // Posted on your click: the flow the review names, with the comment — the plugin's one other write.
  assert.equal(gh.writes.filter((x) => (x as { comment?: string }).comment).length, 0, "nothing posted before");
  gh.mayWrite = true;
  try {
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const posted = await runFlow("github.pr-comment", { repo: "acme/web", number: 40, body: "## 🤖 Code Review & QA\nLooks good.", files: [] }, { trigger: { kind: "button" } });
    assert.equal(posted.status, "done", posted.error ?? "");
    assert.equal((posted.output as { url: string }).url, "https://github.com/acme/web/pull/40#issuecomment-9001");
    assert.deepEqual(gh.writes.at(-1), { comment: "acme/web#40", body: "## 🤖 Code Review & QA\nLooks good." });
  } finally {
    gh.mayWrite = false;
  }
});
