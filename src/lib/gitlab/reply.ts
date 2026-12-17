import fs from "node:fs";
import path from "node:path";
import { runDriver } from "@/plugins/drivers";
import { driverOf } from "@/lib/connectors/store";
import { t } from "@/lib/i18n/server";
import { getGitlabSettings } from "./store";

/** The driver's answer: its JSON — or, when it answered with words ("Error: GitLab …"), those words as the error, not a parse failure. */
function answerOf(out: unknown): unknown {
  if (typeof out !== "string") return out;
  try {
    return JSON.parse(out);
  } catch {
    throw new Error(out.replace(/^Error:\s*/, "").trim().slice(0, 500) || "GitLab gave no answer.");
  }
}

/**
 * Reply in the thread of a merge request comment (noteUrl: …/-/merge_requests/<n>#note_<id>) —
 * through GitLab's API from a GitLab tab in the automation Chrome, else through the page itself
 * (src/plugins/gitlab/driver.mjs, gitlab_reply). dryRun: find the thread, post nothing.
 */
export async function postGitlabReply(noteUrl: string, body: string, opts: { dryRun?: boolean } = {}): Promise<{ via: "api" | "page"; url: string; apiFailed?: string }> {
  if (driverOf("gitlab") === "api") return (await import("./api")).replyTo(noteUrl, body, !!opts.dryRun);
  const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab",
    async (call) => resultToPayload(await call("gitlab_reply", { baseUrl: base, noteUrl, body, dryRun: !!opts.dryRun })),
    180000,
  );
  const r = answerOf(out) as { via?: "api" | "page"; url?: string; apiFailed?: string };
  if (!r?.via) throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab gave no answer."));
  return { via: r.via, url: r.url ?? noteUrl, apiFailed: r.apiFailed };
}

/** A merge request as a review needs it (gitlab_mr; with a token: the API). */
export type MrDetails = { project: string; projectUrl: string; iid: number; title: string; description: string; author: string | null; source: string; target: string | null; sha: string | null; url: string; state: string; draft: boolean; approvedBy: string[]; createdAt: string | null; updatedAt: string | null };

/** One merge request read from GitLab (project, !iid): its branches, its commit, who wrote and who approved it. */
export async function gitlabMr(project: string, iid: number): Promise<MrDetails> {
  if (driverOf("gitlab") === "api") return (await import("./api")).mrDetails(project, iid);
  const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab", async (call) => resultToPayload(await call("gitlab_mr", { baseUrl: base, project, iid })), 120000);
  const r = answerOf(out) as Partial<MrDetails>;
  if (!r?.url || !r.iid) throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab gave no answer."));
  return { project: r.project || project, projectUrl: r.projectUrl ?? "", iid: Number(r.iid), title: r.title ?? "", description: r.description ?? "", author: r.author ?? null, source: r.source ?? "", target: r.target ?? null, sha: r.sha ?? null, url: r.url, state: r.state ?? "", draft: !!r.draft, approvedBy: Array.isArray(r.approvedBy) ? r.approvedBy.map(String) : [], createdAt: r.createdAt ?? null, updatedAt: r.updatedAt ?? null };
}

/**
 * One merge request's comments read now (project, !iid), thread by thread, no system notes — shaped as the sync keeps them, to be kept
 * with keepGitlabItems. Through the API when GitLab is connected so, else the automation Chrome (gitlab_mr with notes).
 */
export async function gitlabMrNotes(project: string, iid: number): Promise<import("./store").GitlabItemInput[]> {
  if (driverOf("gitlab") === "api") return (await import("./api")).mrNotes(project, iid);
  const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab", async (call) => resultToPayload(await call("gitlab_mr", { baseUrl: base, project, iid, notes: true })), 120000);
  const r = answerOf(out) as Partial<MrDetails> & { notes?: { id: string | number; thread: string; body: string; author: string | null; state: string | null; createdAt: string; updatedAt: string }[] };
  if (!r?.url || !Array.isArray(r.notes)) throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab gave no answer."));
  const proj = r.project || project;
  return r.notes.map((n) => ({ thread: String(n.thread), key: `note:${n.id}`, kind: "comment" as const, project: proj, projectUrl: r.projectUrl ?? "", ref: `!${iid}`, title: r.title ?? "", body: n.body ?? "", author: n.author ?? null, state: n.state ?? null, createdAt: n.createdAt, updatedAt: n.updatedAt, url: `${r.url}#note_${n.id}`, branch: r.source ?? null, parent: `mr:${proj}!${iid}`, resolvedAt: null }));
}

/** The pictures of a comment, read for their upload (png, jpg, webp — at most 12, each up to 10 MB). */
function picturesOf(paths: string[]): { name: string; data: Buffer; type: string }[] {
  const out: { name: string; data: Buffer; type: string }[] = [];
  for (const p of paths.slice(0, 12)) {
    const name = path.basename(p);
    const ext = /\.(png|jpe?g|webp)$/i.exec(name)?.[1]?.toLowerCase();
    if (!ext) continue;
    const data = fs.readFileSync(/*turbopackIgnore: true*/ p);
    if (data.length > 10 * 1024 * 1024) continue;
    out.push({ name, data, type: ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg" });
  }
  return out;
}

/** A new comment on a merge request (project, !iid) — through GitLab's API in the automation Chrome (gitlab_comment). `files`: pictures uploaded with it. */
export async function commentOnMr(project: string, iid: number, body: string, opts: { dryRun?: boolean; files?: string[] } = {}): Promise<{ url: string }> {
  const files = picturesOf(opts.files ?? []);
  if (driverOf("gitlab") === "api") return (await import("./api")).commentOn(project, iid, body, !!opts.dryRun, files);
  const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab",
    async (call) => resultToPayload(await call("gitlab_comment", { baseUrl: base, project, iid, body, dryRun: !!opts.dryRun, ...(files.length ? { files: files.map((f) => ({ name: f.name, type: f.type, data: f.data.toString("base64") })) } : {}) })),
    180000,
  );
  const r = answerOf(out) as { url?: string };
  if (!r?.url) throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab gave no answer."));
  return { url: r.url };
}

/**
 * Resolve (or reopen) the thread of a merge request comment in GitLab — through the API from a
 * GitLab tab in the automation Chrome (gitlab_resolve). `resolvable: false`: a comment that
 * isn't a thread GitLab resolves.
 */
export async function resolveGitlabThread(noteUrl: string, resolved: boolean, opts: { dryRun?: boolean } = {}): Promise<{ resolvable: boolean; resolved?: boolean }> {
  if (driverOf("gitlab") === "api") return (await import("./api")).resolveThread(noteUrl, resolved, !!opts.dryRun);
  const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab",
    async (call) => resultToPayload(await call("gitlab_resolve", { baseUrl: base, noteUrl, resolved, dryRun: !!opts.dryRun })),
    120000,
  );
  const r = answerOf(out) as { resolvable?: boolean; resolved?: boolean };
  if (typeof r?.resolvable !== "boolean") throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab gave no answer."));
  return { resolvable: r.resolvable, resolved: r.resolved };
}

export type MrAssign = { url: string; assignees: { id: number; name: string }[]; members: { id: number; name: string }[] };

/** A GitLab project as the setup lists it: its path (group/sub/project), its name, where it is cloned from. */
export type GitlabProject = { id: number; path: string; name: string; ssh: string; http: string; web: string; branch: string; at: string };

/** The GitLab projects you are a member of, most recently active first — by name with `search` (gitlab_projects; with a token: the API). */
export async function gitlabProjects(search = ""): Promise<GitlabProject[]> {
  return (await gitlabProjectsAs(search)).projects;
}

/**
 * The same, and who GitLab knows you as (its username; "" when it doesn't say) — read through the token or the automation Chrome
 * you signed in in: an answer is a sign-in that works.
 */
export async function gitlabProjectsAs(search = ""): Promise<{ projects: GitlabProject[]; user: string }> {
  if (driverOf("gitlab") === "api") {
    const api = await import("./api");
    const [projects, me] = await Promise.all([api.listProjects(search), api.whoAmI().catch(() => null)]);
    return { projects, user: me?.username ?? "" };
  }
  const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab", async (call) => resultToPayload(await call("gitlab_projects", { baseUrl: base, search })), 120000);
  const r = answerOf(out) as { projects?: GitlabProject[]; user?: unknown };
  const { noteDrift, partWentWell } = await import("@/lib/problems");
  if (!Array.isArray(r?.projects)) {
    // (an answer in a shape this doesn't read — a GitLab driver of its own, a plugin's, that doesn't know the tool yet, or a changed
    // one: recorded with a sample, so whoever repairs the reading sees what came)
    if (r && typeof r === "object")
      noteDrift({ part: "gitlab.projects", title: t("GitLab's projects came in a shape Zeff doesn't read"), expected: "{ projects: [{ id, path, name, ssh, http, … }], user }", got: r, owner: { layer: "kernel", part: "src/lib/gitlab/reply.ts gitlabProjectsAs" } });
    throw new Error(typeof out === "string" && out.trim() ? out.slice(0, 300) : t("GitLab gave no answer."));
  }
  partWentWell("drift", "gitlab.projects");
  return { projects: r.projects, user: typeof r.user === "string" ? r.user : "" };
}

const assignCache = new Map<string, { at: number; r: MrAssign }>();

/**
 * A merge request's possible assignees and who has it — with `userId`: assigned to them (gitlab_assign_mr). The list is kept ten minutes
 * (the browser behind GitLab needs about 20 seconds for one answer): asking again is instant, an assignment updates it at once.
 */
export async function assignGitlabMr(project: string, iid: number, userId?: number): Promise<MrAssign> {
  const key = `${project}!${iid}`;
  const hit = assignCache.get(key);
  if (!userId && hit && Date.now() - hit.at < 10 * 60_000) return hit.r;
  let r: MrAssign;
  if (driverOf("gitlab") === "api") r = await (await import("./api")).assignMr(project, iid, userId);
  else {
    const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
    const { resultToPayload } = await import("@/lib/mcp/stdio");
    const out = await runDriver("gitlab", "GitLab", async (call) => resultToPayload(await call("gitlab_assign_mr", { baseUrl: base, project, iid, userId: userId ?? 0 })), 120000);
    r = answerOf(out) as MrAssign;
    if (!r?.url) throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab gave no answer."));
  }
  // (an assignment answers with the new assignee but maybe no member list: the one known stays)
  assignCache.set(key, { at: Date.now(), r: { ...r, members: r.members?.length ? r.members : (hit?.r.members ?? []) } });
  return r;
}

/**
 * Open a merge request (source → target branch) in a project — through GitLab's API from a
 * GitLab tab in the automation Chrome (src/plugins/gitlab/driver.mjs, gitlab_open_mr); the open one the
 * branch already has is returned instead. dryRun: check, create nothing.
 */
export async function openGitlabMr(
  v: { project: string; sourceBranch: string; targetBranch: string; title: string; description: string },
  opts: { dryRun?: boolean } = {},
): Promise<{ url?: string; iid?: number; existed?: boolean; dryRun?: boolean }> {
  type Opened = { url?: string; iid?: number; existed?: boolean; dryRun?: boolean };
  let r: Opened;
  if (driverOf("gitlab") === "api") r = await (await import("./api")).openMr(v, !!opts.dryRun);
  else {
    const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
    const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab",
      async (call) => resultToPayload(await call("gitlab_open_mr", { baseUrl: base, ...v, dryRun: !!opts.dryRun })),
      180000,
    );
    r = answerOf(out) as Opened;
    if (!r?.url && !r?.dryRun) throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab gave no answer."));
  }
  const iid = r.iid ?? Number(/merge_requests\/(\d+)/.exec(r.url ?? "")?.[1]);
  if (r.url && iid && !opts.dryRun) {
    const { recordOpenedMr } = await import("./store");
    const { myJiraName } = await import("@/lib/jira/store");
    recordOpenedMr({ project: v.project, iid, url: r.url, title: v.title, description: v.description, source: v.sourceBranch, author: myJiraName() });
  }
  return r;
}

export type PipelineView = { id: number; status: string; sha: string; ref: string; url: string; at: string; jobs: { stage: string; name: string; status: string; url: string; allowFailure: boolean }[] };

/** What deploy-state.mjs reads: a ticket's change on its way to test. */
export type DeployState = {
  main: string;
  mrs: { iid: number; state: string; title: string; url: string; source: string; target: string; mergedAt: string | null; sha: string | null; head: string | null }[];
  env: { name: string; url: string | null } | null;
  deployed: { sha: string; ref: string; at: string } | null;
  contained: boolean | null;
  /** The pipeline that carries it on: merged — the default branch's that holds the merge; open — the merge request's own. Its jobs in order. */
  pipeline: PipelineView | null;
};

/** Where a ticket's change stands on its way to test — read from GitLab (its API with a token, else in the automation Chrome). Read only. */
export async function gitlabDeployState(v: { project: string; branches?: string[]; ticket?: string; env?: string; iid?: number }): Promise<DeployState> {
  if (driverOf("gitlab") === "api") return (await import("./api")).deployStateApi(v);
  const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab", async (call) => resultToPayload(await call("gitlab_deploy_state", { baseUrl: base, project: v.project, branches: v.branches ?? [], ticket: v.ticket ?? "", env: v.env ?? "", iid: v.iid ?? 0 })), 120000);
  const r = answerOf(out) as DeployState & { error?: string };
  if (r?.error) throw new Error(r.error);
  return r;
}

/** Merge an open merge request (project, !iid) — through GitLab's API in the automation Chrome (gitlab_merge_mr). */
export async function mergeGitlabMr(project: string, iid: number, opts: { dryRun?: boolean } = {}): Promise<{ url: string; state?: string; already?: boolean }> {
  if (driverOf("gitlab") === "api") return (await import("./api")).mergeMr(project, iid, !!opts.dryRun);
  const base = getGitlabSettings().baseUrl.replace(/\/+$/, "");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  const out = await runDriver("gitlab", "GitLab",
    async (call) => resultToPayload(await call("gitlab_merge_mr", { baseUrl: base, project, iid, dryRun: !!opts.dryRun })),
    120000,
  );
  const r = answerOf(out) as { url?: string; state?: string; already?: boolean };
  if (!r?.url) throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab gave no answer."));
  return { url: r.url, state: r.state, already: r.already };
}
