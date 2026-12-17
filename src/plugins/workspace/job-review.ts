import fs from "node:fs";
import path from "node:path";
import { ensureJobStates, gatesFor, jobLog, JOB, reportProp, reviewOf, setState, stateId, stateOf, type ReviewTarget } from "./jobs";
import { addRow, getDatabase, getPage, rawRows, setCell, updateSchema } from "./store";

/**
 * Someone else's merge request (GitLab) or pull request (GitHub) reviewed on the agents board: a job without an implementer. It starts in
 * the board's first checker's column ("Code Review" — with "QA only" the last one's, when a colleague reviewed the code already), its
 * checkers work in a worktree at the merge request's newest commit (read only, as they check an implementer's work), and what they found
 * goes back to the merge request as one comment — drafted on the card with QA's screenshots, posted only on your click. A host (a plugin)
 * that isn't GitLab says how its comment is posted: a flow of its own, run on that click (`post`). Server only.
 */

/** "!167" (GitLab) or "#12" (GitHub). */
export const reviewRef = (r: Pick<ReviewTarget, "host" | "iid">) => (r.host === "github" ? `#${r.iid}` : `!${r.iid}`);
const hostName = (r: Pick<ReviewTarget, "host">) => (r.host === "github" ? "GitHub" : "GitLab");
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const KEY = /^[A-Z][A-Z0-9]+-\d+$/;

/** The Jira key of a merge request: the one you chose on its card, else the one it names (its branch, else its title) — its ticket's acceptance criteria are what QA checks. "": none. */
export function reviewTicket(r: Pick<ReviewTarget, "source" | "title"> & { ticket?: string | null }): string {
  if (r.ticket && KEY.test(r.ticket)) return r.ticket;
  for (const s of [r.source, r.title]) {
    const m = /(?:^|[^A-Z0-9])([A-Z][A-Z0-9]+-\d+)(?![0-9])/.exec(String(s ?? "").toUpperCase());
    if (m) return m[1];
  }
  return "";
}

/** A merge request as a plugin's flow (or a view's button) hands it in — null: not one (no host, link, project or number). */
export function cleanReview(o: Record<string, unknown>): ReviewTarget | null {
  const host = o.host === "github" || o.host === "gitlab" ? o.host : null;
  const iid = Number(o.iid);
  const url = str(o.url);
  const project = str(o.project);
  if (!host || !Number.isInteger(iid) || iid <= 0 || !/^https?:\/\/\S+$/.test(url) || !/^[\w.@/-]{1,200}$/.test(project)) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" && v.trim() ? v.split(",") : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 20);
  const post = o.post && typeof o.post === "object" ? (o.post as Record<string, unknown>) : null;
  const flow = post ? str(post.flow) : "";
  return {
    host,
    url,
    project,
    iid,
    title: str(o.title).slice(0, 300) || `${host === "github" ? "#" : "!"}${iid}`,
    author: str(o.author) || null,
    source: str(o.source) || null,
    target: str(o.target) || null,
    sha: str(o.sha) || null,
    description: str(o.description).slice(0, 6000) || null,
    approvedBy: list(o.approvedBy),
    repo: str(o.repo) || null,
    ...(flow && /^[\w.-]{1,80}$/.test(flow) ? { post: { flow, input: post?.input && typeof post.input === "object" && !Array.isArray(post.input) ? (post.input as Record<string, unknown>) : {} } } : {}),
  };
}

/** The job of a merge request on a board (sent before): its row — none: not there. */
export function reviewJobOf(dbId: number, url: string): number | null {
  return rawRows(dbId).find((r) => reviewOf(r.cells)?.url === url)?.id ?? null;
}

/** The merge requests on the agents board, by their link: where each job stands and its card — for the lists they were sent from. */
export async function reviewJobs(): Promise<Map<string, { row: number; state: string; href: string }>> {
  const { agentsBoard } = await import("./agents-board");
  const { pageHref } = await import("./slugs");
  const board = agentsBoard();
  const out = new Map<string, { row: number; state: string; href: string }>();
  if (!board) return out;
  for (const r of rawRows(board.id)) {
    const rv = reviewOf(r.cells);
    if (rv) out.set(rv.url, { row: r.id, state: stateOf(r.id) ?? "", href: pageHref(r.id) });
  }
  return out;
}

/** What the job says it is about (its instruction): the merge request, and that nothing is built — the findings go back to it. */
function reviewTask(r: ReviewTarget): string {
  return [
    `Code Review und QA für den ${r.host === "github" ? "Pull Request" : "Merge Request"} ${reviewRef(r)}${r.author ? ` von ${r.author}` : ""} (${hostName(r)}): ${r.title}`,
    r.url,
    "Nichts umsetzen: Was ihr findet, geht als Kommentar in den Merge Request — Zeff entwirft ihn aus euren Berichten, der Nutzer liest ihn und postet ihn.",
  ].join("\n");
}

/**
 * A merge request onto the agents board — its job in the first checker's column, which starts it (`start: "qa"`: in the last one's, the
 * checkers before it skipped). Sent before: a job resting (to you, done, failed) is checked again at the merge request's newest commit; one
 * at work stays as it is.
 */
export async function addReviewJob(target: ReviewTarget, opts: { start?: "review" | "qa" } = {}): Promise<{ row: number; board: string; existing: boolean; again?: boolean; state: string }> {
  const { agentsBoard, ensureAgentsBoard } = await import("./agents-board");
  const board = agentsBoard() ?? ensureAgentsBoard();
  const dbId = board.id;
  ensureJobStates(dbId, { review: true });
  const gates = gatesFor(dbId, { [JOB.review]: "{}" });
  if (!gates.length) throw new Error("The agents board has no checkers.");
  const start = opts.start === "qa" ? gates[gates.length - 1] : gates[0];
  const skipped = opts.start === "qa" ? gates.slice(0, -1).map((g) => g.id) : [];
  const had = reviewJobOf(dbId, target.url);
  if (had) {
    const state = stateOf(had) ?? "";
    if (!["Zur Prüfung", "Fertig", "Fehlgeschlagen", "Eingang", "Ready", "Offen"].includes(state)) return { row: had, board: board.title, existing: true, state };
    const was = reviewOf(getPage(had)?.props ?? {});
    setCell(had, JOB.review, JSON.stringify({ ...target, skipped, ...(was?.folder ? { folder: was.folder } : {}), ...(was?.repo && !target.repo ? { repo: was.repo } : {}) }));
    setCell(had, JOB.verdicts, null);
    setCell(had, JOB.verdict, null);
    setCell(had, JOB.instruction, reviewTask(target));
    setState(had, start.name);
    jobLog(had, `→ ${start.name} (${reviewRef(target)} checked again${skipped.length ? `, ${skipped.length} checker(s) skipped` : ""})`);
    return { row: had, board: board.title, existing: true, again: true, state: start.name };
  }
  const inbox = stateId(dbId, "Eingang");
  const row = addRow(dbId, {
    title: `Review ${reviewRef(target)}: ${target.title}`.slice(0, 300),
    cells: { [JOB.instruction]: reviewTask(target), [JOB.by]: hostName(target), [JOB.review]: JSON.stringify({ ...target, skipped }), ...(inbox ? { [JOB.status]: inbox } : {}) },
  });
  await keyReviewRow(row, target);
  // (its column starts its checker — afterJobChange)
  setState(row, start.name);
  jobLog(row, `→ ${start.name} (${hostName(target)} ${reviewRef(target)} sent to review${skipped.length ? `; ${skipped.length} checker(s) skipped` : ""})`);
  return { row, board: board.title, existing: false, state: start.name };
}

/**
 * The review job's Key: the ticket its branch names — so its detail view is that ticket's (the briefing, the todos, the timeline of
 * everything on it), as a job sent from Jira has it. A review with no ticket in its branch keeps its own key (WS-<row>).
 */
export async function keyReviewRow(rowId: number, r: ReviewTarget): Promise<void> {
  const key = reviewTicket(r);
  const row = getPage(rowId);
  if (!key || !row?.dbId) return;
  // (another ticket than the one it is linked to — you chose it: that link goes, the new ticket's row is linked below)
  const { linkOf, unlink } = await import("./links");
  const had = linkOf(rowId);
  if (had && String(getPage(had.source)?.props.ticketkey ?? "").toUpperCase() !== key) unlink(rowId);
  const { KEY_PROP } = await import("./collections");
  const db = getDatabase(row.dbId);
  if (!db) return;
  if (!db.schema.properties.some((p) => p.id === KEY_PROP)) updateSchema(row.dbId, { ...db.schema, properties: [...db.schema.properties, { id: KEY_PROP, name: "Key", type: "text" }] });
  if (row.props[KEY_PROP] !== key) setCell(rowId, KEY_PROP, key);
  // (and linked to the ticket's own row — on a Jira board of the Workspace, as a job sent from there is — so its detail view has the ticket)
  const { rowsByKeys } = await import("./collections");
  const { linkRow } = await import("./links");
  for (const id of rowsByKeys([key])) {
    const p = getPage(id);
    const d = p?.dbId ? getDatabase(p.dbId) : null;
    if (!p || p.dbId === row.dbId || !d || d.schema.jobs || d.schema.receive) continue;
    if (linkRow(rowId, id)) jobLog(rowId, `linked to ${key} on “${d.page.title}”`);
    break;
  }
  // (a ticket Zeff has not read — not on your boards: asked of Jira on its own, in the background, so the card knows it and doesn't offer to create it)
  const { getJiraTicket } = await import("@/lib/jira/store");
  if (!getJiraTicket(key)) void readTicket(rowId, key);
}

/**
 * The Jira ticket of a merge request's review chosen by you (its card): kept with the review, its key on the row, the job linked to that
 * ticket's row and the ticket read when Zeff doesn't know it. "": back to the one its branch or title names. → the key it has now.
 */
export async function setReviewTicket(rowId: number, key: unknown): Promise<{ ok: true; key: string } | { ok: false; error: string }> {
  const row = getPage(rowId);
  const r = reviewOf(row?.props ?? {});
  if (!row || !r) return { ok: false, error: "Not a merge request's review." };
  const k = String(key ?? "").trim().toUpperCase();
  if (k && !KEY.test(k)) return { ok: false, error: `“${k}” is no Jira key (like ABC-123).` };
  const next = { ...r, ticket: k || null };
  setCell(rowId, JOB.review, JSON.stringify(next));
  const now = reviewTicket(next);
  if (!now) {
    const { unlink } = await import("./links");
    unlink(rowId);
    setCell(rowId, "ticketkey", null);
  } else await keyReviewRow(rowId, next);
  jobLog(rowId, now ? `ticket ${now}${k ? " (chosen by you)" : " (from its branch or title)"}` : "no ticket");
  return { ok: true, key: now };
}

/** A ticket read from Jira as it is now (its description whole — the acceptance criteria) and kept — whether it was. */
async function readTicket(rowId: number, key: string): Promise<boolean> {
  try {
    const { jiraRestClient, jiraRestAuth } = await import("@/lib/jira/connection");
    const client = jiraRestClient();
    if (!client) return false;
    const { normalizeIssue } = await import("@/lib/jira/normalize");
    const t = normalizeIssue(await client.call("jira_get_issue", { issue_key: key }), jiraRestAuth()?.base);
    if (!t) return false;
    (await import("@/lib/jira/store")).insertTitleOnlyTickets([t]);
    jobLog(rowId, `${key} read from Jira: ${t.summary}`);
    return true;
  } catch (e) {
    jobLog(rowId, `${key} couldn't be read from Jira (${(e instanceof Error ? e.message : String(e)).slice(0, 160)})`);
    return false;
  }
}

/**
 * Before a review's checker starts: its ticket read anew, so its brief has the acceptance criteria as they stand now and whole (a ticket
 * not on your boards is never synced again; one kept earlier may be cut short). Waits at most a few seconds — Jira slow: the one kept.
 */
export async function freshReviewTicket(rowId: number, r: ReviewTarget, waitMs = 10000): Promise<void> {
  const key = reviewTicket(r);
  if (!key) return;
  await Promise.race([readTicket(rowId, key), new Promise((resolve) => setTimeout(resolve, waitMs).unref?.())]);
}


/** The notes for the checkers (the card's field): kept in the job, in the task of each next round of every checker; empty: none. */
export function saveJobNotes(rowId: number, text: unknown): { ok: true } | { ok: false; error: string } {
  const row = getPage(rowId);
  const db = row?.dbId ? getDatabase(row.dbId) : null;
  if (!row || !db?.schema.jobs) return { ok: false, error: "This isn't a job." };
  const body = String(text ?? "").trim().slice(0, 6000);
  setCell(rowId, JOB.notes, body || null);
  jobLog(rowId, body ? "notes for the checkers saved (by you)" : "notes for the checkers removed (by you)");
  return { ok: true };
}

/** The project path of a remote's address (git@host:group/project.git, https://host/group/project.git, ssh://git@host:22/…) — lower case. */
export function originPath(url: string): string | null {
  const u = url.trim();
  const m = /^[a-z+]+:\/\/[^/]+\/(.+)$/i.exec(u) ?? /^[^@\s/]+@[^:/]+:(.+)$/.exec(u);
  return m ? m[1].replace(/\.git$/i, "").replace(/\/+$/, "").toLowerCase() : null;
}

/** The repo of the merge request's project, as Zeff knows it (Code → Repos): GitLab's project of a repo, else its origin's address. */
export const reviewRepoPath = (r: ReviewTarget) => repoFor(r);
async function repoFor(r: ReviewTarget): Promise<string | null> {
  if (r.repo && fs.existsSync(/*turbopackIgnore: true*/ path.join(r.repo, ".git"))) return r.repo;
  const { listRepos } = await import("@/lib/repos");
  const { gitA } = await import("@/lib/work/git");
  const want = r.project.toLowerCase().replace(/\.git$/, "");
  const repos = listRepos();
  const byProject = r.host === "gitlab" ? repos.find((x) => x.gitlabProject?.trim().toLowerCase() === want) : undefined;
  if (byProject) return byProject.path;
  for (const x of repos) {
    const p = originPath(await gitA(x.path, ["remote", "get-url", "origin"], 10000).catch(() => ""));
    if (p && (p === want || p.endsWith(`/${want}`) || want.endsWith(`/${p}`))) return x.path;
  }
  return null;
}

/**
 * The folder the checkers look at: a worktree of the repo at the merge request's newest commit (fetched from the host — its own ref, so
 * a branch of a fork works too), and its target branch fetched to diff against. Made once per merge request, moved to the newest commit
 * on each check. Kept in the job (its review cell).
 */
export async function prepareReviewFolder(rowId: number, r: ReviewTarget): Promise<{ folder: string; sha: string; base: string | null; repo: string }> {
  // (sent at once with what the list knew: what a review needs and it lacks — the branch it goes into, who approved it — is read from GitLab here,
  // in the job, its step in the card's log)
  if (r.host === "gitlab" && (!r.target || !r.source)) {
    jobLog(rowId, `${reviewRef(r)}: reading the merge request from GitLab …`);
    try {
      const d = await (await import("@/plugins/gitlab/setup")).readMr(r.project, r.iid);
      r = { ...r, url: d.url || r.url, title: d.title || r.title, author: d.author ?? r.author, source: d.source || r.source, target: d.target ?? r.target, sha: d.sha ?? r.sha, description: d.description || r.description, approvedBy: d.approvedBy };
      setCell(rowId, JOB.review, JSON.stringify({ ...reviewOf(getPage(rowId)?.props ?? {}), ...r }));
      await keyReviewRow(rowId, r);
    } catch (e) {
      throw new Error(`The merge request ${reviewRef(r)} couldn't be read from GitLab (${(e instanceof Error ? e.message : String(e)).slice(0, 300)}) — check the GitLab connection (Settings → Connections), then move the card into its column again.`);
    }
  }
  let repo = await repoFor(r);
  // (a colleague's project Zeff has no repo of: cloned next to the others and added to Repos — GitLab's; a host without its own way: you add it)
  if (!repo && r.host === "gitlab") {
    jobLog(rowId, `${r.project}: no repo of it here yet — cloning it …`);
    try {
      repo = await (await import("@/plugins/gitlab/setup")).cloneForReview(r.project);
      jobLog(rowId, `${r.project} cloned into ${repo} (in Repos now)`);
    } catch (e) {
      throw new Error(`Zeff knows no repo of ${r.project} and couldn't clone it (${(e instanceof Error ? e.message : String(e)).slice(0, 300)}) — add it under Code → Repos, then move the card into its column again.`);
    }
  }
  if (!repo) throw new Error(`Zeff knows no repo of ${r.project} — add it under Code → Repos, then move the card into its column again.`);
  const { gitA, noHooksFor } = await import("@/lib/work/git");
  const head = r.host === "github" ? `refs/pull/${r.iid}/head` : `refs/merge-requests/${r.iid}/head`;
  const local = `refs/zeff-review/${r.host}-${r.iid}`;
  jobLog(rowId, `${reviewRef(r)}: fetching the merge request and its target branch …`);
  // (both at once — each is a network round trip, and the checker waits for them)
  let base: string | null = null;
  await Promise.all([
    gitA(repo, ["fetch", "--quiet", "--no-tags", "origin", `+${head}:${local}`], 300000),
    r.target && /^[\w./-]{1,200}$/.test(r.target)
      ? gitA(repo, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${r.target}:refs/remotes/origin/${r.target}`], 300000).then(
          () => {
            base = `origin/${r.target}`;
          },
          () => {
            // (no target to diff against: the checker finds the base itself)
          },
        )
      : Promise.resolve(),
  ]);
  const folder = r.folder && fs.existsSync(/*turbopackIgnore: true*/ r.folder) ? r.folder : path.join(path.dirname(repo), ".zeff-worktrees", `${path.basename(repo)}-review-${r.host}-${r.iid}`);
  const hooks = ["-c", `core.hooksPath=${noHooksFor(folder)}`];
  if (!fs.existsSync(/*turbopackIgnore: true*/ folder)) await gitA(repo, [...hooks, "worktree", "add", "--quiet", "--detach", folder, local], 300000);
  else await gitA(folder, [...hooks, "checkout", "--quiet", "--detach", "--force", local], 300000);
  const sha = await gitA(folder, ["rev-parse", "HEAD"]);
  setCell(rowId, JOB.review, JSON.stringify({ ...reviewOf(getPage(rowId)?.props ?? {}), repo, folder, sha }));
  jobLog(rowId, `the checker's folder is ready (${sha.slice(0, 8)}) — starting it`);
  return { folder, sha, base, repo };
}

/** What a checker of a review is told about the merge request: where it is, what changed, who wrote it, what its description says. */
export function reviewBrief(r: ReviewTarget, at: { folder: string; sha: string; base: string | null; repo?: string }): string[] {
  const ticket = reviewTicket(r);
  const diff = at.base ? `\`git diff ${at.base}...HEAD\`, seine Commits: \`git log --oneline ${at.base}..HEAD\`` : "gegen seinen Ziel-Branch (`git log` zeigt, wo er abzweigt)";
  return [
    "",
    `### Der ${r.host === "github" ? "Pull Request" : "Merge Request"} — ${hostName(r)} ${reviewRef(r)}${r.author ? ` von ${r.author}` : ""}`,
    `[${r.title}](${r.url})`,
    `- Branch \`${r.source ?? "?"}\`${r.target ? ` → \`${r.target}\`` : ""}; geprüft wird Commit \`${at.sha.slice(0, 12)}\`, der neueste des ${r.host === "github" ? "PR" : "MR"}.`,
    `- Du bist im Ordner \`${at.folder}\`, genau auf diesem Stand (ohne Branch — nichts committen). Die Änderung: ${diff}.`,
    // (the folder is this review's own: setting up in it disturbs nobody's work)
    `- Der Ordner gehört nur diesem Review: Was die Prüfung braucht (installieren, eine eigene Umgebung unter eigenem Namen, Testdaten), richtest du darin ein.`,
    ...(r.approvedBy?.length ? [`- Im ${r.host === "github" ? "PR" : "MR"} schon freigegeben von: ${r.approvedBy.join(", ")}.`] : []),
    // (what isn't in git — a database dump, uploaded files — is in the main checkout; the project's README says what the setup needs)
    ...(at.repo ? [`- Was nicht im Git liegt (ein Datenbank-Dump, hochgeladene Dateien, etwa in \`.local.resources/\`), liegt im Haupt-Checkout \`${at.repo}\`.`] : []),
    ...(ticket ? [`- Das Ticket dazu: ${ticket} — seine Akzeptanzkriterien mit todo_context oder search_context und dem Schlüssel ${ticket}.`] : []),
    ...(r.description?.trim() ? ["", `#### Beschreibung des ${r.host === "github" ? "PR" : "MR"}`, r.description.trim().slice(0, 4000)] : []),
  ];
}

/** The captions QA gave its screenshots (its report's "## Screenshots": "01-x.png — what it shows"). */
function captionsOf(report: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of (/##\s*Screenshots[^\n]*\n([\s\S]*?)(?=\n##\s|$)/i.exec(report)?.[1] ?? "").matchAll(/^\s*[-*\d.]*\s*`?([\w.-]+\.(?:png|jpe?g|webp))`?\s*[—:–-]+\s*(.+)$/gim)) out.set(m[1].toLowerCase(), m[2].trim());
  return out;
}

/** A report cut at its "## " headings: what stands before the first one, and each section (its title as written, its lines). */
function sectionsOf(report: string): { intro: string; sections: { title: string; body: string }[] } {
  const out: { title: string; body: string }[] = [];
  const intro: string[] = [];
  for (const line of report.split(/\r?\n/)) {
    const h = /^#{2,3}\s+(.+?)\s*$/.exec(line);
    if (h) out.push({ title: h[1], body: "" });
    else if (out.length) out[out.length - 1].body += `${line}\n`;
    else intro.push(line);
  }
  return { intro: intro.join("\n").trim(), sections: out.map((s) => ({ ...s, body: s.body.trim() })) };
}

/** The sections of a heading's name across the reports (findings of both checkers under one "Befunde"), in the order a reader wants them. */
const ORDER = [/^befund/i, /^stand der prüfung|^akzeptanz/i];
/** What stays out of a comment for the author: how the checker's own environment was built. */
const PRIVATE_SECTION = /^(?:umgebung|testanleitung|umgebungsrezept|was ich von dir brauche)/i;

/** The checkers' reports as one comment's body: the findings together, then the state of the check, then what else they wrote — numbered findings continue across checkers. */
function mergedReports(reports: { gate: string; text: string }[]): string[] {
  const groups = new Map<string, { title: string; parts: string[] }>();
  const intros: string[] = [];
  for (const { text } of reports) {
    const { intro, sections } = sectionsOf(text);
    if (intro) intros.push(intro);
    for (const s of sections) {
      if (!s.body || PRIVATE_SECTION.test(s.title)) continue;
      const key = s.title.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").trim();
      const g = groups.get(key) ?? { title: s.title, parts: [] };
      g.parts.push(s.body);
      groups.set(key, g);
    }
  }
  const rank = (title: string) => {
    const i = ORDER.findIndex((r) => r.test(title));
    return i < 0 ? ORDER.length : i;
  };
  const out: string[] = [...intros.flatMap((x) => [x, ""])];
  for (const g of [...groups.values()].sort((a, b) => rank(a.title) - rank(b.title))) {
    // (a numbered list over several reports goes on counting)
    let n = 0;
    const body = g.parts
      .map((p) => p.replace(/^(\s*)\d+[.)]\s+/gm, (_m, sp: string) => `${sp}${++n}. `))
      .join("\n\n");
    out.push(`## ${g.title}`, "", body, "");
  }
  return out;
}

/** A report without its screenshot list (the pictures follow under the comment). */
const withoutShotList = (report: string) => report.replace(/\n?##\s*Screenshots[^\n]*\n[\s\S]*?(?=\n##\s|$)/i, "").trim();

/**
 * The comment for the merge request, from what the checkers reported: each checker's verdict and report (one skipped said so — with who
 * approved the merge request already), then QA's screenshots (GitLab: as pictures, uploaded when it is posted; GitHub can't take
 * pictures in a comment — their names and captions). `removed`: screenshots you left out.
 */
export async function reviewDraft(rowId: number, removed: string[] = []): Promise<{ body: string; files: string[] } | null> {
  const row = getPage(rowId);
  const r = row ? reviewOf(row.props) : null;
  if (!row?.dbId || !r) return null;
  const { latestShots } = await import("./job-shots");
  const gates = gatesFor(row.dbId, row.props);
  let verdicts: Record<string, string> = {};
  try {
    verdicts = JSON.parse(String(row.props[JOB.verdicts] ?? "{}")) as Record<string, string>;
  } catch {
    // none
  }
  const files = latestShots(rowId).filter((p) => !removed.includes(path.basename(p)));
  const qa = gates[gates.length - 1];
  const captions = captionsOf(qa ? String(row.props[reportProp(qa.id)] ?? "") : "");
  const parts: string[] = [`## 🤖 Code Review & QA${r.sha ? ` — Stand \`${r.sha.slice(0, 12)}\`` : ""}`, ""];
  // (one line with each checker's verdict — then the reports as one: findings, state of the check, the rest)
  const reports: { gate: string; text: string }[] = [];
  const lines: string[] = [];
  for (const g of gates) {
    const text = String(row.props[reportProp(g.id)] ?? "").trim();
    const v = verdicts[g.id];
    const skipped = (r.skipped ?? []).includes(g.id) || (!text && !v);
    const verdict = v === "pass" ? "✅ freigegeben" : v === "changes" ? "⚠️ Änderungen nötig" : skipped ? `⏭ übersprungen${r.approvedBy?.length ? ` — schon freigegeben von ${r.approvedBy.join(", ")}` : ""}` : "— ohne Urteil";
    lines.push(`- **${g.name}:** ${verdict}`);
    if (text && !(r.skipped ?? []).includes(g.id)) reports.push({ gate: g.name, text: withoutShotList(text) });
  }
  parts.push(...lines, "", ...mergedReports(reports));
  if (files.length) {
    parts.push("### Screenshots vom Testlauf", "");
    for (const f of files) {
      const name = path.basename(f);
      const caption = captions.get(name.toLowerCase());
      if (r.host === "gitlab") parts.push(...(caption ? [`${caption}:`] : []), `![${name}](${name})`, "");
      else parts.push(`- \`${name}\`${caption ? ` — ${caption}` : ""}`);
    }
  }
  return { body: parts.join("\n").replace(/\n{3,}/g, "\n\n").trim(), files };
}

/** The step that posts the review (on the job's delivery todo): the comment as it stands, its pictures, where it goes. */
export async function reviewReportOp(rowId: number, removed: string[] = []): Promise<Extract<import("@/lib/todos/shared").TodoOp, { type: "mr-report" }> | null> {
  const row = getPage(rowId);
  const r = row ? reviewOf(row.props) : null;
  const draft = await reviewDraft(rowId, removed);
  if (!r || !draft) return null;
  return {
    type: "mr-report",
    row: rowId,
    host: r.host,
    ref: reviewRef(r),
    url: r.url,
    project: r.project,
    iid: r.iid,
    body: draft.body,
    files: r.host === "gitlab" ? draft.files : [],
    ...(r.post ? { flow: r.post.flow, input: r.post.input ?? {} } : {}),
    ...(removed.length ? { removed } : {}),
  };
}

/** Every checker is through: the comment drafted on the job's delivery todo — to read, change and post on your click. Its todo's id. */
export async function offerReviewPost(rowId: number, d: { addTodo: (v: { ticket: string; text: string }) => { id: number } }): Promise<number | null> {
  const row = getPage(rowId);
  const r = row ? reviewOf(row.props) : null;
  const op = await reviewReportOp(rowId);
  if (!r || !op) return null;
  const store = await import("@/lib/todos/store");
  const held = /^T-(\d+)$/.exec(String(row?.props[JOB.delivery] ?? ""))?.[1];
  const had = held ? store.getTodo(Number(held)) : undefined;
  const todoId = had?.status === "open" ? had.id : d.addTodo({ ticket: reviewTicket(r), text: `Review in ${reviewRef(r)} posten: ${r.title}`.slice(0, 300) }).id;
  // (a comment you changed by hand stays as you wrote it — only the reports behind it are newer)
  const mine = had?.status === "open" ? had.ops.find((o): o is typeof op => o.type === "mr-report" && o.edited === true) : undefined;
  if (!mine) store.setTodoOps(todoId, [op], undefined, true);
  setCell(rowId, JOB.delivery, `T-${todoId}`);
  return todoId;
}

/** "Draft the comment" on the card: the comment made from the reports there are — a todo of its own with the step that posts it. */
export async function draftReviewNow(rowId: number): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if (!reviewOf(getPage(rowId)?.props)) return { ok: false, error: "This job is no review of a merge request." };
    const { addManualTodo } = await import("@/lib/todos/store");
    const todoId = await offerReviewPost(rowId, { addTodo: (v) => ({ id: addManualTodo(v).id }) });
    if (!todoId) return { ok: false, error: "There is nothing to draft yet." };
    jobLog(rowId, `the review's comment drafted (by you): T-${todoId}`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The review posted to the merge request — your click on its step. Your text as you wrote it, else Zeff's draft written anew (the newest
 * reports and screenshots). GitLab: Zeff posts it (pictures uploaded); a host with a flow of its own: that flow, with { …its input, body,
 * files }. The job is done then ("Fertig"), the comment's link kept on it.
 */
export async function postReview(op: Extract<import("@/lib/todos/shared").TodoOp, { type: "mr-report" }>, note: (s: string) => void = () => {}): Promise<{ what: string; url: string | null }> {
  const fresh = op.edited ? null : await reviewReportOp(op.row, op.removed ?? []);
  const body = (fresh?.body ?? op.body).trim();
  if (!body) throw new Error("The comment is empty.");
  const files = (fresh?.files ?? op.files).filter((f) => fs.existsSync(/*turbopackIgnore: true*/ f));
  let url: string | null = null;
  if (op.flow) {
    note(`Posting through the flow ${op.flow} …`);
    const { runFlow } = await import("./flows/engine");
    const res = await runFlow(op.flow, { ...(op.input ?? {}), body, files }, { trigger: { kind: "button" }, row: op.row });
    if (res.status !== "done") throw new Error(res.error ?? `The flow ${op.flow} didn't post it.`);
    const out = res.output && typeof res.output === "object" ? (res.output as Record<string, unknown>) : {};
    url = typeof out.url === "string" ? out.url : null;
  } else if (op.host === "gitlab") {
    note(`Posting to ${op.ref} in ${op.project}${files.length ? ` with ${files.length} picture(s)` : ""} …`);
    url = (await (await import("@/lib/gitlab/reply")).commentOnMr(op.project, op.iid, body, { files })).url;
  } else throw new Error(`Zeff can't post to ${op.host} by itself — its plugin names no flow for it.`);
  const row = getPage(op.row);
  const r = row ? reviewOf(row.props) : null;
  if (row && r) {
    setCell(op.row, JOB.review, JSON.stringify({ ...r, posted: { at: new Date().toISOString(), url } }));
    setState(op.row, "Fertig");
    jobLog(op.row, `review posted in ${op.ref}${url ? `: ${url}` : ""} → Fertig`);
  }
  return { what: `Review posted in ${op.ref}${url ? `: ${url}` : ""}`, url };
}
