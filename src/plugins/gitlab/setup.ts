import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { exampleAddresses } from "@/lib/env-file";
import { t } from "@/lib/i18n/server";
import { getPref, setPref } from "@/lib/prefs";

/**
 * What GitLab's setup is made of — the capabilities its setup step's buttons do (flow-actions.ts: gitlab.setup, gitlab.save-address,
 * gitlab.projects, gitlab.clone, gitlab.cloning; the step itself is a block of the Team setup plugin): your GitLab's address — this
 * account's, else the one `.env` names, else `.env.example`'s example —, then your projects to work on: each one cloned into a folder
 * next to Zeff (one already there is taken as it is) and added to Repos with the Jira board whose tickets go to it — where the agents
 * work on a ticket. Server only.
 */

const isAddress = (v: string) => /^https?:\/\/[^/\s]+$/i.test(v);
const tidy = (v: string) => String(v ?? "").trim().replace(/\/+$/, "");

export type GitlabSetupState = {
  /** The address to use (empty: none known). */
  base: string;
  /** Where it comes from: this account, the .env file, the environment, .env.example's example, or GitLab.com (the default). */
  from: "account" | "env-file" | "env" | "example" | "default";
  /** Through a token (the API) rather than the automation Chrome. */
  api: boolean;
  /** Where the projects are cloned to: the folder used last, else the one Zeff is in. */
  folder: string;
  /** The Jira boards followed — one goes with each project. */
  boards: { id: number; name: string }[];
  /** The repos set up already. */
  repos: { id: number; name: string; path: string; project: string | null; boards: number[]; ok: boolean }[];
  /** Signed in to this GitLab — Zeff read your projects there (as whom, when); null: not yet, or at another address. */
  signedIn: { user: string; at: string } | null;
};

/** The last sign-in that worked: at which address, as whom, when. */
const SIGNED_IN = "setup.gitlabSignedIn";
type SignedIn = { base: string; user: string; at: string };

export async function gitlabSetupState(): Promise<GitlabSetupState> {
  const { gitlabAddress } = await import("@/lib/gitlab/store");
  const { driverOf } = await import("@/lib/connectors/store");
  const { listJiraBoards } = await import("@/lib/jira/store");
  const { listRepos } = await import("@/lib/repos");
  // (the address in use — this account's, else .env's GITLAB_URL; with neither, .env.example's example is offered to change and save)
  const used = gitlabAddress();
  const example = tidy(exampleAddresses().GITLAB_URL ?? "");
  const [base, from]: [string, GitlabSetupState["from"]] = used.from === "default" && example ? [example, "example"] : [used.base, used.from];
  return {
    base,
    from,
    api: driverOf("gitlab") === "api",
    folder: getPref<string>("setup.gitlabFolder", "") || path.dirname(process.cwd()),
    boards: listJiraBoards()
      .filter((b) => b.enabled)
      .map((b) => ({ id: b.id, name: b.name })),
    repos: listRepos().map((r) => ({ id: r.id, name: r.name, path: r.path, project: r.gitlabProject, boards: r.boards, ok: r.ok })),
    signedIn: signedInAt(used.base),
  };
}

function signedInAt(base: string): { user: string; at: string } | null {
  const s = getPref<SignedIn | null>(SIGNED_IN, null);
  return s && s.base === base ? { user: s.user, at: s.at } : null;
}

/** The address kept for this account (what the GitLab sync and the agents' merge requests use). */
export async function saveGitlabAddress(base: string): Promise<string> {
  const v = tidy(base);
  if (!isAddress(v)) throw new Error(t("Your GitLab's address, like https://git.example.com"));
  // (from now on this account's own — GitLab.com too: .env's address counts no more)
  (await import("@/lib/gitlab/store")).updateGitlabSettings({ baseUrl: v });
  return v;
}

/** Your projects by name (the API through the browser you signed in with, or the token) — an answer marks the sign-in as working. */
export async function searchProjects(q: string) {
  const r = await (await import("@/lib/gitlab/reply")).gitlabProjectsAs(String(q ?? "").trim());
  await noteSignedIn(r.user);
  const account = (await import("@/db/accounts")).currentAccountId();
  for (const p of r.projects) seenProjects().set(`${account}:${p.path}`, { ssh: p.ssh, http: p.http });
  return r.projects;
}

// The projects a search showed (by account and path, since Zeff started): one ticked by its path alone is cloned from where GitLab
// said — a view ticks projects by their path.
const gp = globalThis as unknown as { __zeffGitlabSeen?: Map<string, { ssh: string; http: string }> };
const seenProjects = () => (gp.__zeffGitlabSeen ??= new Map());

/**
 * Whether Zeff reaches your GitLab: through the token, else your session in the automation Chrome (GitLab's own "who am I", asked in a
 * tab of it — scripts/browser-who.mjs). `open`: a tab may be opened at GitLab when none is (the step's first look — the company's
 * single sign-on from the step before often counts there at once); without it only a tab already there is asked (checked again and
 * again while you sign in — nothing in the browser changes). Signed in: noted (the step shows its check mark), as whom. Not signed
 * in: the mark goes. No tab to ask: it stays as it was.
 */
export async function signinCheck(open: boolean): Promise<{ signedIn: { user: string; at: string } | null; state: "ok" | "signin" | "closed" | "error" | "none"; error?: string; api: boolean }> {
  const { gitlabAddress } = await import("@/lib/gitlab/store");
  const { driverOf } = await import("@/lib/connectors/store");
  const { base, from } = gitlabAddress();
  const api = driverOf("gitlab") === "api";
  // (GitLab.com only because nothing else is known — .env.example's example is on screen to be changed: nothing to ask yet)
  if (from === "default" && exampleAddresses().GITLAB_URL) return { signedIn: null, state: "none", api };
  if (api) {
    try {
      const me = await (await import("@/lib/gitlab/api")).whoAmI();
      await noteSignedIn(me.name || me.username);
      return { signedIn: signedInAt(base), state: "ok", api };
    } catch (e) {
      setPref(SIGNED_IN, null);
      return { signedIn: null, state: "error", error: String((e as Error)?.message ?? e).slice(0, 300), api };
    }
  }
  const { whoIsSignedIn } = await import("@/lib/browser-signin");
  const r: import("@/lib/browser-signin").SiteSignIn = (await whoIsSignedIn([{ key: "gitlab", base, me: "/api/v4/user" }], { open })).gitlab ?? {};
  if (r.user) {
    await noteSignedIn(r.user);
    return { signedIn: signedInAt(base), state: "ok", api };
  }
  if (r.signin) setPref(SIGNED_IN, null);
  return { signedIn: signedInAt(base), state: r.signin ? "signin" : r.closed ? "closed" : "error", ...(r.error ? { error: r.error } : {}), api };
}

/** How making GitLab's token went — never the token itself: as whom, what it may do, until when. */
export type GitlabTokenReport = { user: string; scopes: string[]; expires: string };

/**
 * Signed in to GitLab in the automation Chrome: a personal access token made there for Zeff — by the GitLab plugin's driver
 * (gitlab_create_token: GitLab's own form, as you) — and kept as GitLab's connection, so Zeff reaches GitLab through its API from now on
 * (quicker, no browser). Checked with it first: a token GitLab doesn't take leaves the connection as it was. The token never leaves the
 * server: the report says only as whom, what it may do and until when.
 */
export async function makeGitlabToken(): Promise<GitlabTokenReport> {
  const { gitlabAddress } = await import("@/lib/gitlab/store");
  const { base, from } = gitlabAddress();
  if (from === "default" && exampleAddresses().GITLAB_URL) throw new Error(t("Save your GitLab's address first."));
  const { currentAccount } = await import("@/db/accounts");
  const name = `Zeff · ${currentAccount().name} · ${new Date().toISOString().slice(0, 10)}`;
  const { runDriver } = await import("@/plugins/drivers");
  const { resultToPayload } = await import("@/lib/mcp/stdio");
  // (a GitLab driver from before it could — an older plugin, or Zeff's own built-in — says it has no such tool: thrown, or in words)
  const tooOld = (why: string) => (/has no tool|unknown tool/i.test(why) ? new Error(t("The GitLab plugin can't make tokens yet — update it (Plugins), then try again.")) : null);
  let out: unknown;
  try {
    out = await runDriver("gitlab", "GitLab", async (call) => resultToPayload(await call("gitlab_create_token", { baseUrl: base, name })), 120000);
  } catch (e) {
    throw tooOld(e instanceof Error ? e.message : String(e)) ?? e;
  }
  let r: { token?: unknown; scopes?: unknown; expiresAt?: unknown } | null = null;
  try {
    r = typeof out === "string" ? JSON.parse(out) : (out as typeof r);
  } catch {
    // (words, not JSON: the driver's own message — no token in it)
    const words = String(out).replace(/^Error:\s*/, "").slice(0, 300);
    throw tooOld(words) ?? new Error(words || t("GitLab gave no answer."));
  }
  const token = typeof r?.token === "string" ? r.token.trim() : "";
  if (!token) throw new Error(t("GitLab didn't give a token."));
  const scopes = Array.isArray(r?.scopes) ? r.scopes.map(String) : [];
  const expires = typeof r?.expiresAt === "string" ? r.expiresAt : "";
  const { getConnector, updateConnector } = await import("@/lib/connectors/store");
  const before = getConnector("gitlab");
  updateConnector("gitlab", { authKind: "token", token, driver: "api", scope: scopes.join(" "), connectedAt: new Date().toISOString() });
  try {
    const me = await (await import("@/lib/gitlab/api")).whoAmI();
    // (an OAuth sign-in before: forgotten — the token is the way now)
    updateConnector("gitlab", { account: me.username, ...(before.authKind === "oauth" ? { accessToken: "", refreshToken: "", expiresAt: 0 } : {}) });
    await noteSignedIn(me.name || me.username);
    return { user: me.username, scopes, expires };
  } catch (e) {
    updateConnector("gitlab", { authKind: before.authKind, token: before.token, driver: before.driver, scope: before.scope, connectedAt: before.connectedAt, account: before.account });
    throw new Error(t("The GitLab token was made, but GitLab doesn't take it: {why}", { why: (e instanceof Error ? e.message : String(e)).slice(0, 200) }));
  }
}

async function noteSignedIn(user: string): Promise<void> {
  const { gitlabAddress } = await import("@/lib/gitlab/store");
  setPref(SIGNED_IN, { base: gitlabAddress().base, user, at: new Date().toISOString() } satisfies SignedIn);
}

/** group/sub/project — no part only dots (it names a folder here). */
const PROJECT = /^(?!(?:.*\/)?\.+(?:\/|$))[\w.-]+(\/[\w.-]+)+$/;
export const isProjectPath = (v: string) => PROJECT.test(v);

/** The host a clone address points at (https://host/…, ssh://git@host:port/…, git@host:group/x.git); null for anything else. */
export function hostOfClone(url: string): string | null {
  const u = String(url ?? "").trim();
  if (/^https?:\/\//i.test(u) || /^ssh:\/\//i.test(u)) {
    try {
      return new URL(u).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  return /^[\w.-]+@([\w.-]+):(?!\/)[\w./-]+$/.exec(u)?.[1]?.toLowerCase() ?? null;
}

/** The addresses to clone from, in the order tried: SSH when this computer has a key, then HTTPS — only ones on your GitLab. */
export function cloneUrls(v: { ssh?: string; http?: string }, base: string, hasKey: boolean): string[] {
  let host: string;
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    return [];
  }
  const ok = (u: string | undefined) => !!u && hostOfClone(u) === host;
  return [...(hasKey && ok(v.ssh) ? [v.ssh!.trim()] : []), ...(ok(v.http) ? [v.http!.trim()] : [])];
}

/** The folder a project is cloned to: <folder>/<its last part>. */
export const cloneDir = (folder: string, project: string) => path.join(folder, project.split("/").pop()!);

/** git with its output; never asks on a terminal (there is none). */
function git(args: string[], cwd: string, env: Record<string, string> = {}): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 15 * 60_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: `${stderr ?? ""}${stdout ?? ""}`.trim() || String(err?.message ?? "") }),
    );
  });
}

/** git's own SSH command — set by you (the environment, or git's global config): then that one is used, not Zeff's. */
async function ownSshCommand(): Promise<boolean> {
  if (process.env.GIT_SSH_COMMAND?.trim()) return true;
  return (await git(["config", "--global", "--get", "core.sshCommand"], process.cwd())).ok;
}

export type AddedProject = { name: string; path: string; reused: boolean; via: "ssh" | "https" | null };

/**
 * A project to work on: cloned into the folder (SSH first when this computer has a key, else HTTPS — Git's own sign-in may ask), or the
 * clone already there taken; then in Repos with the Jira board whose tickets go to it (a repo for it already: the board added to it).
 */
export async function addProject(v: { project: string; ssh?: string; http?: string; board?: number | null; folder: string }): Promise<AddedProject> {
  const project = String(v.project ?? "").trim();
  if (!PROJECT.test(project)) throw new Error(t("“{project}” isn't a GitLab project (group/project).", { project }));
  const folder = String(v.folder ?? "").trim().replace(/^["']|["']$/g, "");
  if (!folder || !path.isAbsolute(folder)) throw new Error(t("The folder must be a full path (like {example}).", { example: path.dirname(process.cwd()) }));
  const board = Number.isInteger(v.board) && Number(v.board) > 0 ? Number(v.board) : null;
  const { listRepos, saveRepo, sshKeyFiles } = await import("@/lib/repos");
  const { getGitlabSettings } = await import("@/lib/gitlab/store");
  setPref("setup.gitlabFolder", folder);

  const known = listRepos().find((r) => r.gitlabProject === project);
  const withBoard = (boards: number[]) => [...new Set([...boards, ...(board ? [board] : [])])];
  if (known?.ok) {
    if (board && !known.boards.includes(board)) {
      const { name, path: p, gitlabProject, tickets, instructions, delivery } = known;
      saveRepo({ name, path: p, gitlabProject, tickets, instructions, delivery, boards: withBoard(known.boards) }, known.id);
    }
    return { name: known.name, path: known.path, reused: true, via: null };
  }

  const dir = cloneDir(folder, project);
  let via: AddedProject["via"] = null;
  const there = fs.existsSync(/*turbopackIgnore: true*/ dir);
  if (there && fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, ".git"))) {
    // (a clone there already: taken as it is)
  } else if (there && fs.readdirSync(/*turbopackIgnore: true*/ dir).length) {
    throw new Error(t("{dir} is there already and isn't a git repo — choose another folder.", { dir }));
  } else {
    fs.mkdirSync(/*turbopackIgnore: true*/ folder, { recursive: true });
    const base = tidy(getGitlabSettings().baseUrl);
    const urls = cloneUrls(v, base, sshKeyFiles().length > 0);
    if (!urls.length) throw new Error(t("No address to clone {project} from on {host}.", { project, host: base }));
    // (SSH without a question: no passphrase prompt, a new host's key taken — unless you set git's SSH command yourself)
    const sshEnv = (await ownSshCommand()) ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new" };
    let why = "";
    for (const url of urls) {
      const ssh = !/^https?:/i.test(url);
      const r = await git(["clone", "--", url, dir], folder, ssh ? sshEnv : {});
      if (r.ok) {
        via = ssh ? "ssh" : "https";
        break;
      }
      why = r.out.split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 300);
      // (a half-made folder from the failed try: away, so the next can clone into it)
      fs.rmSync(/*turbopackIgnore: true*/ dir, { recursive: true, force: true });
    }
    if (!via) throw new Error(t("{project} couldn't be cloned: {why}", { project, why }));
  }
  // (a repo for it whose folder is gone: pointed at this clone)
  const input = { name: known?.name || path.basename(dir), path: dir, gitlabProject: project, tickets: known?.tickets ?? [], instructions: known?.instructions ?? "", delivery: known?.delivery ?? ("mr" as const), boards: withBoard(known?.boards ?? []) };
  const saved = known ? saveRepo(input, known.id) : saveRepo(input);
  return { name: saved.name, path: saved.path, reused: !via, via };
}

/** One merge request read from GitLab (its branches, newest commit, who approved it) and kept in GitLab's list. */
export async function readMr(project: string, iid: number) {
  const d = await (await import("@/lib/gitlab/reply")).gitlabMr(project, iid);
  const { saveGitlabItems } = await import("@/lib/gitlab/store");
  saveGitlabItems([
    {
      key: `mr:${d.project}!${d.iid}`,
      kind: "team",
      project: d.project,
      projectUrl: d.projectUrl,
      ref: `!${d.iid}`,
      title: d.title,
      body: d.description,
      author: d.author,
      state: `${d.draft ? "draft · " : ""}${d.state}${d.approvedBy.length ? ` · approved (${d.approvedBy.join(", ")})` : ""}`,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt ?? d.createdAt,
      url: d.url,
      branch: d.source,
      parent: null,
      thread: null,
      resolvedAt: null,
    },
  ]);
  return d;
}

/**
 * A project's clone for a review — a colleague's merge request in a project Zeff has no repo of: cloned where the setup clones to and
 * added to Repos, as the setup does (addProject). From GitLab's own addresses for it (found by its name), else its HTTPS address on
 * your GitLab. The clone's folder.
 */
export async function cloneForReview(project: string): Promise<string> {
  const { getGitlabSettings } = await import("@/lib/gitlab/store");
  const base = tidy(getGitlabSettings().baseUrl);
  const want = project.trim().toLowerCase();
  const found = await searchProjects(project.split("/").pop() ?? project).then(
    (list) => list.find((p) => p.path.toLowerCase() === want),
    () => undefined,
  );
  const folder = getPref<string>("setup.gitlabFolder", "") || path.dirname(process.cwd());
  return (await addProject({ project: found?.path ?? project.trim(), ssh: found?.ssh, http: found?.http || `${base}/${project.trim()}.git`, folder })).path;
}

/** A project waiting to be cloned, being cloned, or done — what the setup shows beside it. */
export type CloneItem = { project: string; state: "queued" | "cloning" | "ok" | "failed"; text: string };
type CloneJob = { items: (CloneItem & { v: Parameters<typeof addProject>[0] })[]; running: boolean };
const g = globalThis as unknown as { __zeffGitlabClones?: Map<string, CloneJob> };
const jobs = (g.__zeffGitlabClones ??= new Map());
const jobOf = async (): Promise<CloneJob> => {
  const key = (await import("@/db/accounts")).currentAccountId();
  let job = jobs.get(key);
  if (!job) jobs.set(key, (job = { items: [], running: false }));
  return job;
};

/**
 * Projects to clone (addProject), one after another in the background — a clone takes a while, and the setup shows each one's
 * progress (cloneProgress). A project queued or being cloned already is not queued again. How many were queued.
 */
export async function queueClones(projects: { project: string; ssh?: string; http?: string; board?: number | null }[], opts: { board?: number | null; folder: string }): Promise<number> {
  const folder = String(opts.folder ?? "").trim().replace(/^["']|["']$/g, "");
  if (!folder || !path.isAbsolute(folder)) throw new Error(t("The folder must be a full path (like {example}).", { example: path.dirname(process.cwd()) }));
  const job = await jobOf();
  const account = (await import("@/db/accounts")).currentAccountId();
  let n = 0;
  for (const p of projects) {
    const project = String(p.project ?? "").trim();
    if (!PROJECT.test(project)) throw new Error(t("“{project}” isn't a GitLab project (group/project).", { project }));
    // (named by its path alone: where a search said it is cloned from)
    const seen = seenProjects().get(`${account}:${project}`);
    const ssh = p.ssh || seen?.ssh || "";
    const http = p.http || seen?.http || "";
    if (!ssh && !http) throw new Error(t("Where “{project}” is cloned from isn't known — list your projects again.", { project }));
    if (job.items.some((x) => x.project === project && (x.state === "queued" || x.state === "cloning"))) continue;
    job.items = job.items.filter((x) => x.project !== project);
    job.items.push({ project, state: "queued", text: t("waiting …"), v: { project, ssh, http, board: p.board !== undefined ? p.board : (opts.board ?? null), folder } });
    n++;
  }
  // (kept in this account: its repos and preferences, whichever account is switched to meanwhile)
  if (!job.running) {
    const { inThisAccount } = await import("@/db/accounts");
    void inThisAccount(() => runClones(job));
  }
  return n;
}

async function runClones(job: CloneJob): Promise<void> {
  job.running = true;
  try {
    for (let next = job.items.find((x) => x.state === "queued"); next; next = job.items.find((x) => x.state === "queued")) {
      next.state = "cloning";
      next.text = t("cloning …");
      try {
        const added = await addProject(next.v);
        next.state = "ok";
        next.text = added.via ? t("{name} cloned to {path}.", { name: added.name, path: added.path }) : t("{name} is at {path} already — added.", { name: added.name, path: added.path });
      } catch (e) {
        next.state = "failed";
        next.text = e instanceof Error ? e.message : String(e);
      }
    }
  } finally {
    job.running = false;
  }
}

/** The projects queued since Zeff started, each with how far it got. */
/** How far the cloning got — each project's status (queued | cloning | ok | failed: "status", as a view reads it beside its own state). */
export async function cloneProgress(): Promise<{ running: boolean; items: { project: string; status: CloneItem["state"]; text: string }[] }> {
  const job = await jobOf();
  return { running: job.running, items: job.items.map(({ project, state, text }) => ({ project, status: state, text })) };
}
