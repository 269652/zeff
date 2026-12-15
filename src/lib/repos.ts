import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc, eq, isNotNull, like, or, sql } from "drizzle-orm";
import { cachedStatement, getDb, getSqlite, schema } from "@/db";
import type { Repo } from "@/db/schema";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { toHostPath, toLocalPath } from "@/lib/hostpath";
import { listJiraBoards } from "@/lib/jira/store";

const { repos, gitlabItems } = schema;

/** A repo as the pages show it — and whether its folder is a git repo here, on which branch. */
export type RepoView = {
  id: number;
  name: string;
  path: string;
  gitlabProject: string | null;
  boards: number[];
  tickets: string[];
  instructions: string;
  /** mr: push a feature branch, open a merge request, merge once approved · direct: merge into the default branch and push. */
  delivery: "mr" | "direct";
  /** The folder is there and a git repo. */
  ok: boolean;
  branch: string | null;
  /** The SSH key it pushes and fetches with (null: git's default) — repoSshKey. */
  sshKey: string | null;
};

const parse = <T>(json: string, fallback: T): T => {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
};

const isRepo = (dir: string) => !!dir && fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, ".git"));

/** The branch checked out (read from .git/HEAD — no git call for a page). */
function branchOf(dir: string): string | null {
  try {
    const head = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, ".git", "HEAD"), "utf8").trim();
    return head.startsWith("ref: refs/heads/") ? head.slice(16) : head.slice(0, 8);
  } catch {
    return null;
  }
}

function toView(r: Repo): RepoView {
  // Kept as the host's path; in a container (ZEFF_PATH_MAP) used as the mounted one.
  const dir = toLocalPath(r.path);
  const ok = isRepo(dir);
  return {
    id: r.id,
    name: r.name,
    path: dir,
    gitlabProject: r.gitlabProject,
    boards: parse<number[]>(r.boards, []).filter(Number.isInteger),
    tickets: parse<string[]>(r.tickets, []).filter((t) => typeof t === "string"),
    instructions: r.instructions,
    delivery: r.delivery === "direct" ? "direct" : "mr",
    ok,
    branch: ok ? branchOf(dir) : null,
    sshKey: ok ? repoSshKey(dir) : null,
  };
}

// (kept a moment, per database: a board asks for each of its jobs which repo and AI it goes to — each asked read every repo folder again;
// the same list for a while also lets repoForTicket answer each ticket once. Changed here: forgotten at once.)
const kept = new WeakMap<object, { at: number; list: RepoView[] }>();
const KEEP_MS = 1500;
const forgetRepos = () => void kept.delete(getDb());

export function listRepos(): RepoView[] {
  const d = getDb();
  const had = kept.get(d);
  if (had && Date.now() - had.at < KEEP_MS) return had.list;
  const list = d.select().from(repos).orderBy(asc(repos.name)).all().map(toView);
  kept.set(d, { at: Date.now(), list });
  return list;
}

export type RepoInput = { name: string; path: string; gitlabProject: string | null; boards: number[]; tickets: string[]; instructions: string; delivery: "mr" | "direct"; /** The SSH key to push with ("": git's default; not given: as it is). */ sshKey?: string | null };

const KEY = /^[A-Z][A-Z0-9]+-\d+$/;

function clean(input: RepoInput): RepoInput {
  const p = input.path.trim().replace(/^["']|["']$/g, "");
  if (!p) throw new ValidationError(t("The repo's folder is needed."));
  if (!isRepo(toLocalPath(p))) throw new ValidationError(t("{path} isn't a git repo (no .git there).", { path: p }));
  const tickets = [...new Set(input.tickets.map((t) => t.trim().toUpperCase()).filter(Boolean))];
  const bad = tickets.find((t) => !KEY.test(t));
  if (bad) throw new ValidationError(t("\"{key}\" isn't a ticket key (like PROJ-321).", { key: bad }));
  return {
    name: input.name.trim() || path.basename(p),
    // (a mounted path is kept as the host's)
    path: toHostPath(p),
    gitlabProject: input.gitlabProject?.trim() || null,
    boards: [...new Set(input.boards.filter(Number.isInteger))],
    tickets,
    instructions: input.instructions.trim().slice(0, 4000),
    delivery: input.delivery === "direct" ? "direct" : "mr",
    ...(input.sshKey !== undefined ? { sshKey: input.sshKey?.trim() || null } : {}),
  };
}

/** A new repo, or the one with this id changed. */
export function saveRepo(input: RepoInput, id?: number): RepoView {
  const { sshKey, ...v } = clean(input);
  forgetRepos();
  if (sshKey !== undefined) setRepoSshKey(toLocalPath(v.path), sshKey || null);
  const values = { ...v, boards: JSON.stringify(v.boards), tickets: JSON.stringify(v.tickets) };
  const db = getDb();
  if (id) {
    const row = db.update(repos).set(values).where(eq(repos.id, id)).returning().get();
    if (!row) throw new NotFoundError(t("That repo isn't there any more."));
    return toView(row);
  }
  return toView(db.insert(repos).values(values).returning().get());
}

export function deleteRepo(id: number): void {
  forgetRepos();
  getDb().delete(repos).where(eq(repos.id, id)).run();
}

/** Why a ticket's work goes to a repo: named there, its board's, or where its merge requests are. */
export type RepoMatch = { repo: RepoView; via: "ticket" | "board" | "gitlab" };

/**
 * The repo a ticket's work goes to: one that names the ticket, else the one its Jira board is
 * assigned to, else the one whose GitLab project its merge requests (and branches) are in. A
 * board with several repos: the one its merge requests are in, else the one whose checkout is
 * on a branch named after it, else the first.
 */
export function repoForTicket(ticket: string, all: RepoView[] = listRepos()): RepoMatch | null {
  // Per list of repos (one the caller keeps for a while - a page, a snapshot - or one read just now): each ticket is looked up once.
  let memo = matches.get(all);
  if (!memo) matches.set(all, (memo = new Map()));
  const key = ticket.trim().toUpperCase();
  if (memo.has(key)) return memo.get(key)!;
  const found = lookupRepo(key, all);
  memo.set(key, found);
  return found;
}

const matches = new WeakMap<RepoView[], Map<string, RepoMatch | null>>();

// The GitLab projects each ticket key is named in (a merge request's or a comment's title, a branch): all items read once, kept while
// there are as many as before (and half a minute at most) — each ticket looked up read the whole table with like '%KEY%', on a board of
// 150 jobs 150 times. A key counts where it stands whole (PROJ-1 isn't named in PROJ-12), in any case (a branch feature/proj-1).
const keyProjects = new WeakMap<object, { sig: string; at: number; checked: number; map: Map<string, string[]> }>();
function projectsNaming(key: string): string[] {
  const d = getSqlite();
  try {
    let had = keyProjects.get(d);
    // (looked at again at most once a second — a board asks for each of its tickets in one go)
    if (had && Date.now() - had.checked < 1000) return had.map.get(key.toUpperCase()) ?? [];
    const sig = JSON.stringify(d.prepare("select count(*) n, max(rowid) m from gitlab_items").get());
    if (had && had.sig === sig && Date.now() - had.at <= 30_000) had.checked = Date.now();
    else {
      const sets = new Map<string, Set<string>>();
      for (const r of d.prepare("select project, title, branch from gitlab_items").iterate() as Iterable<{ project: string | null; title: string | null; branch: string | null }>) {
        if (!r.project) continue;
        for (const m of `${r.title ?? ""} ${r.branch ?? ""}`.matchAll(/(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]*-\d+(?!\d)/g)) {
          const k = m[0].toUpperCase();
          if (!sets.has(k)) sets.set(k, new Set());
          sets.get(k)!.add(r.project);
        }
      }
      had = { sig, at: Date.now(), checked: Date.now(), map: new Map([...sets].map(([k, v]) => [k, [...v]])) };
      keyProjects.set(d, had);
    }
    return had!.map.get(key.toUpperCase()) ?? [];
  } catch {
    return getDb()
      .selectDistinct({ project: gitlabItems.project })
      .from(gitlabItems)
      .where(or(like(gitlabItems.title, `%${key}%`), like(gitlabItems.branch, `%${key}%`)))
      .all()
      .map((r) => r.project);
  }
}

function lookupRepo(key: string, all: RepoView[]): RepoMatch | null {
  const usable = all.filter((r) => r.ok);
  const named = usable.find((r) => r.tickets.includes(key));
  if (named) return { repo: named, via: "ticket" };
  const projects = projectsNaming(key);
  const hasMrs = (r: RepoView) => !!r.gitlabProject && projects.includes(r.gitlabProject);
  // Every board the ticket is on (the sprint board and the project board alike — jira_board_tickets), its first board when they aren't known.
  // (keys are kept as Jira writes them — upper case: the key's own index; the expression index on upper(key) for any other)
  const first = ((cachedStatement("select board_id from jira_tickets where key = ?").get(key) ?? cachedStatement("select board_id from jira_tickets where upper(key) = ?").get(key)) as { board_id: number | null } | undefined)?.board_id;
  let boards: number[] = first != null ? [first] : [];
  try {
    const rows = cachedStatement("select board_id from jira_board_tickets where key = ?").all(key) as { board_id: number }[];
    if (rows.length) boards = [...new Set([...rows.map((r) => r.board_id), ...boards])];
  } catch {
    // (no memberships read yet)
  }
  const onBoard = usable.filter((r) => r.boards.some((b) => boards.includes(b)));
  if (onBoard.length) {
    const onItsBranch = (r: RepoView) => KEY.test(key) && !!r.branch && new RegExp(`(^|[^A-Za-z0-9])${key}(?![0-9])`, "i").test(r.branch);
    return { repo: onBoard.find(hasMrs) ?? onBoard.find(onItsBranch) ?? onBoard[0], via: "board" };
  }
  const inProject = usable.find(hasMrs);
  return inProject ? { repo: inProject, via: "gitlab" } : null;
}

/** The folders Claude Code knows (~/.claude.json) that are git repos. */
function knownFolders(): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ path.join(os.homedir(), ".claude.json"), "utf8")) as { projects?: Record<string, unknown> };
    return [...new Set(Object.keys(j.projects ?? {}).map((p) => path.normalize(p)))].filter(isRepo);
  } catch {
    return [];
  }
}

/** What the Repos page offers: the GitLab projects the sync knows (with a folder here that looks like each), and the Jira boards. */
export function repoChoices(): {
  projects: { project: string; url: string; folder: string | null }[];
  boards: { id: number; name: string; enabled: boolean; projectKey: string | null }[];
} {
  const folders = knownFolders();
  const projects = getDb()
    .select({ project: gitlabItems.project, url: gitlabItems.projectUrl, n: sql<number>`count(*)` })
    .from(gitlabItems)
    .where(isNotNull(gitlabItems.project))
    .groupBy(gitlabItems.project)
    .orderBy(sql`count(*) desc`)
    .all()
    .map((p) => ({
      project: p.project,
      url: p.url,
      folder: folders.find((f) => path.basename(f).toLowerCase() === p.project.split("/").pop()!.toLowerCase()) ?? null,
    }));
  const boards = listJiraBoards().map((b) => ({ id: b.id, name: b.name, enabled: b.enabled, projectKey: b.projectKey }));
  return { projects, boards };
}


/**
 * The SSH key a repo pushes and fetches with — kept where git itself reads it (the repo's `core.sshCommand`): every git call on it uses it,
 * Zeff's, its workers' (their worktrees share the repo's config) and your own. Null: git's default key.
 */
export function repoSshKey(dir: string): string | null {
  try {
    const cfg = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, ".git", "config"), "utf8");
    const cmd = /^\s*sshCommand\s*=\s*(.+)$/im.exec(cfg)?.[1] ?? "";
    return /-i\s+"([^"]+)"|-i\s+(\S+)/.exec(cmd)?.slice(1).find(Boolean) ?? null;
  } catch {
    return null;
  }
}

/** The repo's SSH key set (the private key's path) — or, null, git's default again. */
export function setRepoSshKey(dir: string, key: string | null): void {
  forgetRepos();
  const git = (args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore", windowsHide: true });
  if (!key) {
    try {
      git(["config", "--unset", "core.sshCommand"]);
    } catch {
      // (none set)
    }
    return;
  }
  if (!fs.existsSync(/*turbopackIgnore: true*/ key)) throw new ValidationError(t("There is no key at {path}.", { path: key }));
  // (forward slashes: git's ssh reads them on Windows too; only this key — not every key ssh would try first)
  git(["config", "core.sshCommand", `ssh -i "${key.replace(/\\/g, "/")}" -o IdentitiesOnly=yes`]);
}

/** The SSH keys on this computer (~/.ssh, each with its .pub beside it): their paths — names only, never their contents. */
export function sshKeyFiles(): string[] {
  const dir = path.join(os.homedir(), ".ssh");
  try {
    const names = fs.readdirSync(/*turbopackIgnore: true*/ dir);
    return names.filter((n) => names.includes(`${n}.pub`)).map((n) => path.join(dir, n).replace(/\\/g, "/"));
  } catch {
    return [];
  }
}
