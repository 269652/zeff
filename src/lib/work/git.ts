import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gitFailure } from "@/lib/git";
import { t } from "@/lib/i18n/server";

/** git in a folder: its output (trimmed), or throws with what git said. */
export function git(cwd: string, args: string[], timeoutMs = 60000): string {
  forgetReadsOnWrite(args);
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", timeout: timeoutMs, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (e) {
    throw gitFailure(e); // git not installed: says so (and what to do), not "spawnSync git ENOENT"
  }
}

const tryGit = (cwd: string, args: string[]) => {
  try {
    return git(cwd, args);
  } catch {
    return "";
  }
};

const isRepo = (dir: string) => fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, ".git"));

/**
 * Where a worker on a ticket starts from: the ticket's own branch (the newest local or remote
 * branch with its key in the name — the merge request's), else the repo's default branch
 * (origin/HEAD), else what's checked out.
 */
export function baseFor(repo: string, ticket: string): string {
  const refs = tryGit(repo, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads", "refs/remotes"])
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean);
  const key = new RegExp(`(^|[^A-Za-z0-9])${ticket}(?![0-9])`, "i");
  // Not another worker's branch (zeff/…, also as pushed: origin/zeff/…).
  const own = refs.find((r) => key.test(r) && !/^(origin\/)?zeff\//.test(r));
  if (own) return own;
  const head = tryGit(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return head || "HEAD";
}

/**
 * A worktree of its own for a run: a new branch zeff/<ticket>-w<id> from `base`, in a folder
 * next to the repo (<parent>/.zeff-worktrees/<repo>-w<id>) — the checkout and what's in progress
 * there stay untouched.
 */
export function addWorktree(repo: string, ticket: string, runId: number, base: string, preferred?: string): { cwd: string; branch: string; baseSha: string } {
  const baseSha = git(repo, ["rev-parse", base]);
  // A name already taken (a branch or folder left from before): the next free one.
  const taken = (b: string, dir: string) => !!tryGit(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]) || fs.existsSync(/*turbopackIgnore: true*/ dir);
  const prefix = ticket.trim() || "run";
  const name = (n: number) => (n ? `-w${runId}-${n + 1}` : `-w${runId}`);
  let n = 0;
  while (taken(`zeff/${prefix}${name(n)}`, path.join(path.dirname(repo), ".zeff-worktrees", `${path.basename(repo)}${name(n)}`)) && n < 20) n++;
  // Its branch: the name asked for (feature/PROJ-1-footer-link — a branch GitLab and the delivery can use), the next free one when it is taken; else zeff/<ticket>-w<run>.
  let branch = `zeff/${prefix}${name(n)}`;
  if (preferred && /^[A-Za-z0-9._/-]+$/.test(preferred) && tryGit(repo, ["check-ref-format", "--branch", preferred]) !== null) {
    for (let i = 1; i <= 6; i++) {
      const candidate = i === 1 ? preferred : `${preferred}-${i}`;
      if (!tryGit(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`]) && !tryGit(repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${candidate}`])) {
        branch = candidate;
        break;
      }
    }
  }
  const cwd = path.join(path.dirname(repo), ".zeff-worktrees", `${path.basename(repo)}${name(n)}`);
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(cwd), { recursive: true });
  // Without the repo's hooks: a post-checkout hook (CaptainHook: vendor/bin/captainhook) fails in
  // a fresh worktree that has no vendor yet — and would fail the whole checkout with it.
  const noHooks = path.join(path.dirname(cwd), ".no-hooks");
  fs.mkdirSync(/*turbopackIgnore: true*/ noHooks, { recursive: true });
  try {
    git(repo, ["-c", `core.hooksPath=${noHooks}`, "worktree", "add", "--quiet", "-b", branch, cwd, baseSha], 300000);
  } catch (e) {
    // Half made: gone again, so the next try starts clean.
    tryGit(repo, ["worktree", "remove", "--force", cwd]);
    tryGit(repo, ["branch", "-D", branch]);
    throw e;
  }
  return { cwd, branch, baseSha };
}

// ---------------------------------------------------------------------------------------------------------------------
// The same, without blocking the server: a worktree of a big repo takes seconds to check out, and while git ran inside the server's
// own thread nothing else was answered (a card dragged to "Ready" waited for it).
// ---------------------------------------------------------------------------------------------------------------------

/** git in a folder, asynchronously: its output (trimmed), or throws with what git said. */
export function gitA(cwd: string, args: string[], timeoutMs = 60000): Promise<string> {
  forgetReadsOnWrite(args);
  return new Promise((resolve, reject) =>
    execFile("git", args, { cwd, encoding: "utf8", timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, out) => (err ? reject(gitFailure(err)) : resolve(String(out).trim()))),
  );
}
const tryGitA = (cwd: string, args: string[]) => gitA(cwd, args).catch(() => "");

// What a page shows of many worktrees at once (an agents board: each job's head, push state, uncommitted files): read without blocking,
// a few at a time, each answer kept a few seconds — a board of finished jobs ran several git processes per job, one after the other,
// in the server's own thread, on every open. Any git that changes something (through git / gitA here) forgets all that was kept: worktrees
// share their repository's branches, so a push or fetch in one folder changes what another shows.
const READ_TTL_MS = 15000;
const reads = new Map<string, { at: number; v: Promise<string> }>();
let reading = 0;
const waiting: (() => void)[] = [];
async function oneAtATime<T>(f: () => Promise<T>): Promise<T> {
  if (reading >= 6) await new Promise<void>((r) => waiting.push(r));
  reading++;
  try {
    return await f();
  } finally {
    reading--;
    waiting.shift()?.();
  }
}
const WRITES = new Set(["push", "commit", "fetch", "pull", "merge", "rebase", "reset", "checkout", "switch", "branch", "worktree", "add", "rm", "mv", "stash", "cherry-pick", "revert", "tag", "am", "apply", "clean", "restore"]);
function forgetReadsOnWrite(args: string[]): void {
  if (!reads.size) return;
  let i = 0;
  while (args[i] === "-c" || args[i] === "-C") i += 2; // git -c key=value worktree add …
  if (WRITES.has(args[i] ?? "")) reads.clear();
}
function keptRead(cwd: string, args: string[]): Promise<string> {
  const key = `${path.resolve(cwd)}\0${args.join("\0")}`;
  const had = reads.get(key);
  if (had && Date.now() - had.at < READ_TTL_MS) return had.v;
  if (reads.size > 2000) for (const [k, r] of reads) if (Date.now() - r.at >= READ_TTL_MS) reads.delete(k);
  const v = oneAtATime(() => tryGitA(cwd, args));
  reads.set(key, { at: Date.now(), v });
  return v;
}

/** headCommit, without blocking (kept a few seconds). */
export async function headCommitAsync(folder: string, branch?: string): Promise<{ sha: string; at: string } | null> {
  const [sha, at] = (await keptRead(folder, ["log", "-1", "--format=%H %cI", ...(branch ? [`refs/heads/${branch}`] : [])])).trim().split(" ");
  return sha && at ? { sha, at } : null;
}
/**
 * Where a branch's own commits end: its local branch when there is one — not the folder's HEAD, which may be another branch now (a later
 * round, a look at main): counted at HEAD, new commits of the branch read as "pushed" and no Push was offered.
 */
async function tipOfA(folder: string, branch: string): Promise<string> {
  return (await keptRead(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).trim() ? `refs/heads/${branch}` : "HEAD";
}
/** pushState, without blocking (kept a few seconds). */
export async function pushStateAsync(folder: string, branch: string): Promise<{ onRemote: boolean; ahead: number; sha?: string; at?: string }> {
  if (!branch) return { onRemote: false, ahead: 0 };
  const [sha, at] = (await keptRead(folder, ["log", "-1", "--format=%h %cI", `refs/remotes/origin/${branch}`])).trim().split(" ");
  if (!sha) return { onRemote: false, ahead: 0 };
  return { onRemote: true, ahead: Number((await keptRead(folder, ["rev-list", "--count", `origin/${branch}..${await tipOfA(folder, branch)}`])).trim()) || 0, sha, ...(at ? { at } : {}) };
}
/**
 * Of the names a branch may go by (the merge request's, the one the delivery proposed, the run's), the first that is on the remote, with
 * its push state — none there: the first name. A worker that renamed its branch after the delivery was proposed pushed it under the new one.
 */
export async function pushedUnder(folder: string, names: string[]): Promise<{ branch: string; state: { onRemote: boolean; ahead: number; sha?: string; at?: string } } | null> {
  const list = [...new Set(names.map((b) => b.replace(/^origin\//, "")).filter(Boolean))];
  if (!list.length) return null;
  const states = await Promise.all(list.map((b) => pushStateAsync(folder, b)));
  const at = Math.max(0, states.findIndex((s) => s.onRemote));
  return { branch: list[at], state: states[at] };
}
/** uncommittedFiles, without blocking (kept a few seconds). */
export async function uncommittedFilesAsync(folder: string): Promise<string[]> {
  return (await keptRead(folder, ["status", "--porcelain", "--untracked-files=no"]))
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** baseFor, without blocking. */
export async function baseForAsync(repo: string, ticket: string): Promise<string> {
  const refs = (await tryGitA(repo, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads", "refs/remotes"]))
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean);
  const key = new RegExp(`(^|[^A-Za-z0-9])${ticket}(?![0-9])`, "i");
  const own = refs.find((r) => key.test(r) && !/^(origin\/)?zeff\//.test(r));
  if (own) return own;
  const head = await tryGitA(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return head || "HEAD";
}

/** addWorktree, without blocking: the same names, the same folder, the same clean-up of a half made one. */
export async function addWorktreeAsync(repo: string, ticket: string, runId: number, base: string, preferred?: string): Promise<{ cwd: string; branch: string; baseSha: string }> {
  const baseSha = await gitA(repo, ["rev-parse", base]);
  const prefix = ticket.trim() || "run";
  const name = (n: number) => (n ? `-w${runId}-${n + 1}` : `-w${runId}`);
  const folderOf = (n: number) => path.join(path.dirname(repo), ".zeff-worktrees", `${path.basename(repo)}${name(n)}`);
  const hasBranch = async (b: string) => !!(await tryGitA(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]));
  let n = 0;
  while (n < 20 && ((await hasBranch(`zeff/${prefix}${name(n)}`)) || fs.existsSync(/*turbopackIgnore: true*/ folderOf(n)))) n++;
  let branch = `zeff/${prefix}${name(n)}`;
  if (preferred && /^[A-Za-z0-9._/-]+$/.test(preferred) && (await gitA(repo, ["check-ref-format", "--branch", preferred]).then(() => true, () => false))) {
    for (let i = 1; i <= 6; i++) {
      const candidate = i === 1 ? preferred : `${preferred}-${i}`;
      if (!(await hasBranch(candidate)) && !(await tryGitA(repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${candidate}`]))) {
        branch = candidate;
        break;
      }
    }
  }
  const cwd = folderOf(n);
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(cwd), { recursive: true });
  const noHooks = path.join(path.dirname(cwd), ".no-hooks");
  fs.mkdirSync(/*turbopackIgnore: true*/ noHooks, { recursive: true });
  try {
    await gitA(repo, ["-c", `core.hooksPath=${noHooks}`, "worktree", "add", "--quiet", "-b", branch, cwd, baseSha], 300000);
  } catch (e) {
    await tryGitA(repo, ["worktree", "remove", "--force", cwd]);
    await tryGitA(repo, ["branch", "-D", branch]);
    throw e;
  }
  return { cwd, branch, baseSha };
}

/** What a run changed, as git sees it now: commits since it started, and files not committed. */
export function gitSummary(cwd: string, baseSha: string | null): string {
  if (!cwd || !isRepo(cwd)) return ""; // a worktree's .git is a file: there too
  const parts: string[] = [];
  const commits = baseSha ? tryGit(cwd, ["log", "--oneline", "--no-decorate", `${baseSha}..HEAD`]) : "";
  if (commits) parts.push(`${t("Commits:")}\n${commits}`);
  const stat = baseSha ? tryGit(cwd, ["diff", "--stat", baseSha]) : "";
  if (stat) parts.push(`${t("Changed since the start:")}\n${stat}`);
  const status = tryGit(cwd, ["status", "--short"]);
  if (status) parts.push(`${t("Not committed:")}\n${status}`);
  return parts.join("\n\n").slice(0, 6000);
}

/** The git repo a folder is in: its top folder (null: not in one). */
export function repoRoot(folder: string): string | null {
  if (!folder || !fs.existsSync(/*turbopackIgnore: true*/ folder)) return null;
  const top = tryGit(folder, ["rev-parse", "--show-toplevel"]);
  return top ? path.resolve(top) : null;
}

export type BranchInfo = {
  /** Local name; a branch only on the remote: its name without "origin/". */
  name: string;
  /** Only on the remote so far (a local tracking branch is made when it is used). */
  remote: boolean;
  /** Checked out in the folder asked about. */
  current: boolean;
  /** Checked out in another worktree (it can't be checked out twice): that folder. */
  worktree: string | null;
};

/** The branches of a repo (newest first) and which are checked out where — worktrees included. `folder`: the checkout asked about (a worktree's own folder, or the repo). */
export function listBranches(folder: string): { current: string | null; branches: BranchInfo[] } {
  const here = path.resolve(folder);
  const used = new Map<string, string>();
  let dir = "";
  for (const line of tryGit(folder, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (line.startsWith("worktree ")) dir = path.resolve(line.slice(9).trim());
    else if (line.startsWith("branch refs/heads/")) used.set(line.slice(18).trim(), dir);
  }
  const current = tryGit(folder, ["symbolic-ref", "--short", "-q", "HEAD"]) || null;
  const out: BranchInfo[] = [];
  const seen = new Set<string>();
  const refs = tryGit(folder, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"]).split("\n").map((r) => r.trim()).filter(Boolean);
  // Local branches first, then those only on a remote.
  for (const remote of [false, true]) {
    for (const ref of refs) {
      const isRemote = ref.startsWith("refs/remotes/");
      if (isRemote !== remote) continue;
      const name = isRemote ? ref.replace(/^refs\/remotes\/[^/]+\//, "") : ref.replace(/^refs\/heads\//, "");
      if (!name || name === "HEAD" || seen.has(name)) continue;
      seen.add(name);
      const wt = used.get(name) ?? null;
      out.push({ name, remote: isRemote, current: name === current && (!wt || wt === here), worktree: wt && wt !== here ? wt : null });
    }
  }
  return { current, branches: out.slice(0, 400) };
}

/** Where git's hooks are switched off for what Zeff does in a fresh folder (see addWorktree). */
export function noHooksFor(dir: string): string {
  const d = path.join(path.dirname(dir), ".no-hooks");
  fs.mkdirSync(/*turbopackIgnore: true*/ d, { recursive: true });
  return d;
}

/**
 * A worktree on an existing branch (the work goes on that branch, in a folder of its own): a
 * branch only on the remote gets a local one tracking it. A branch already checked out elsewhere
 * can't be — the error says where.
 */
export function addBranchWorktree(repo: string, branch: string, runId: number): { cwd: string; branch: string; baseSha: string } {
  const info = listBranches(repo).branches.find((b) => b.name === branch);
  if (!info) throw new Error(`Branch ${branch} doesn't exist in ${repo}.`);
  const holder = info.worktree ?? (info.current ? repo : null);
  if (holder) throw new Error(`Branch ${branch} is checked out in ${holder} already - pick another, or start a new branch from it.`);
  const safe = branch.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 60);
  let cwd = path.join(path.dirname(repo), ".zeff-worktrees", `${path.basename(repo)}-${safe}-w${runId}`);
  for (let n = 2; fs.existsSync(/*turbopackIgnore: true*/ cwd) && n < 20; n++) cwd = path.join(path.dirname(repo), ".zeff-worktrees", `${path.basename(repo)}-${safe}-w${runId}-${n}`);
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(cwd), { recursive: true });
  const hooks = ["-c", `core.hooksPath=${noHooksFor(cwd)}`];
  try {
    if (info.remote) git(repo, [...hooks, "worktree", "add", "--quiet", "--track", "-b", branch, cwd, `origin/${branch}`], 300000);
    else git(repo, [...hooks, "worktree", "add", "--quiet", cwd, branch], 300000);
  } catch (e) {
    tryGit(repo, ["worktree", "remove", "--force", cwd]);
    throw e;
  }
  return { cwd, branch, baseSha: git(cwd, ["rev-parse", "HEAD"]) };
}

/**
 * Switch the branch of a checkout (the session's worktree, or the repo): only when nothing is
 * uncommitted and the branch isn't checked out in another worktree. Returns the branch now.
 */
export function switchBranch(cwd: string, branch: string): string {
  const { branches, current } = listBranches(cwd);
  const info = branches.find((b) => b.name === branch);
  if (!info) throw new Error(`Branch ${branch} doesn't exist.`);
  if (info.worktree) throw new Error(`Branch ${branch} is checked out in ${info.worktree} - it can't be checked out twice.`);
  if (current === branch) return branch;
  const dirty = tryGit(cwd, ["status", "--porcelain"]);
  if (dirty) throw new Error(`There are uncommitted changes in ${cwd} - commit or stash them first:\n${dirty.split("\n").slice(0, 6).join("\n")}`);
  git(cwd, ["-c", `core.hooksPath=${noHooksFor(cwd)}`, "switch", "--quiet", branch], 120000);
  return tryGit(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]) || branch;
}

/** The folder a branch is checked out in — the repo itself or one of its worktrees; null: none (or not a repo). */
export function branchFolder(repo: string, branch: string): string | null {
  let dir: string | null = null;
  for (const line of tryGit(repo, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (line.startsWith("worktree ")) dir = line.slice(9).trim();
    else if (line.trim() === `branch refs/heads/${branch}`) return dir;
  }
  return null;
}

/** The newest commit where a folder stands: its hash and when it was made (ISO) — null: not a repo. */
export function headCommit(folder: string, branch?: string): { sha: string; at: string } | null {
  const [sha, at] = tryGit(folder, ["log", "-1", "--format=%H %cI", ...(branch ? [`refs/heads/${branch}`] : [])]).trim().split(" ");
  return sha && at ? { sha, at } : null;
}

/** Whether a branch is on the remote as Zeff last saw it (origin/<branch>), and how many commits it has that the remote doesn't. */
export function pushState(folder: string, branch: string): { onRemote: boolean; ahead: number; sha?: string; at?: string } {
  if (!branch) return { onRemote: false, ahead: 0 };
  const [sha, at] = tryGit(folder, ["log", "-1", "--format=%h %cI", `refs/remotes/origin/${branch}`]).trim().split(" ");
  if (!sha) return { onRemote: false, ahead: 0 };
  return { onRemote: true, ahead: Number(tryGit(folder, ["rev-list", "--count", `origin/${branch}..${tryGit(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).trim() ? `refs/heads/${branch}` : "HEAD"}`]).trim()) || 0, sha, ...(at ? { at } : {}) };
}

/** What is changed in a folder but not committed — git's tracked files only ("M path/file.ts"); a new file nobody added doesn't count. */
export function uncommittedFiles(folder: string): string[] {
  return tryGit(folder, ["status", "--porcelain", "--untracked-files=no"])
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

const reached = new Map<string, { at: number; v: RemoteState }>();
export type RemoteState = { ok: boolean; /** The remote's host (gitlab.example.com) — never its address with a login in it. */ host: string | null; error?: string };

/**
 * Whether a repo's remote (origin) answers now — asked as git does (ls-remote), whatever it is (GitLab, GitHub, Bitbucket …), without
 * asking anyone for a password. Kept a minute per folder.
 */
export function remoteReachable(folder: string, remote = "origin", timeoutMs = 12000): Promise<RemoteState> {
  const key = `${path.resolve(folder).toLowerCase()}|${remote}`;
  const was = reached.get(key);
  if (was && Date.now() - was.at < 60000) return Promise.resolve(was.v);
  const url = tryGit(folder, ["remote", "get-url", remote]);
  const host = remoteHost(folder, remote, url);
  if (!url) return Promise.resolve({ ok: false, host: null, error: t("No remote “{remote}” set up.", { remote }) });
  return new Promise((resolve) =>
    execFile(
      "git",
      ["ls-remote", "--heads", remote, "HEAD"],
      { cwd: folder, timeout: timeoutMs, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } },
      (err, _out, stderr) => {
        const silent = !!err && ((err as { killed?: boolean }).killed || !String(stderr ?? "").trim());
        const v: RemoteState = silent ? { ok: false, host, error: t("no answer within {s} s — network or VPN?", { s: Math.round(timeoutMs / 1000) }) } : err ? { ok: false, host, error: (String(stderr || err.message).trim().split("\n").find((l) => l.trim()) ?? "").replace(/https?:\/\/[^@\s]+@/g, "https://").slice(0, 200) || t("It didn't answer.") } : { ok: true, host };
        reached.set(key, { at: Date.now(), v });
        resolve(v);
      },
    ),
  );
}

/** The host of a repo's remote (gitlab.example.com) — never its address with a login in it; null when there is none. */
export function remoteHost(folder: string, remote = "origin", url = tryGit(folder, ["remote", "get-url", remote])): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return /^[^@/]+@([^:/]+)[:/]/.exec(url)?.[1] ?? null; // git@host:group/repo.git
  }
}

/** The answer of a folder's remote noted (a host found out of reach another way): kept a minute, as remoteReachable's own. */
export function noteRemote(folder: string, v: RemoteState, remote = "origin"): void {
  reached.set(`${path.resolve(folder).toLowerCase()}|${remote}`, { at: Date.now(), v });
}

/** The last answer of a folder's remote forgotten: the next question asks it anew. */
export function forgetRemote(folder: string): void {
  const prefix = `${path.resolve(folder).toLowerCase()}|`;
  for (const k of [...reached.keys()]) if (k.startsWith(prefix)) reached.delete(k);
}
