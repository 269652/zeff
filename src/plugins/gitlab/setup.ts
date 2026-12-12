import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { envAddresses, exampleAddresses } from "@/lib/env-file";
import { t } from "@/lib/i18n/server";
import { getPref, setPref } from "@/lib/prefs";

/**
 * GitLab's part of the setup assistant (setup-steps.tsx): your GitLab's address — this account's, else the one `.env` names, else
 * `.env.example`'s example —, the sign-in in the automation Chrome, then your projects to work on: each one cloned into a folder next to
 * Zeff (one already there is taken as it is) and added to Repos with the Jira board whose tickets go to it — where the agents work on a
 * ticket. Server only.
 */

const DEFAULT_BASE = "https://gitlab.com";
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
};

export async function gitlabSetupState(): Promise<GitlabSetupState> {
  const { getGitlabSettings } = await import("@/lib/gitlab/store");
  const { driverOf } = await import("@/lib/connectors/store");
  const { listJiraBoards } = await import("@/lib/jira/store");
  const { listRepos } = await import("@/lib/repos");
  const own = tidy(getGitlabSettings().baseUrl);
  const file = tidy(envAddresses().GITLAB_URL ?? "");
  const env = tidy(process.env.GITLAB_URL ?? "");
  const example = tidy(exampleAddresses().GITLAB_URL ?? "");
  // (GitLab.com is what a new account starts with: an address .env names is the one meant — unless you saved GitLab.com yourself)
  const chosen = (own && own !== DEFAULT_BASE) || getPref<boolean>("setup.gitlabSaved", false);
  const [base, from]: [string, GitlabSetupState["from"]] =
    chosen ? [own, "account"] : file ? [file, "env-file"] : env ? [env, "env"] : example ? [example, "example"] : [own || DEFAULT_BASE, "default"];
  return {
    base,
    from,
    api: driverOf("gitlab") === "api",
    folder: getPref<string>("setup.gitlabFolder", "") || path.dirname(process.cwd()),
    boards: listJiraBoards()
      .filter((b) => b.enabled)
      .map((b) => ({ id: b.id, name: b.name })),
    repos: listRepos().map((r) => ({ id: r.id, name: r.name, path: r.path, project: r.gitlabProject, boards: r.boards, ok: r.ok })),
  };
}

/** The address kept for this account (what the GitLab sync and the agents' merge requests use). */
export async function saveGitlabAddress(base: string): Promise<string> {
  const v = tidy(base);
  if (!isAddress(v)) throw new Error(t("Your GitLab's address, like https://git.example.com"));
  (await import("@/lib/gitlab/store")).updateGitlabSettings({ baseUrl: v });
  setPref("setup.gitlabSaved", true);
  return v;
}

/** GitLab in front in the automation Chrome, to sign in there. */
export async function openGitlabSignIn(): Promise<{ ok: boolean; message: string }> {
  const base = tidy((await import("@/lib/gitlab/store")).getGitlabSettings().baseUrl);
  const { openInAutomationChrome } = await import("@/lib/attention");
  return openInAutomationChrome(`${base}/`, "GitLab");
}

/** Your projects by name (the API through the browser you signed in with, or the token). */
export async function searchProjects(q: string) {
  return (await import("@/lib/gitlab/reply")).gitlabProjects(String(q ?? "").trim());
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
