/**
 * Where a ticket's change stands on its way to test on GitHub — the same as GitLab's deploy-state.mjs, no AI, nothing changed but the
 * merge you ask for: its pull requests (by its branch, else by its key in their title or branch), whether one is merged into the default
 * branch, the workflow runs that carry it on (GitHub Actions: their jobs, in order), and where the repository has environments, what was
 * last deployed to the test one and whether that holds the merge. Read with the token GITHUB_TOKEN (Secrets page). Server only.
 */
import { execFileSync } from "node:child_process";
import { getSecret } from "@/lib/secrets/store";
import type { DeployState, PipelineView } from "@/lib/gitlab/reply";

const API = "https://api.github.com";

/** owner/repo of a checkout whose origin is on GitHub (null: it isn't). */
export function githubRepoOf(dir: string | null | undefined): string | null {
  if (!dir) return null;
  try {
    const url = execFileSync("git", ["-C", dir, "remote", "get-url", "origin"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url);
    return m ? `${m[1]}/${m[2]}` : null;
  } catch {
    return null;
  }
}

async function gh(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: unknown }> {
  const token = getSecret("GITHUB_TOKEN");
  const r = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: { accept: "application/vnd.github+json", "user-agent": "Zeff", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body ? { "content-type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  let body: unknown = null;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  return { status: r.status, body };
}

const fail = (status: number, what: string) =>
  new Error(status === 401 || status === 403 || status === 404 ? `GitHub refused ${what} (${status}) — enter a token as GITHUB_TOKEN on the Secrets page (it needs read access to the repository; to merge, write access).` : `GitHub answered ${status} for ${what}.`);

type Pr = { number: number; state: string; merged_at: string | null; title: string; html_url: string; head: { ref: string; sha: string }; base: { ref: string }; merge_commit_sha: string | null; updated_at: string };
type Run = { id: number; name: string; status: string; conclusion: string | null; head_sha: string; head_branch: string; html_url: string; updated_at: string };
type Job = { name: string; status: string; conclusion: string | null; html_url: string };

/** GitHub's word for a run or job, as GitLab says it (the card reads one language). */
const word = (status: string, conclusion: string | null): string =>
  status !== "completed" ? (status === "in_progress" ? "running" : status === "queued" || status === "waiting" || status === "requested" || status === "pending" ? "pending" : status) : conclusion === "success" ? "success" : conclusion === "skipped" || conclusion === "neutral" ? "skipped" : conclusion === "cancelled" ? "canceled" : conclusion === "action_required" ? "manual" : "failed";

/** The workflow runs of a commit as one pipeline: running while one runs, failed when one failed, else through. */
async function pipelineOf(repo: string, sha: string): Promise<PipelineView | null> {
  const r = await gh(`/repos/${repo}/actions/runs?head_sha=${sha}&per_page=20`);
  const runs = ((r.body as { workflow_runs?: Run[] } | null)?.workflow_runs ?? []).slice().reverse();
  if (!runs.length) return null;
  const jobs: PipelineView["jobs"] = [];
  for (const run of runs) {
    const j = await gh(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`);
    for (const x of (j.body as { jobs?: Job[] } | null)?.jobs ?? []) jobs.push({ stage: run.name, name: x.name, status: word(x.status, x.conclusion), url: x.html_url, allowFailure: false });
  }
  const words = runs.map((x) => word(x.status, x.conclusion));
  const status = words.some((w) => w === "running" || w === "pending") ? (words.includes("running") ? "running" : "pending") : words.includes("failed") ? "failed" : words.includes("canceled") ? "canceled" : "success";
  const last = runs[runs.length - 1];
  return { id: last.id, status, sha, ref: last.head_branch, url: runs.length === 1 ? last.html_url : `https://github.com/${repo}/commit/${sha}/checks`, at: last.updated_at, jobs };
}

export async function githubDeployState({ repo, branches = [], ticket = "", env = "", iid = 0 }: { repo: string; branches?: string[]; ticket?: string; env?: string; iid?: number }): Promise<DeployState> {
  const proj = await gh(`/repos/${repo}`);
  if (proj.status !== 200) throw fail(proj.status, repo);
  const main = (proj.body as { default_branch?: string }).default_branch || "main";
  const owner = repo.split("/")[0];
  const seen = new Map<number, Pr>();
  const take = (list: unknown) => {
    for (const p of Array.isArray(list) ? (list as Pr[]) : []) if (!seen.has(p.number)) seen.set(p.number, p);
  };
  if (iid) take([(await gh(`/repos/${repo}/pulls/${iid}`)).body].filter(Boolean));
  if (!seen.size) for (const b of branches.filter(Boolean)) take((await gh(`/repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${b}`)}&per_page=20`)).body);
  if (!seen.size && ticket) {
    const re = new RegExp(`(^|[^A-Za-z0-9])${ticket.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^0-9]|$)`, "i");
    const recent = (await gh(`/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100`)).body;
    take((Array.isArray(recent) ? (recent as Pr[]) : []).filter((p) => re.test(`${p.title} ${p.head?.ref ?? ""}`)));
  }
  const mrs = [...seen.values()]
    .filter((p) => !(p.state === "closed" && !p.merged_at))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map((p) => ({ iid: p.number, state: p.merged_at ? "merged" : p.state === "open" ? "opened" : p.state, title: p.title, url: p.html_url, source: p.head.ref, target: p.base.ref, mergedAt: p.merged_at, sha: p.merged_at ? p.merge_commit_sha : null, head: p.head.sha }));
  const newest = mrs.find((m) => m.state === "merged" && m.target === main) ?? null;
  // Does a commit hold the merge? (GitHub's compare: the merge behind or equal to it)
  const holds = async (deployed: string, sha: string | null): Promise<boolean | null> => {
    if (!sha) return null;
    if (deployed === sha) return true;
    const c = await gh(`/repos/${repo}/compare/${sha}...${deployed}`);
    const st = (c.body as { status?: string } | null)?.status;
    return c.status === 200 ? st === "ahead" || st === "identical" : null;
  };
  // The test environment: the one asked for, else one named like a test system
  const envs = ((await gh(`/repos/${repo}/environments`)).body as { environments?: { name: string; html_url?: string }[] } | null)?.environments ?? [];
  const rank = (n: string) => (/(^|[/_-])test(ing)?($|[/_-])/i.test(n) ? 0 : /stag(e|ing)/i.test(n) ? 1 : /\bqa\b|preview|abnahme/i.test(n) ? 2 : 9);
  const testEnv = (env ? envs.find((e) => e.name.toLowerCase() === env.toLowerCase()) : null) ?? envs.filter((e) => rank(e.name) < 9).sort((a, b) => rank(a.name) - rank(b.name))[0] ?? null;
  let deployed: DeployState["deployed"] = null;
  if (testEnv) {
    const d = (await gh(`/repos/${repo}/deployments?environment=${encodeURIComponent(testEnv.name)}&per_page=1`)).body;
    const last = Array.isArray(d) ? (d[0] as { sha: string; ref: string; updated_at: string } | undefined) : undefined;
    if (last) deployed = { sha: last.sha, ref: last.ref, at: last.updated_at };
  }
  const contained = newest && deployed ? await holds(deployed.sha, newest.sha) : null;
  const open = mrs.find((m) => m.state === "opened");
  const pipeline = newest?.sha ? await pipelineOf(repo, newest.sha) : open?.head ? await pipelineOf(repo, open.head) : null;
  return { main, mrs, env: testEnv ? { name: testEnv.name, url: null } : null, deployed, contained, pipeline };
}

/** A pull request merged (your click on the card). */
export async function mergeGithubPr(repo: string, number: number): Promise<{ url: string; already?: boolean }> {
  const pr = await gh(`/repos/${repo}/pulls/${number}`);
  if (pr.status !== 200) throw fail(pr.status, `#${number}`);
  const p = pr.body as Pr;
  if (p.merged_at) return { url: p.html_url, already: true };
  const r = await gh(`/repos/${repo}/pulls/${number}/merge`, { method: "PUT", body: {} });
  if (r.status !== 200) throw new Error(`GitHub didn't merge #${number} (${r.status}): ${String((r.body as { message?: string } | null)?.message ?? "").slice(0, 200)}`);
  return { url: p.html_url };
}
