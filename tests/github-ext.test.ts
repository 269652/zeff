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
 * becomes todos that show their pull request or issue, and they settle by themselves — merged, closed, reviewed, green again, no longer
 * yours. A failed read settles nothing; a refused token asks you to sign in; nothing but reads reach GitHub.
 */
const skip = skipWithoutRepo("github-ext");

type Item = { repo: string; number: number; title: string; body?: string; user: string; pr: boolean; state: "open" | "closed"; merged?: boolean; reviewers?: string[]; assignee?: string; failing?: boolean; reviews?: string[] };

const gh = {
  items: [] as Item[],
  token: "ghp_test",
  down: new Set<string>(),
  calls: [] as string[],
};
const ME = "me-test";
const realFetch = globalThis.fetch;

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
  created_at: "2026-02-28T08:00:00Z",
  ...(i.pr ? { pull_request: { merged_at: i.merged ? "2026-03-02T08:00:00Z" : null } } : {}),
});

function fakeGitHub(input: string | URL, init?: RequestInit): Response {
  const url = new URL(String(input));
  assert.equal(url.hostname, "api.github.com", "only GitHub's API");
  assert.equal(String(init?.method ?? "GET"), "GET", "reads only");
  gh.calls.push(`${url.pathname}${url.search}`);
  if (new Headers(init?.headers).get("authorization") !== `Bearer ${gh.token}`) return json({ message: "Bad credentials" }, 401);
  if (url.pathname === "/user") return json({ login: ME });
  if (url.pathname === "/search/issues") {
    const q = url.searchParams.get("q") ?? "";
    const kind = q.includes("review-requested:@me") ? "review" : q.includes("assignee:@me") ? "assigned" : "checks";
    if (gh.down.has(kind)) return json({ message: "Server Error" }, 500);
    const open = gh.items.filter((i) => i.state === "open");
    const found =
      kind === "review" ? open.filter((i) => i.pr && i.reviewers?.includes(ME)) : kind === "assigned" ? open.filter((i) => i.assignee === ME) : open.filter((i) => i.pr && i.user === ME && i.failing);
    return json({ total_count: found.length, incomplete_results: false, items: found.map(issueOf) });
  }
  let m = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(url.pathname);
  if (m) {
    const i = gh.items.find((x) => x.repo === m![1] && x.number === Number(m![2]));
    return i ? json(issueOf(i)) : json({ message: "Not Found" }, 404);
  }
  m = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/reviews$/.exec(url.pathname);
  if (m) {
    const i = gh.items.find((x) => x.repo === m![1] && x.number === Number(m![2]));
    return json((i?.reviews ?? []).map((login, n) => ({ id: n + 1, user: { login }, state: "APPROVED" })));
  }
  return json({ message: "Not Found" }, 404);
}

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
  (await import("@/lib/ext/plugin-settings")).saveSettings("github-ext", reg.getPlugin("github-ext")!.manifest, { GITHUB_TOKEN: "ghp_test" });
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => fakeGitHub(input, init)) as typeof fetch;
  // The package installed, its flow allowed what it asks (as “install and allow” does) — run by hand here, not by its schedule.
  const life = await import("@/plugins/workspace/package-life");
  const pkg = await life.offeredPackage("github-ext");
  assert.ok(pkg, "the plugin brings its package");
  await life.installTracked(pkg!, null, { allow: true });
  const flows = await import("@/plugins/workspace/flows/store");
  const f = flows.flowByName("github.sync")!;
  assert.deepEqual(f.permissions?.commands, ["login.notice", "todos.add-by-ref", "todos.settle-by-ref"], "just the commands it uses — not api");
  assert.equal(f.permissions?.api, undefined);
  flows.saveFlow(f.pageId, { ...f, triggers: [] });
});
after(() => {
  globalThis.fetch = realFetch;
});

type SyncOut = { ok: boolean; message: string; added: number; done: number; dismissed: number };
const sync = async (): Promise<SyncOut> => {
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const r = await runFlow("github.sync", {});
  assert.equal(r.status, "done", r.error ?? JSON.stringify(r.output));
  return r.output as SyncOut;
};
const todo = async (ref: string) => (await import("@/lib/todos/store")).todoByRef(ref);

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
  assert.match(out.message, /3 to review · 1 assigned · 1 with failing checks/);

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

test("a failed read settles nothing; a refused token asks you to sign in; the page draws what the last sync saw", { skip }, async () => {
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
  assert.ok((await listAttention()).some((a) => a.key === "login:github"), "a sign-in notice");
  assert.equal((await todo("github:assigned:acme/api#8"))?.status, "open", "nothing settled without a read");
  gh.token = "ghp_test";
  const fine = await sync();
  assert.equal(fine.ok, true);
  assert.equal((await todo("github:assigned:acme/api#8"))?.status, "dismissed", "settled once GitHub answers");
  assert.ok(!(await listAttention()).some((a) => a.key === "login:github"), "the notice goes once it works");
  assert.ok(gh.calls.length > 0, "every call a GET (the fake refuses anything else)");

  const pkg = JSON.parse(fs.readFileSync(path.join(repoPlugin("github-ext"), "github.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const { renderView } = await import("@/plugins/workspace/view-template");
  const { viewMay } = await import("@/os/rights");
  const blocks = pkg.blocks.map((b) => ({ params: [], description: "", ...b.def }));
  for (const b of pkg.blocks) {
    const r = renderView(b.def.template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data: { s: { tokenSet: true, review: 1, assigned: 2, checks: 0 } }, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks: blocks as never });
    assert.deepEqual(r.errors, [], b.def.name);
    for (const m of b.def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), `${b.def.name}: a view can't read ${m[1]}`);
    for (const m of b.def.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), `${b.def.name}: a button can't do ${m[1]}`);
  }
});
