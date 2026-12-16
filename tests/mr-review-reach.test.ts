import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * A colleague's merge request reaches the agents: its project is one of the team's (the Team tab) when Zeff has a repo of it — named as
 * GitLab's project or only by its origin — or when one of your own merge requests is in it; and sent to review in a project Zeff has no
 * repo of, the project is cloned (from GitLab's own address for it) and added to Repos, so the checkers have its code. A GitLab of the
 * test's own: no real GitLab, no Chrome.
 */
setupTempData();
process.env.GITLAB_CDP_ENDPOINT = process.env.CHRONO_CDP_ENDPOINT = "http://127.0.0.1:1";
process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1,localhost";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zeff-reach-"));

/** A work tree with a commit on main, its origin a bare repo. */
function repo(): { work: string; origin: string } {
  const root = tmp();
  const origin = path.join(root, "origin.git");
  const work = path.join(root, "app");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(root, "clone", "--quiet", origin, work);
  git(work, "config", "user.email", "test@example.com");
  git(work, "config", "user.name", "Test");
  fs.writeFileSync(path.join(work, "README.md"), "app\n");
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", "start");
  git(work, "push", "--quiet", "origin", "HEAD:main");
  return { work, origin };
}

async function saveRepo(p: string, gitlabProject: string | null) {
  const { saveRepo } = await import("@/lib/repos");
  return saveRepo({ name: path.basename(path.dirname(p)), path: p, gitlabProject, boards: [], tickets: [], instructions: "", delivery: "mr" });
}

const mr = (project: string, iid: number, updatedAt: string) => ({
  key: `mr:${project}!${iid}`, kind: "mr" as const, project, projectUrl: `https://git.example.test/${project}`, ref: `!${iid}`, title: `MR ${iid}`, body: "", author: "A. Colleague",
  state: "opened", createdAt: updatedAt, updatedAt, url: `https://git.example.test/${project}/-/merge_requests/${iid}`, branch: "feature/x", parent: null, thread: null, resolvedAt: null,
});

test("the team's projects: a repo's GitLab project, else its origin's project on your GitLab, then those of your merge requests (newest first) — once each", async () => {
  const { updateGitlabSettings, saveGitlabItems } = await import("@/lib/gitlab/store");
  const { teamProjectsOf } = await import("@/lib/gitlab/sync");
  updateGitlabSettings({ baseUrl: "https://git.example.test" });
  const named = repo();
  await saveRepo(named.work, "team/app");
  const byOrigin = repo();
  git(byOrigin.work, "remote", "set-url", "origin", "git@git.example.test:Team/Search.git");
  await saveRepo(byOrigin.work, null);
  const elsewhere = repo();
  git(elsewhere.work, "remote", "set-url", "origin", "https://github.com/someone/tool.git");
  await saveRepo(elsewhere.work, null);
  saveGitlabItems([mr("other/lib", 3, "2026-12-01T10:00:00Z"), mr("Team/App", 5, "2026-12-10T10:00:00Z"), mr("group/new", 1, "2026-12-15T10:00:00Z")]);

  const projects = await teamProjectsOf();
  assert.deepEqual(projects.slice(0, 2).sort(), ["team/app", "team/search"], "the repos' projects first — one by its origin alone");
  assert.deepEqual(projects.slice(2), ["group/new", "other/lib"], "then your merge requests' projects, the newest first; team/app only once");
  assert.ok(!projects.includes("someone/tool"), "a repo on another host isn't GitLab's");
});

/** A GitLab: its API knows one project (with the token only), and serves that project's repo for cloning (git's plain HTTP). */
async function fakeGitlab(bare: string) {
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    asked.push(url.pathname);
    const json = (code: number, v: unknown) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(v)));
    if (url.pathname.startsWith("/api/v4/")) {
      if (req.headers.authorization !== "Bearer glpat-test") return json(401, { message: "401 Unauthorized" });
      if (url.pathname === "/api/v4/user") return json(200, { id: 1, username: "me", name: "Me" });
      if (url.pathname === "/api/v4/projects")
        return json(200, [{ id: 4, path_with_namespace: "Team/Lib", name_with_namespace: "Team / Lib", http_url_to_repo: `${base}/Team/Lib.git`, ssh_url_to_repo: "" }]);
      return json(404, { message: "404 Not Found" });
    }
    const m = /^\/Team\/Lib\.git\/(.+)$/.exec(url.pathname);
    const file = m ? path.join(bare, ...m[1].split("/")) : "";
    if (!file || !file.startsWith(bare) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return (res.writeHead(404), res.end());
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(fs.readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, asked, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

test("a review in a project Zeff has no repo of: cloned from GitLab's address for it, added to Repos, checked at the merge request's head", async () => {
  const { work, origin } = repo();
  git(work, "checkout", "--quiet", "-b", "feature/lib-fix");
  fs.writeFileSync(path.join(work, "fix.ts"), "export const fix = 1;\n");
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", "fix");
  git(work, "push", "--quiet", "origin", "HEAD:refs/merge-requests/12/head");
  const head = git(work, "rev-parse", "HEAD");
  git(origin, "update-server-info");
  const gl = await fakeGitlab(origin);
  const folder = tmp();
  try {
    const { updateGitlabSettings } = await import("@/lib/gitlab/store");
    const { updateConnector } = await import("@/lib/connectors/store");
    const { setPref } = await import("@/lib/prefs");
    const { listRepos } = await import("@/lib/repos");
    updateGitlabSettings({ baseUrl: gl.base });
    updateConnector("gitlab", { driver: "api", authKind: "token", token: "glpat-test" });
    setPref("setup.gitlabFolder", folder);
    const jr = await import("@/plugins/workspace/job-review");
    const w = await import("@/plugins/workspace/store");
    // (a job row to log to — the review's own card; its checkers aren't started here)
    const rowId = await jobRow();
    const target = { host: "gitlab" as const, url: `${gl.base}/team/lib/-/merge_requests/12`, project: "team/lib", iid: 12, title: "Fix", source: "feature/lib-fix", target: "main" };
    const at = await jr.prepareReviewFolder(rowId, target);
    assert.equal(at.repo, path.join(folder, "Lib"), "cloned where the setup clones to, named as GitLab names it");
    assert.equal(at.sha, head, "at the merge request's newest commit");
    assert.ok(fs.existsSync(path.join(at.folder, "fix.ts")));
    assert.equal(at.base, "origin/main");
    const added = listRepos().find((r) => r.path === at.repo);
    assert.equal(added?.gitlabProject, "Team/Lib", "in Repos, as GitLab's project");
    assert.ok(gl.asked.includes("/api/v4/projects"), "GitLab's own address for it");
    assert.equal(JSON.parse(String(w.getPage(rowId)!.props[(await import("@/plugins/workspace/jobs")).JOB.review])).repo, at.repo);

    // once there, the next review of it takes that repo — no clone again
    const again = await jr.prepareReviewFolder(rowId, target);
    assert.equal(again.repo, at.repo);
  } finally {
    await gl.close();
  }
});

test("a review whose project can't be cloned: says so, and where to add the repo by hand", async () => {
  const { updateGitlabSettings } = await import("@/lib/gitlab/store");
  updateGitlabSettings({ baseUrl: "http://127.0.0.1:1" });
  const jr = await import("@/plugins/workspace/job-review");
  const rowId = await jobRow();
  await assert.rejects(
    jr.prepareReviewFolder(rowId, { host: "gitlab", url: "http://127.0.0.1:1/team/gone/-/merge_requests/1", project: "team/gone", iid: 1, title: "Gone" }),
    /Zeff knows no repo of team\/gone and couldn't clone it \(.+\) — add it under Code → Repos/,
  );
});

/** A row of a jobs database (the agents board's) — what a review's log and its review cell are kept on. */
async function jobRow(): Promise<number> {
  const w = await import("@/plugins/workspace/store");
  const { agentsBoard, ensureAgentsBoard } = await import("@/plugins/workspace/agents-board");
  const { ensureJobStates } = await import("@/plugins/workspace/jobs");
  const dbId = (agentsBoard() ?? ensureAgentsBoard()).id;
  ensureJobStates(dbId, { review: true });
  return w.addRow(dbId, { title: "Review !12: Fix" });
}

test.after(() => new Promise((r) => setTimeout(r, 300)));
