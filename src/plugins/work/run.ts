/** The Work plugin's actions, run: the delivery in the repo (commit, push, merge into main) and handing a todo to a worker. Server only. */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { TodoOp } from "@/lib/todos/shared";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { listRepos } from "@/lib/repos";
import type { ActionContext, ActionResult } from "../actions/run-types";

const gitAsync = (cwd: string, args: string[], timeout = 180000) =>
  new Promise<string>((resolve, reject) =>
    execFile(
      "git",
      args,
      { cwd, timeout, windowsHide: true },
      (err, stdout, stderr) =>
        err
          ? reject(
              new Error(
                String(stderr || err.message)
                  .trim()
                  .slice(0, 600),
              ),
            )
          : resolve(String(stdout).trim()),
    ),
  );

/**
 * Whether the project's CaptainHook has nothing to run before a push. Its hook file still starts the DDEV container's check first (20 s and more)
 * — for nothing; then the push goes without the hook. Any pre-push action in captainhook.json: the hook stays.
 */
function prePushIsEmpty(repo: string): boolean {
  try {
    const file = path.join(repo, "captainhook.json");
    if (!fs.existsSync(file)) return false;
    const hook = (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { enabled?: boolean; actions?: unknown[] } | undefined>)["pre-push"];
    return !hook || hook.enabled === false || !hook.actions?.length;
  } catch {
    return false;
  }
}

/** The branch pushed — the merge request as the next step (with a GitLab project). */
export async function runGitPush(op: Extract<TodoOp, { type: "git-push" }>, ctx?: ActionContext): Promise<ActionResult> {
      // A feature branch goes out only with everything committed: what is left uncommitted where it is checked out would be missing.
      if (op.remote !== op.target) {
        const { branchFolder, uncommittedFiles } = await import("@/lib/work/git");
        const folder = branchFolder(op.repo, op.branch);
        const dirty = folder ? uncommittedFiles(folder) : [];
        if (dirty.length)
          throw new Error(
            t("Not pushed: {n} changed file(s) not committed on {branch} ({files}) — commit them first (or let the agent clean up).", {
              n: dirty.length,
              branch: op.branch,
              files: dirty.slice(0, 3).map((l) => l.replace(/^\S+\s+/, "")).join(", "),
            }),
          );
      }
      await gitAsync(op.repo, [
        "push",
        ...(prePushIsEmpty(op.repo) ? ["--no-verify"] : []),
        "-u",
        "origin",
        `${op.branch}:refs/heads/${op.remote}`,
      ]);
      // On the remote now: the todo's context says so (its branch entry, no longer "not pushed") — not a line of text that goes away.
      const { markBranchOnRemote } = await import("@/lib/work/branch-remote");
      // (the default branch itself pushed — the second step of a direct merge: no branch of the todo's, no merge request)
      const itself = op.remote === op.target;
      if (!itself && markBranchOnRemote(op.repo, op.remote) && ctx?.todo) (await import("@/lib/todos/store")).recordBranch(ctx.todo.id, op.remote, op.repo, "push");
      const project = listRepos().find(
        (r) => r.path === op.repo,
      )?.gitlabProject;
      return {
        what: t("{branch} pushed as origin/{remote}", { branch: op.branch, remote: op.remote }),
        next: project && !itself
          ? {
              text: `Open merge request ${op.remote} → ${op.target}`,
              ops: [
                {
                  type: "gitlab-open-mr",
                  repo: op.repo,
                  project,
                  source: op.remote,
                  target: op.target,
                  title: op.title ?? op.remote,
                  description: op.description ?? "",
                },
              ],
            }
          : undefined,
      };
    }

/** The work's files committed on its branch — the push as the next step. */
export async function runGitCommit(op: Extract<TodoOp, { type: "git-commit-branch" }>): Promise<ActionResult> {
      const current = await gitAsync(op.repo, ["branch", "--show-current"]);
      if (current !== op.branch) {
        const exists = await gitAsync(op.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${op.branch}`]).then(
          () => true,
          () => false,
        );
        if (exists) throw new Error(t("{branch} already exists, and {current} is checked out — switch to it first, then try again.", { branch: op.branch, current: current || t("nothing") }));
        // A new branch from where the checkout is — the changes come along.
        await gitAsync(op.repo, ["switch", "-c", op.branch]);
      }
      // Only these files (what the work changed) — anything else stays as it is.
      await gitAsync(op.repo, ["add", "--", ...op.files]);
      await gitAsync(op.repo, ["commit", "-m", op.message, "--", ...op.files]);
      return {
        what: op.files.length === 1 ? t("1 file committed on {branch}", { branch: op.branch }) : t("{n} files committed on {branch}", { n: op.files.length, branch: op.branch }),
        next: {
          text: `Push ${op.branch} (then a merge request into ${op.target})`,
          ops: [{ type: "git-push", repo: op.repo, branch: op.branch, remote: op.branch, target: op.target, title: op.message, description: "" }],
        },
      };
    }

/** The branch merged into the local default branch (the merge itself made in a worktree of its own) — pushing it is the next step, a click of its own. */
export async function runGitMergeMain(op: Extract<TodoOp, { type: "git-merge-main" }>): Promise<ActionResult> {
      // In a worktree of its own: the default branch, the branch merged in; then the local default branch moved to that commit.
      const dir = path.join(
        path.dirname(op.repo),
        ".zeff-worktrees",
        `${path.basename(op.repo)}-merge-${Date.now()}`,
      );
      await gitAsync(op.repo, [
        "fetch",
        "origin",
        op.target,
        ...(op.branch.startsWith("origin/") ? [op.branch.slice(7)] : []),
      ]);
      // From the local default branch when it has what origin has (commits of yours not pushed stay in), else from origin's.
      const remote = `origin/${op.target}`;
      const contains = (a: string, b: string) => gitAsync(op.repo, ["merge-base", "--is-ancestor", a, b]).then(() => true, () => false);
      const local = await gitAsync(op.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${op.target}`]).catch(() => "");
      const ahead = !!local && (await contains(remote, local));
      if (local && !ahead && !(await contains(local, remote))) throw new Error(t("{target} and origin/{target} have both moved on — bring them together first.", { target: op.target }));
      await gitAsync(op.repo, ["worktree", "add", "--detach", dir, ahead ? local : remote], 300000);
      try {
        try {
          await gitAsync(dir, [
            "merge",
            "--no-ff",
            "-m",
            `Merge branch '${op.branch.replace(/^origin\//, "")}' into ${op.target}`,
            op.branch,
          ]);
        } catch (e) {
          await gitAsync(dir, ["merge", "--abort"]).catch(() => {});
          throw new Error(
            t("Merge conflict — {branch} can't be merged into {target} by itself: {error}", { branch: op.branch, target: op.target, error: errorMessage(e) }),
          );
        }
        const merged = await gitAsync(dir, ["rev-parse", "HEAD"]);
        // Checked out somewhere: moved there, its files with it (git refuses when your changes are in the way). Else only the branch.
        const at = (await gitAsync(op.repo, ["worktree", "list", "--porcelain"])).split(/\r?\n\r?\n/).find((w) => w.split(/\r?\n/).includes(`branch refs/heads/${op.target}`));
        const checkout = at?.split(/\r?\n/)[0].replace(/^worktree /, "");
        if (checkout) await gitAsync(checkout, ["merge", "--ff-only", merged]);
        else await gitAsync(op.repo, ["update-ref", `refs/heads/${op.target}`, merged]);
      } finally {
        await gitAsync(op.repo, ["worktree", "remove", "--force", dir]).catch(
          () =>
            fs.rmSync(/*turbopackIgnore: true*/ dir, {
              recursive: true,
              force: true,
            }),
        );
      }
      return {
        what: t("{branch} merged into {target} — not pushed yet", { branch: op.branch, target: op.target }),
        // (a delivery with its push beside it makes no todo of this; one with the merge alone does)
        next: { text: `Push ${op.target}`, ops: [{ type: "git-push", repo: op.repo, branch: op.target, remote: op.target, target: op.target }] },
      };
}

/** An agent job back into implementation with the new requests — as your instruction in its chat (a round of work, checked again by its team). */
export async function runJobRework(op: Extract<TodoOp, { type: "job-rework" }>): Promise<ActionResult> {
  const { sendJobChat } = await import("@/plugins/workspace/job-chat");
  await sendJobChat(op.row, { text: op.instruction, mode: "work", ...(op.skip ? { skip: true } : {}) });
  return {
    what: op.skip
      ? t("{ticket}: back into implementation with the new requests — without code review and QA, straight back to you.", { ticket: op.ticket })
      : t("{ticket}: back into implementation with the new requests — its team checks the round again.", { ticket: op.ticket }),
  };
}

/** A merge request's review posted to it (your click on its step): job-review.ts posts it and the job is done. */
export async function runMrReport(op: Extract<TodoOp, { type: "mr-report" }>, ctx: ActionContext): Promise<ActionResult> {
  const r = await (await import("@/plugins/workspace/job-review")).postReview(op, ctx.note);
  return { what: r.url ? t("Review posted in {ref}: {url}", { ref: op.ref, url: r.url }) : t("Review posted in {ref}", { ref: op.ref }) };
}

/** The todo handed to a worker with the instruction — a run on the Code tab (its report comes back on the todo). */
export async function runWorkInstruct(op: Extract<TodoOp, { type: "work-instruct" }>, ctx: ActionContext): Promise<ActionResult> {
  const { dispatchTodo } = await import("@/lib/work/runner");
  const run = dispatchTodo(ctx.todo.id, { instruction: op.instruction });
  return {
    what:
      run.status === "running"
        ? t("Handed to {run} (running) — the report goes to {todo}.", { run: run.ref, todo: ctx.todo.ref })
        : t("Handed to {run} (waiting for a free worker) — the report goes to {todo}.", { run: run.ref, todo: ctx.todo.ref }),
  };
}
