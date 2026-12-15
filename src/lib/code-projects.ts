import fs from "node:fs";
import path from "node:path";
import { getSqlite } from "@/db";
import { ValidationError } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { toLocalPath } from "@/lib/hostpath";
import { listRepos, repoForTicket, saveRepo, type RepoView } from "@/lib/repos";

/**
 * Code projects: a folder on this computer ("BMG GSB 11") with the git repos in it — found by themselves and kept as Repos — the Jira
 * boards whose tickets are worked on there, and how branches go: the base branch, the feature branches' names, merge or rebase.
 * A board assigned to a project is assigned to its repos (that is how a worker finds where to work — repos.ts repoForTicket);
 * the branch settings go into the worker's rules. Server only.
 */

export type Integrate = "merge" | "rebase";
export type CodeProject = {
  id: number;
  name: string;
  path: string;
  /** The branch work starts from and goes back into ("main", "develop"). Empty: the repo's own default. */
  baseBranch: string;
  /** How feature branches are named — {type} (feature/fix), {ticket}, {slug}. Empty: Zeff's default (feature/PROJ-1-short-name). */
  branchPattern: string;
  /** How a feature branch takes in the base branch's news: a merge, or a rebase onto it. */
  integrate: Integrate;
  /** The AI workers on this project's tickets use ("copilot", "claude" …) — empty: the LLM settings' worker. */
  backend: string;
  boards: number[];
  createdAt: string;
};

const made = new WeakSet<object>();
function db() {
  const d = getSqlite();
  // (made once per open database — asked for each ticket of a board: the add column failing every time cost more than the read)
  if (made.has(d)) return d;
  d.exec(
    "create table if not exists code_projects (id integer primary key autoincrement, name text not null, path text not null, base_branch text not null default '', branch_pattern text not null default '', integrate text not null default 'merge', boards text not null default '[]', created_at text not null)",
  );
  try {
    d.exec("alter table code_projects add column backend text not null default ''");
  } catch {
    // (there already)
  }
  made.add(d);
  return d;
}

type Row = { id: number; name: string; path: string; base_branch: string; branch_pattern: string; integrate: string; backend?: string; boards: string; created_at: string };
const toView = (r: Row): CodeProject => {
  let boards: number[] = [];
  try {
    boards = (JSON.parse(r.boards) as unknown[]).map(Number).filter(Number.isFinite);
  } catch {
    boards = [];
  }
  return { id: r.id, name: r.name, path: r.path, baseBranch: r.base_branch, branchPattern: r.branch_pattern, integrate: r.integrate === "rebase" ? "rebase" : "merge", backend: r.backend ?? "", boards, createdAt: r.created_at };
};

export const listCodeProjects = (): CodeProject[] => (db().prepare("select * from code_projects order by name collate nocase").all() as Row[]).map(toView);
export const getCodeProject = (id: number): CodeProject | null => {
  const r = db().prepare("select * from code_projects where id = ?").get(id) as Row | undefined;
  return r ? toView(r) : null;
};

const norm = (p: string) => path.resolve(toLocalPath(p.trim())).replace(/[\\/]+$/, "").toLowerCase();
const inside = (dir: string, root: string) => norm(dir) === norm(root) || norm(dir).startsWith(`${norm(root)}${path.sep}`.toLowerCase());

/** The git repos in a folder: the folder itself, and its subfolders two levels down (node_modules and hidden folders left out). */
export function findGitRepos(root: string): string[] {
  const start = path.resolve(toLocalPath(root.trim()));
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, ".git"))) {
      out.push(dir);
      return;
    }
    if (depth >= 2) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(/*turbopackIgnore: true*/ dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") walk(path.join(dir, e.name), depth + 1);
  };
  walk(start, 0);
  return out.slice(0, 50);
}

/** The repos (Zeff's) in a project's folder. */
export const projectRepos = (p: Pick<CodeProject, "path">, all: RepoView[] = listRepos()): RepoView[] => all.filter((r) => inside(r.path, p.path));

/** The project a repo is in (its folder inside the project's). */
export const projectOfRepoPath = (repoPath: string): CodeProject | null => listCodeProjects().find((p) => inside(repoPath, p.path)) ?? null;

/** The project a Jira board is assigned to. */
export const projectOfBoard = (boardId: number): CodeProject | null => listCodeProjects().find((p) => p.boards.includes(boardId)) ?? null;

export type ProjectInput = { name: string; path: string; baseBranch?: string; branchPattern?: string; integrate?: string; backend?: string };

/** A project made or changed; the git repos found in its folder are kept as Repos (new ones added, nothing removed). */
export function saveCodeProject(v: ProjectInput, id?: number): { project: CodeProject; added: string[] } {
  const name = v.name.trim().slice(0, 120);
  const dir = v.path.trim();
  if (!name) throw new ValidationError(t("A project needs a name."));
  if (!dir || !fs.existsSync(/*turbopackIgnore: true*/ path.resolve(toLocalPath(dir)))) throw new ValidationError(t("The folder “{path}” isn't there.", { path: dir }));
  const vals = [name, path.resolve(toLocalPath(dir)), (v.baseBranch ?? "").trim().slice(0, 120), (v.branchPattern ?? "").trim().slice(0, 200), v.integrate === "rebase" ? "rebase" : "merge"];
  let pid = id;
  const backend = /^[a-z-]{0,20}$/.test(v.backend ?? "") ? (v.backend ?? "") : "";
  if (pid) db().prepare("update code_projects set name = ?, path = ?, base_branch = ?, branch_pattern = ?, integrate = ?, backend = ? where id = ?").run(...vals, backend, pid);
  else pid = Number(db().prepare("insert into code_projects (name, path, base_branch, branch_pattern, integrate, backend, boards, created_at) values (?, ?, ?, ?, ?, ?, '[]', ?)").run(...vals, backend, new Date().toISOString()).lastInsertRowid);
  const project = getCodeProject(pid)!;
  // Its git repos as Repos — with the project's boards.
  const known = listRepos();
  const added: string[] = [];
  for (const dirPath of findGitRepos(project.path)) {
    if (known.some((r) => norm(r.path) === norm(dirPath))) continue;
    saveRepo({ name: path.basename(dirPath), path: dirPath, gitlabProject: null, boards: project.boards, tickets: [], instructions: "", delivery: "mr" });
    added.push(path.basename(dirPath));
  }
  return { project, added };
}

/** A Jira board to a project (null: to none) — and so to its repos; the repos of the project it had before let it go. */
export function assignBoard(boardId: number, projectId: number | null): void {
  const d = db();
  for (const p of listCodeProjects()) {
    const has = p.boards.includes(boardId);
    const wants = p.id === projectId;
    if (has === wants) continue;
    const boards = wants ? [...p.boards, boardId] : p.boards.filter((b) => b !== boardId);
    d.prepare("update code_projects set boards = ? where id = ?").run(JSON.stringify(boards), p.id);
    for (const r of projectRepos(p)) {
      const rb = wants ? [...new Set([...r.boards, boardId])] : r.boards.filter((b) => b !== boardId);
      if (rb.length !== r.boards.length) saveRepo({ name: r.name, path: r.path, gitlabProject: r.gitlabProject, boards: rb, tickets: r.tickets, instructions: r.instructions, delivery: r.delivery }, r.id);
    }
  }
}

/** The project's branch rules for a worker on one of its repos (German, as the worker's other rules). Empty: none set. */
export function projectRulesFor(repoPath: string | null | undefined): string {
  const p = repoPath ? projectOfRepoPath(repoPath) : null;
  if (!p) return "";
  const lines = [
    `Projekt „${p.name}“ (${p.path}).`,
    p.baseBranch ? `Basis-Branch: ${p.baseBranch} — Feature-Branches gehen davon ab und dorthin zurück.` : "",
    p.branchPattern ? `Feature-Branches heißen nach dem Muster ${p.branchPattern} ({type} = feature oder fix, {ticket} = der Ticket-Key, {slug} = kurz, was sich ändert).` : "",
    p.integrate === "rebase" ? "Neues vom Basis-Branch holst du per Rebase auf ihn (kein Merge-Commit); vor dem Push: rebase, dann force-with-lease." : "Neues vom Basis-Branch holst du per Merge in den Feature-Branch (kein Rebase, kein Force-Push).",
  ];
  return lines.filter(Boolean).join("\n");
}

/** The AI a worker on this ticket uses by default: the project's (of the repo the ticket's work goes to) — none: not set there. */
export function projectBackendForTicket(ticket: string | null | undefined): string | null {
  if (!ticket?.trim()) return null;
  const repo = repoForTicket(ticket)?.repo;
  const p = repo ? projectOfRepoPath(repo.path) : null;
  return p?.backend || null;
}
