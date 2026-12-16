import { automationUp, runDriver } from "@/plugins/drivers";
import { driverOf } from "@/lib/connectors/store";
import { clearAttention, needsSignIn, raiseLogin } from "@/lib/attention";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { getGitlabSettings, listGitlabItems, pruneTeamItems, saveGitlabItems, updateGitlabSettings, type GitlabItemInput } from "./store";
import { accountFlag, setAccountFlag } from "@/lib/sync/account-flags";
import { getPref, setPref } from "@/lib/prefs";

/** How far back a full sync (and branches on every sync) goes. */
const DAYS = 90;

/** One sync at a time across the whole server (actions and the scheduler are separate module copies). */

/** Remember how the sync went, for the GitLab page (and the scheduler's next turn). */
function record(ok: boolean, message: string): { ok: boolean; message: string } {
  updateGitlabSettings({ lastSyncAt: new Date().toISOString(), lastResult: message, lastOk: ok });
  return { ok, message };
}

/** Whether the automation Chrome runs — the background sync never starts it (it opens a GitLab tab there, though). */
async function chromeUp(): Promise<boolean> {
  return automationUp("gitlab");
}

/**
 * Read your merge requests, their comments (yours too) and your branches from GitLab —
 * GET requests from a GitLab tab in the automation Chrome (src/plugins/gitlab/driver.mjs) — and keep
 * them. After a sync that worked, only what changed since (a day's overlap) is read again.
 * `background`: only when Chrome runs with GitLab open; by hand it may open GitLab.
 */
export async function syncGitlab({ background = false } = {}): Promise<{ ok: boolean; message: string }> {
  if (accountFlag("__zeffGitlabSyncing")) return { ok: false, message: t("A GitLab sync is already running.") };
  setAccountFlag("__zeffGitlabSyncing", true);
  try {
    const s = getGitlabSettings();
    const base = s.baseUrl.replace(/\/+$/, "");
    // In the background without the automation Chrome: later, as for the other sources — not a failure.
    const viaApi = driverOf("gitlab") === "api";
    if (!viaApi && background && !(await chromeUp())) return { ok: true, message: t("The automation Chrome isn't running — later.") };
    const sinceIso = s.lastOk && s.lastSyncAt ? new Date(new Date(s.lastSyncAt).getTime() - 864e5).toISOString() : undefined;
    let data: { items?: GitlabItemInput[]; team?: string[] };
    const teamProjects = await teamProjectsOf();
    if (viaApi) data = await (await import("./api")).readItems({ sinceIso, days: DAYS, branches: (await import("@/lib/work/branch-context")).unconfirmedBranches(), teamProjects });
    else {
      const { resultToPayload } = await import("@/lib/mcp/stdio");
      const out = await runDriver(
        "gitlab",
        "GitLab sync",
        // GitLab not open: a tab for it (Chrome itself started only by hand).
        async (call) => resultToPayload(await call("gitlab_items", { baseUrl: base, sinceIso, days: DAYS, openIfMissing: true, launch: !background, teamProjects })),
        240000,
      );
      data = (await import("@/lib/mcp/stdio")).driverJson(out) as { items?: GitlabItemInput[]; team?: string[] };
      if (!Array.isArray(data.items)) throw new Error(typeof out === "string" ? out.slice(0, 300) : t("GitLab returned nothing readable."));
    }
    const items = data.items ?? [];
    const { added, total } = await keepGitlabItems(items, { team: data.team });
    clearAttention("login:gitlab");
    return record(true, t("{added} new · {total} in all", { added, total }));
  } catch (e) {
    const message = errorMessage(e).slice(0, 300);
    // GitLab wants you to sign in (not just unreachable): asked of you, and pinged.
    if (driverOf("gitlab") === "cdp" && needsSignIn(message) && !/reachable/i.test(message)) raiseLogin("gitlab", message);
    return record(false, message);
  } finally {
    setAccountFlag("__zeffGitlabSyncing", false);
  }
}

/** The sync's own record (the GitLab page, the scheduler): how it went — for a port's flow too. */
export { record as recordGitlabSync };

const FOLLOWED = "gitlab.teamProjects";

/** The projects you follow by name (the GitLab page's "Follow a project") — whose merge requests are your team's whether or not Zeff has a repo of them. */
export function followedProjects(): string[] {
  const v = getPref<unknown>(FOLLOWED, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** A project's path from what was typed: group/project, or any link into it (…/group/project/-/merge_requests/3, a clone address). */
export function projectOfText(text: string): string | null {
  let s = text.trim().replace(/^["']|["']$/g, "");
  if (/^[a-z]+:\/\//i.test(s) || /^[^@\s/]+@[^:/]+:/.test(s)) {
    s = (/^[a-z]+:\/\/[^/]+\/(.+)$/i.exec(s)?.[1] ?? /^[^@\s/]+@[^:/]+:(.+)$/.exec(s)?.[1] ?? "").split("/-/")[0];
  }
  s = s.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  return /^[\w.-]+(\/[\w.-]+)+$/.test(s) ? s : null;
}

/** A project followed, or (remove) not any more. Returns the list as it is now. */
export function followProject(text: string, remove = false): string[] {
  const p = projectOfText(text);
  if (!p) throw new Error(t("“{text}” isn't a GitLab project (group/project, or a link into it).", { text: text.trim().slice(0, 80) }));
  const rest = followedProjects().filter((x) => x.toLowerCase() !== p.toLowerCase());
  const next = remove ? rest : [...rest, p].slice(-30);
  setPref(FOLLOWED, next);
  return next;
}

/**
 * The projects whose open merge requests are your team's (the "Team" tab) — the projects you work in: those you follow by name, those of
 * the repos in Zeff (its GitLab project, else the project its origin is on your GitLab — a repo added by hand), those of your own merge
 * requests (yours, assigned to you, for your review) the newest first, and those of the merge requests you fetched or sent to review by
 * their link. At most 40.
 */
export async function teamProjectsOf(): Promise<string[]> {
  const { listRepos } = await import("@/lib/repos");
  const { gitA } = await import("@/lib/work/git");
  const { originPath } = await import("@/plugins/workspace/job-review");
  const { hostOfClone } = await import("@/plugins/gitlab/setup");
  let host = "";
  try {
    host = new URL(getGitlabSettings().baseUrl).hostname.toLowerCase();
  } catch {
    // (no address: only the repos' own projects)
  }
  const ofRepos = await Promise.all(
    listRepos().map(async (r) => {
      if (r.gitlabProject?.trim()) return r.gitlabProject.trim();
      const origin = host ? await gitA(r.path, ["remote", "get-url", "origin"], 10000).catch(() => "") : "";
      return origin && hostOfClone(origin) === host ? (originPath(origin) ?? "") : "";
    }),
  );
  const ofMrs = listGitlabItems({ kind: "mr", limit: 200 })
    .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))
    .map((i) => i.project);
  const ofLinks = listGitlabItems({ kind: "team", limit: 200 }).map((i) => i.project);
  const seen = new Set<string>();
  return [...followedProjects(), ...ofRepos, ...ofMrs, ...ofLinks].filter((p) => p && !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase())).slice(0, 40);
}

/**
 * What was read, kept — and what the todos and the work do with it (the sync's tail: its own function, a port's flow does it too).
 * `team`: the projects whose open merge requests were read whole — the team's merge requests of these that weren't read are gone (merged, closed).
 */
export async function keepGitlabItems(items: GitlabItemInput[], opts: { team?: string[] } = {}): Promise<{ added: number; total: number }> {
  {
    const { added, total } = saveGitlabItems(items);
    if (Array.isArray(opts.team) && opts.team.length) pruneTeamItems(opts.team.map(String), new Set(items.filter((i) => i.kind === "team").map((i) => i.key)));
    // Merge todos waiting for an approval: theirs is in.
    const { promoteApprovedMerges } = await import("@/lib/todos/store");
    promoteApprovedMerges(new Set(items.filter((i) => i.kind === "mr" && /approved/.test(i.state ?? "")).map((i) => i.key)));
    // Merge requests a todo asks to open (none open for the branch, as now synced): their button.
    try {
      await (await import("@/lib/todos/delivery-ops")).attachOpenMrOps();
      await (await import("@/lib/todos/delivery-ops")).upgradeOpenMrOps();
      // The review comments a todo stands for (now synced, with their state): "Resolve" for each thread still open.
      await (await import("@/lib/todos/comment-ops")).attachCommentOps();
      (await import("@/lib/todos/rules")).applyTodoRules();
    } catch {
      // without buttons, then
    }
    // The feature branches and merge requests of the work on open todos (now synced): linked as their context.
    try {
      const { listTodos } = await import("@/lib/todos/store");
      await (await import("@/lib/work/branch-context")).confirmPushedBranches();
      (await import("@/lib/work/branch-context")).linkBranchContext(listTodos({ status: "open" }).map((x) => x.id));
    } catch {
      // without the links, then
    }
    return { added, total };
  }
}
