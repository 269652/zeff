"use server";

import { t } from "@/lib/i18n/server";
import { isInstalled } from "@/plugins/state";
import { docToMarkdown, markdownToDoc } from "../doc";
import * as store from "../store";
import { localDay } from "@/lib/dates";
import { run, type Result } from "./shared";
import { draftsReach, noteDraftFate, tellDraftFates } from "../reply-drafts";

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export async function treeAction() {
  return run(() => ({ items: store.tree() }));
}

export async function templatesAction() {
  return run(async () => ({ templates: (await import("../templates")).templateMetas() }));
}

/** What the "+" menu's "Automation …" offers (an agent's page, an automation's, the jobs for agents, the rules). */
export async function automationKindsAction() {
  return run(async () => ({ kinds: (await import("../automation-new")).AUTOMATION_KINDS() }));
}

/** A built-in template made as a template of yours (to change it). Returns its page. */
export async function duplicateTemplateAction(key: string) {
  return run(async () => ({ id: (await import("../templates")).duplicateBuiltin(String(key)) }));
}

/** A page copied into your templates (the page stays). Returns the template's page. */
export async function saveAsTemplateAction(id: number) {
  return run(async () => ({ id: (await import("../templates")).saveAsTemplate(Number(id)) }));
}

/** A page moved into your templates, or out of them into the page tree. */
export async function setTemplateAction(id: number, on: boolean) {
  return run(async () => ((await import("../templates")).setTemplate(Number(id), !!on), {}));
}

/** The user's answer to what a worker asked in a job: it goes on (see jobs.ts answerJob). `state`: where the job is after it — for what the page says. */
export async function answerJobAction(rowId: number, answer: string) {
  return run(async () => {
    const jobs = await import("../jobs");
    await jobs.answerJob(Number(rowId), String(answer ?? ""));
    return { state: jobs.stateOf(Number(rowId)) ?? null };
  });
}

/** The delivery (push, merge request) proposed again for a job in review that has none (its commits are looked for again). */
export async function proposeJobDeliveryAction(rowId: number) {
  return run(async () => {
    const p = await (await import("../jobs")).proposeJobDelivery(Number(rowId));
    if (!p) throw new Error(t("Nothing to deliver: the worker's branch has no commits."));
    // (where its push is: the card's Push runs that one step at once)
    const { getTodo } = await import("@/lib/todos/store");
    return { text: p.text, todoId: p.todoId, pushAt: getTodo(p.todoId)?.ops.findIndex((o) => o.type === "git-push") ?? -1 };
  });
}

/** A job's merge request: who can take it and who has it — with `userId`, given to them and a Teams draft suggested on its row. */
export async function mrAssignAction(project: string, iid: number, userId?: number, rowId?: number) {
  return run(async () => {
    const { assignGitlabMr } = await import("@/lib/gitlab/reply");
    const r = await assignGitlabMr(String(project), Number(iid), Number(userId) || undefined);
    let messageDraftError: string | undefined;
    if (Number(userId)) {
      const who = r.members.find((m) => m.id === Number(userId)) ?? r.assignees.find((a) => a.id === Number(userId)) ?? r.assignees[0];
      try {
        if (!rowId) throw new Error(t("The ticket row is missing."));
        await (await import("../mr-assigned")).noteMrAssigned(Number(rowId), String(project), Number(iid), who, r.url);
      } catch (error) {
        messageDraftError = error instanceof Error ? error.message : String(error);
      }
    }
    return { ...r, ...(messageDraftError ? { messageDraftError } : {}) };
  });
}

/** A message in a job's chat: a question, or an instruction for its worker (job-chat.ts). */
export async function sendJobChatAction(rowId: number, v: { text: string; mode: "ask" | "work"; skip?: boolean; checks?: "all" | "last" | "none"; /** A worker looks in the code (slower) — not the quick answer. */ deep?: boolean }) {
  return run(async () => {
    await (await import("../job-chat")).sendJobChat(Number(rowId), { text: String(v?.text ?? ""), mode: v?.mode === "work" ? "work" : "ask", skip: !!v?.skip, ...(v?.checks === "last" || v?.checks === "none" || v?.checks === "all" ? { checks: v.checks } : {}), deep: !!v?.deep });
    return {};
  });
}

export async function jobChatAction(rowId: number) {
  return run(async () => ({ chat: await (await import("../job-chat")).jobChat(Number(rowId)) }));
}

/** Whether the pages a job's how-to-test text links to answer now — only those links are asked for. */
export async function checkTestLinksAction(rowId: number) {
  return run(async () => {
    const jobs = await import("../jobs");
    const { testLinks } = await import("../test-links");
    const { checkLink } = await import("../link-check");
    const links = testLinks(String(store.getPage(Number(rowId))?.props[jobs.JOB.howto] ?? "")).slice(0, 12);
    return { states: Object.fromEntries(await Promise.all(links.map(async (l) => [l.href, await checkLink(l.href)] as const))) };
  });
}

/** A problem on a job fixed by a code session (fix-session.ts): started by your click, and how it stands. */
export async function startFixAction(rowId: number, kind: import("../fix-session").FixKind) {
  return run(async () => ({ fix: await (await import("../fix-session")).startFix(Number(rowId), kind) }));
}

/** A job's preconditions as lights (the MCP servers its worker needs, Zeff's Jira connection) — none: it has no run yet. */
/**
 * The comment of the delivery's report step, as you wrote it (posted so — the screenshots stay attached); `body` null: Zeff's draft again
 * (written anew from the merge request, QA's report and the newest screenshots).
 */
export async function setJobReportDraftAction(rowId: number, body: string | null) {
  return run(async () => {
    const row = store.getPage(Number(rowId));
    if (!row) throw new Error(t("No such row."));
    const panel = (await (await import("../jobs")).jobPanels([{ id: row.id, cells: row.props }]))[row.id];
    const todoId = panel?.delivery?.todoId;
    const { getTodo, setTodoOps } = await import("@/lib/todos/store");
    const todo = todoId ? getTodo(todoId) : undefined;
    const at = todo?.status === "open" ? todo.ops.findIndex((o) => o.type === "jira-report" || o.type === "mr-report") : -1;
    if (!todo || at < 0) throw new Error(t("This job has no report for its ticket waiting."));
    // (a merge request's review: its comment — Zeff's draft written anew from the checkers' reports)
    if (todo.ops[at].type === "mr-report") {
      const was = todo.ops[at] as Extract<(typeof todo.ops)[number], { type: "mr-report" }>;
      const text = typeof body === "string" ? body.trim().slice(0, 60000) : "";
      const next = text ? { ...was, body: text, edited: true } : ((await (await import("../job-review")).reviewReportOp(row.id, was.removed ?? [])) ?? was);
      setTodoOps(todo.id, todo.ops.map((o, i) => (i === at ? next : o)), undefined, true);
      return { body: next.body, edited: !!(next as { edited?: boolean }).edited };
    }
    const old = todo.ops[at] as Extract<(typeof todo.ops)[number], { type: "jira-report" }>;
    const text = typeof body === "string" ? body.trim().slice(0, 12000) : "";
    const next = text ? { ...old, body: text, edited: true } : { ...((await (await import("../job-shots")).jobReportOp(row.id, old.ticket, old.removed ?? [])) ?? old), to: old.to };
    setTodoOps(todo.id, todo.ops.map((o, i) => (i === at ? next : o)), undefined, true);
    return { body: next.body, edited: !!(next as { edited?: boolean }).edited };
  });
}

/** Whether the remote the job's delivery goes out to answers now (GitLab, GitHub …: its push, merge request, merge) — `again`: asked anew, not the last minute's word. */
export async function jobRemoteAction(rowId: number, again = false) {
  return run(async () => {
    const row = store.getPage(Number(rowId));
    if (!row) throw new Error(t("No such row."));
    const panel = (await (await import("../jobs")).jobPanels([{ id: row.id, cells: row.props }]))[row.id];
    const { getTodo } = await import("@/lib/todos/store");
    const todo = panel?.delivery?.todoId ? getTodo(panel.delivery.todoId) : undefined;
    // (the repo its steps go out from: the push's, the merge request's — or, for a merge, the repo of its GitLab project)
    const { listRepos } = await import("@/lib/repos");
    const repo =
      todo?.ops.flatMap((o) => (o.type === "git-push" || o.type === "gitlab-open-mr" ? [o.repo] : o.type === "gitlab-merge" ? [listRepos().find((r) => r.gitlabProject === o.project)?.path].filter((x): x is string => !!x) : []))[0] ?? null;
    if (!repo) return { remote: null };
    const git = await import("@/lib/work/git");
    if (again) git.forgetRemote(repo);
    // Its host not answering on its port at all (the VPN off): said in two seconds — not after git's own question has waited its 12.
    const host = git.remoteHost(repo);
    const reach = await import("@/lib/gitlab/reach");
    if (host && /^[\w.-]+$/.test(host)) {
      const tcp = await reach.hostReachable(host, 443, 2500);
      if (!tcp.ok && !(await reach.hostReachable(host, 22, 1500)).ok) {
        const down = { ok: false, host, error: t("{host} can't be reached — the VPN or the network?", { host }) };
        git.noteRemote(repo, down);
        return { remote: down };
      }
    }
    const remote = await git.remoteReachable(repo);
    // The host answers on its port, only git's own check said no (a login it can't give without asking, a slow answer): not a reason to
    // switch the buttons off — a push that fails says why itself. Out of reach (the VPN): off.
    if (!remote.ok && remote.host) {
      const tcp = await reach.hostReachable(remote.host);
      if (tcp.ok) return { remote: { ...remote, ok: true } };
    }
    return { remote };
  });
}

/**
 * A screenshot taken out of the report for the ticket (`keep` false) or put back: not attached, not in the comment — your own text loses
 * its picture line too. Answers the report as it stands now.
 */
export async function setJobReportShotAction(rowId: number, name: string, keep: boolean) {
  return run(async () => {
    const row = store.getPage(Number(rowId));
    if (!row) throw new Error(t("No such row."));
    const shots = await import("../job-shots");
    const panel = (await (await import("../jobs")).jobPanels([{ id: row.id, cells: row.props }]))[row.id];
    const todoId = panel?.delivery?.todoId;
    const { getTodo, setTodoOps } = await import("@/lib/todos/store");
    const todo = todoId ? getTodo(todoId) : undefined;
    const at = todo?.status === "open" ? todo.ops.findIndex((o) => o.type === "jira-report" || o.type === "mr-report") : -1;
    if (!todo || at < 0) throw new Error(t("This job has no report for its ticket waiting."));
    const file = String(name);
    if (!shots.shotFile(row.id, file)) throw new Error(t("No such screenshot."));
    // (a merge request's review: its comment names the picture as it is — ](name.png))
    if (todo.ops[at].type === "mr-report") {
      const was = todo.ops[at] as Extract<(typeof todo.ops)[number], { type: "mr-report" }>;
      const removed = keep ? (was.removed ?? []).filter((x) => x !== file) : [...new Set([...(was.removed ?? []), file])];
      const fresh = await (await import("../job-review")).reviewReportOp(row.id, removed);
      if (!fresh) throw new Error(t("This job has no report for its ticket waiting."));
      const body = !was.edited ? fresh.body : keep ? (was.body.includes(`](${file})`) ? was.body : `${was.body}\n\n![${file}](${file})`) : shots.withoutShot(was.body, file, `](${file})`);
      const next = { ...fresh, body, ...(was.edited ? { edited: true } : {}) };
      if (!removed.length) delete (next as { removed?: string[] }).removed;
      setTodoOps(todo.id, todo.ops.map((o, i) => (i === at ? next : o)), undefined, true);
      return { removed, body: next.body, edited: !!was.edited };
    }
    const old = todo.ops[at] as Extract<(typeof todo.ops)[number], { type: "jira-report" }>;
    const removed = keep ? (old.removed ?? []).filter((x) => x !== file) : [...new Set([...(old.removed ?? []), file])];
    const fresh = await shots.jobReportOp(row.id, old.ticket, removed);
    if (!fresh) throw new Error(t("This job has no report for its ticket waiting."));
    // (your own text: kept — without the picture you took out; one put back is added at its end)
    const body = !old.edited ? fresh.body : keep ? (old.body.includes(`](${(await import("@/lib/jira/outbox")).jiraFileName(file)})`) ? old.body : `${old.body}\n\n![](${(await import("@/lib/jira/outbox")).jiraFileName(file)})`) : shots.withoutShot(old.body, file);
    const next = { ...fresh, body, to: old.to, ...(old.edited ? { edited: true } : {}) };
    if (!removed.length) delete (next as { removed?: string[] }).removed;
    setTodoOps(todo.id, todo.ops.map((o, i) => (i === at ? next : o)), undefined, true);
    return { removed, body: next.body, edited: !!old.edited };
  });
}

/**
 * The job's branch has changes not committed: its agent cleans up — commits what belongs to the work, drops leftovers — and comes straight
 * back to you (no Code Review, no QA: nothing new is built). The card shows "In Arbeit" at once; the round starts in the background.
 */
export async function cleanupJobAction(rowId: number) {
  return run(async () => {
    const id = Number(rowId);
    const jobs = await import("../jobs");
    const was = jobs.stateOf(id);
    jobs.setState(id, "In Arbeit");
    jobs.jobLog(id, "→ In Arbeit: aufräumen (nicht committete Änderungen) — ohne Code Review und QA");
    const text = [
      "Räum den Arbeitsstand auf deinem Branch auf — es geht nur darum, nichts Neues umzusetzen:",
      "- `git status` zeigt Änderungen, die nicht committet sind. Schau sie dir mit `git diff` an.",
      "- Gehört eine Änderung zur Umsetzung des Tickets: committe sie auf deinem Branch, mit einer Commit-Nachricht nach dem Schema des Projekts.",
      "- Ist sie ein Rest (Debug-Ausgaben, temporäre Dateien, versehentlich formatierte fremde Dateien): verwirf sie.",
      "- Am Ende muss `git status --porcelain --untracked-files=no` leer sein. Nicht pushen. Schreib ins Ergebnis kurz, was du committet und was du verworfen hast.",
    ].join("\n");
    void (await import("../job-chat")).sendJobChat(id, { text, mode: "work", skip: true }).catch((e) => {
      if (was && jobs.stateOf(id) === "In Arbeit") jobs.setState(id, was);
      jobs.jobLog(id, `⚠ Aufräumen ging nicht: ${e instanceof Error ? e.message : String(e)}`);
    });
    return { started: true };
  });
}

/** `check`: each tool connected to now (slower), not the last check's word. */
export async function jobToolsAction(rowId: number, check = false) {
  return run(async () => ({ tools: await (await import("../job-tools")).jobToolLights(Number(rowId), !!check) }));
}

/** A tool its ticket needs, set up (or signed in) by your click — only what its light offers. */
export async function fixJobToolAction(rowId: number, name: string) {
  return run(async () => ({ message: await (await import("../job-tools")).fixJobTool(Number(rowId), String(name ?? "")) }));
}

export async function fixStateAction(rowId: number, kind: import("../fix-session").FixKind) {
  return run(async () => ({ fix: await (await import("../fix-session")).fixState(Number(rowId), kind) }));
}

/** The delivery proposed under a job, run now: push the branch, open the merge request (the todo's actions). `expect`: what the button you clicked showed. */
export async function runJobDeliveryAction(rowId: number, only?: number[], /** What the button you clicked showed. */ expect?: { todoId?: number; type: string }, /** People the Jira comment pings (@Name before it: Jira mentions as it is posted). */ mention: string[] = [], /** "teams": the draft goes as a Teams message to each of them instead (its pictures stay behind). */ via: "jira" | "teams" = "jira") {
  return run(async () => {
    const row = store.getPage(Number(rowId));
    if (!row) throw new Error(t("No such row."));
    // The delivery as the card shows it (the todo that carries the branch's actions now).
    // (the button says which todo it means — the whole card isn't worked out again for that: it reads GitLab, Jira, the pipeline …)
    const todoId = expect?.todoId || (await (await import("../jobs")).jobPanels([{ id: row.id, cells: row.props }]))[row.id]?.delivery?.todoId;
    if (!todoId) throw new Error(t("No delivery is proposed for this job."));
    const { runTodoOpsNow } = await import("@/lib/ops");
    const picked = Array.isArray(only) ? only.map(Number).filter(Number.isInteger) : undefined;
    // (the report for the ticket written anew as it runs: the merge request is there by now, the newest screenshots)
    const { getTodo, setTodoOps } = await import("@/lib/todos/store");
    const todo = getTodo(Number(todoId));
    // A step is picked by its place — and the places move up once one ran. A card not read anew would run the NEXT step under the old
    // button's name (a second "Push" opened the merge request): only what the button said is run.
    if (expect && ((expect.todoId && expect.todoId !== Number(todoId)) || (picked ?? []).some((i) => todo?.ops[i]?.type !== expect.type)))
      throw new Error(t("This step is already done or has changed — nothing was run. Reload the page."));
    // (a merge request's review isn't written anew here: postReview does that as it posts)
    const at = todo?.ops.findIndex((o, i) => o.type === "jira-report" && (!picked || picked.includes(i))) ?? -1;
    // (your own text is posted as you wrote it)
    if (todo && at >= 0 && !(todo.ops[at] as { edited?: boolean }).edited) {
      const old = todo.ops[at] as Extract<(typeof todo.ops)[number], { type: "jira-report" }>;
      const fresh = await (await import("../job-shots")).jobReportOp(row.id, old.ticket, old.removed ?? []);
      if (fresh) setTodoOps(todo.id, todo.ops.map((o, i) => (i === at ? { ...fresh, to: old.to } : o)), undefined, true);
    }
    // (the people you picked to ping: named first, as @Name — the post makes them Jira mentions)
    const ping = [...new Set(mention.map((n) => String(n).trim()).filter(Boolean))].slice(0, 10);
    // (Teams instead of Jira: the draft as a message to each one picked — in place of the comment)
    if (via === "teams" && at >= 0) {
      if (!ping.length) throw new Error(t("Pick whom the Teams message goes to."));
      const now = getTodo(Number(todoId))!;
      const op = now.ops[at] as Extract<(typeof now.ops)[number], { type: "jira-report" }>;
      const text = op.body.replace(/!\[[^\]]*\]\([^)]*\)\s*/g, "").trim();
      const msgs = ping.map((to) => ({ type: "teams-message" as const, to, body: text }));
      setTodoOps(now.id, [...now.ops.slice(0, at), ...msgs, ...now.ops.slice(at + 1)], undefined, true);
      try {
        const sent = await runTodoOpsNow(Number(todoId), { only: msgs.map((_, i) => at + i) });
        return { done: sent.done };
      } catch (e) {
        // (nothing went out: the draft back where it was — to send again, or to Jira; one that went to someone stays as it is)
        const after = getTodo(Number(todoId));
        const untouched = after && msgs.every((m, i) => { const o = after.ops[at + i] as { type?: string; to?: string; done?: unknown }; return o?.type === "teams-message" && o.to === m.to && !o.done; });
        if (after && untouched) setTodoOps(after.id, [...after.ops.slice(0, at), op, ...after.ops.slice(at + msgs.length)], undefined, true);
        throw e;
      }
    }
    if (ping.length && at >= 0) {
      const now = getTodo(Number(todoId));
      const op = now?.ops[at] as Extract<NonNullable<typeof now>["ops"][number], { type: "jira-report" }> | undefined;
      if (now && op?.type === "jira-report") setTodoOps(now.id, now.ops.map((o, i) => (i === at ? { ...op, body: `${ping.map((n) => `@${n}`).join(" ")}\n\n${op.body}` } : o)), undefined, true);
    }
    const r = await runTodoOpsNow(Number(todoId), { only: picked });
    return { done: r.done };
  });
}

/** For the card's reply drafts: does GitLab answer (the VPN)? Asked again by the card until it does. */
export async function replyDraftsReachAction(todoId: number) {
  return run(async () => ({ reach: await draftsReach(Number(todoId)) }));
}

/** A drafted reply thrown away (the X): the last one takes the todo with it. */
export async function discardReplyDraftAction(todoId: number, at: number, rowId?: number) {
  return run(async () => {
    const { getTodo, setTodoOps, setTodoStatus, REPLY_DRAFTS_SOURCE } = await import("@/lib/todos/store");
    const todo = getTodo(Number(todoId));
    if (!todo || todo.status !== "open" || todo.source !== REPLY_DRAFTS_SOURCE || todo.ops[Number(at)]?.type !== "gitlab-reply") throw new Error(t("This draft is gone — reload the page."));
    const gone = todo.ops[Number(at)] as { note: string; body: string };
    noteDraftFate(todo.id, gone.note, gone.body, "dismissed");
    const rest = todo.ops.filter((_, i) => i !== Number(at));
    if (rest.some((o) => o.type === "gitlab-reply")) setTodoOps(todo.id, rest, undefined, true);
    else {
      setTodoStatus(todo.id, "dismissed", "Verworfen");
      if (rowId) void tellDraftFates(Number(rowId), todo.id).catch(() => undefined);
    }
    return { ok: true as const };
  });
}

/** A drafted reply's text changed on the card (before it is sent). */
export async function setReplyDraftAction(todoId: number, at: number, body: string) {
  return run(async () => {
    const { getTodo, setTodoOps, REPLY_DRAFTS_SOURCE } = await import("@/lib/todos/store");
    const todo = getTodo(Number(todoId));
    const op = todo?.ops[Number(at)];
    if (!todo || todo.status !== "open" || todo.source !== REPLY_DRAFTS_SOURCE || op?.type !== "gitlab-reply") throw new Error(t("This draft is gone — reload the page."));
    const text = String(body).trim().slice(0, 8000);
    if (!text) throw new Error(t("A reply can't be empty."));
    setTodoOps(todo.id, todo.ops.map((o, i) => (i === Number(at) ? { ...op, body: text } : o)), undefined, true);
    return { ok: true as const };
  });
}

export async function createPageAction(v: { parentId?: number | null; kind?: "page" | "database" | "form"; title?: string; templateKey?: string; /** A new template of yours (at the top of the templates). */ template?: boolean; /** One of "Automation …"'s (an agent, an automation, the jobs, the rules — automation-new.ts). */ automation?: string }) {
  return run(async () => {
    if (v.automation) return { id: (await import("../automation-new")).createAutomation(v.automation, v.parentId ?? null) };
    if (v.templateKey) {
      const { fromTemplate } = await import("../templates");
      return { id: await fromTemplate(v.templateKey, v.parentId ?? null) };
    }
    return { id: store.createPage({ parentId: v.parentId ?? null, kind: v.kind, title: v.title, template: !!v.template }) };
  });
}

/** Today's page: under "Daily notes", made at the first use — with your open todos that are due, as links. Returns its id. */
export async function todayPageAction() {
  return run(async () => {
    const d = new Date();
    const day = localDay(d);
    const topTitle = t("Daily notes");
    const top = store.tree().find((x) => x.parentId === null && x.title === topTitle) ?? null;
    const parentId = top ? top.id : store.createPage({ title: topTitle, icon: "🗓️" });
    const had = store.tree().find((x) => x.parentId === parentId && x.title === day);
    if (had) return { id: had.id };
    const content: object[] = [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: t("Plan") }] }];
    if (isInstalled("todos")) {
      const { listTodos } = await import("@/lib/todos/store");
      const due = listTodos({ status: "open" })
        .filter((x) => x.owner === "me" && x.due && x.due <= day)
        .slice(0, 12);
      if (due.length)
        content.push({
          type: "taskList",
          content: due.map((x) => ({ type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "zeffRef", attrs: { kind: "todo", ref: String(x.id), label: `${x.ref} ${x.text}`.slice(0, 80), href: `/t/${x.id}` } }] }] })),
        });
    }
    content.push({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: t("Notes") }] }, { type: "paragraph" });
    return { id: store.createPage({ parentId, title: day, icon: "📅", content: { type: "doc", content } }) };
  });
}

export async function savePageAction(id: number, patch: store.PagePatch, rev?: number): Promise<Result<{ save: store.SaveResult }>> {
  return run(() => {
    const page = store.getPage(Number(id));
    if (!page) throw new Error(t("This page is gone."));
    if (page.locked && (patch.content !== undefined || patch.title !== undefined) && patch.locked === undefined) throw new Error(t("This page is locked."));
    // The editor sends its document as JSON text: ProseMirror's attribute objects have no prototype, which the action protocol can't carry as objects.
    let content = patch.content;
    if (typeof content === "string") {
      try {
        content = JSON.parse(content);
      } catch {
        throw new Error(t("The page content isn't readable."));
      }
    }
    const save = store.updatePage(Number(id), { ...patch, content }, rev);
    // A person's name changed on their page: the profile follows now.
    if (patch.title !== undefined && page.dbId) void import("../pipeline").then((p) => p.syncAfterEdit(Number(id))).catch(() => undefined);
    return { save };
  });
}

/** The favorites put in a new order (dragged in the sidebar). */
export async function favoriteOrderAction(ids: number[]) {
  return run(() => (store.setFavoriteOrder(ids), {}));
}

export async function movePageAction(id: number, parentId: number | null, beforeId?: number | null) {
  return run(() => (store.movePage(Number(id), parentId, beforeId), {}));
}

export async function archivePageAction(id: number) {
  // A row of a two-way source (an appointment): the record goes first - one that can't be deleted there keeps the row.
  return run(async () => {
    await (await import("../source-write")).removeFromSource(Number(id));
    store.archivePage(Number(id));
    return {};
  });
}

export async function restorePageAction(id: number) {
  return run(() => (store.restorePage(Number(id)), {}));
}

export async function deletePageAction(id: number) {
  return run(() => (store.deletePage(Number(id)), {}));
}

export async function emptyTrashAction() {
  return run(() => ({ n: store.emptyTrash() }));
}

export async function duplicatePageAction(id: number) {
  return run(() => ({ id: store.duplicatePage(Number(id)) }));
}

export async function historyAction(pageId: number) {
  return run(() => ({ versions: store.versions(Number(pageId)) }));
}

export async function versionAction(versionId: number) {
  return run(() => {
    const v = store.getVersion(Number(versionId));
    if (!v) throw new Error(t("No such version."));
    return { version: { id: v.id, at: v.at, title: v.title, markdown: docToMarkdown(v.content) } };
  });
}

export async function restoreVersionAction(versionId: number) {
  return run(() => (store.restoreVersion(Number(versionId)), {}));
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

export async function exportMarkdownAction(pageId: number) {
  return run(() => {
    const p = store.getPage(Number(pageId));
    if (!p) throw new Error(t("This page is gone."));
    return { filename: `${(p.title || "page").replace(/[^\p{L}\p{N}_-]+/gu, "_")}.md`, markdown: `${p.title ? `# ${p.title}\n\n` : ""}${docToMarkdown(p.content)}` };
  });
}

/** A page (or a database as its table) as one HTML file that cannot be changed - for sending to a colleague. */
export async function exportHtmlAction(pageId: number) {
  return run(async () => (await import("../export-html")).pageToHtml(Number(pageId)));
}

/** A page from Markdown: its first "# Heading" is the title, else `fallbackTitle` (the file's name). */
export async function importMarkdownAction(markdown: string, fallbackTitle: string, parentId: number | null) {
  return run(() => {
    const md = String(markdown ?? "");
    // A first "# Heading" is the title.
    const m = /^#\s+(.+?)\s*\n+/.exec(md);
    const doc = markdownToDoc(m ? md.slice(m[0].length) : md);
    return { id: store.createPage({ parentId, title: m?.[1] || fallbackTitle || t("Imported page"), content: doc }) };
  });
}

// ---------------------------------------------------------------------------
// Packages
// ---------------------------------------------------------------------------

/** A page and what is below it as a package file (JSON) — to keep, send, or have a plugin ship. */
export async function exportPackageAction(pageId: number, includeRows = false) {
  return run(async () => {
    const p = store.getPage(Number(pageId));
    if (!p) throw new Error(t("No such page."));
    const pkg = (await import("../packages")).exportPackage(p.id, { name: p.title || t("Untitled"), icon: p.icon || undefined, includeRows: !!includeRows });
    return { filename: `${(p.title || "package").replace(/[^\p{L}\p{N}_-]+/gu, "_")}.zeff-package.json`, json: JSON.stringify(pkg, null, 2) };
  });
}

/**
 * A page and what is below it saved as a plugin: a folder in Zeff's plugins folder (zeff-plugin.json + app.json) whose app is
 * offered under New → templates once the plugin is switched on — to keep, to hand on (copy the folder), to install elsewhere.
 * Saved again: the same plugin, its version one up.
 */
export async function savePageAsPluginAction(pageId: number, includeRows = false) {
  return run(async () => {
    const p = store.getPage(Number(pageId));
    if (!p) throw new Error(t("No such page."));
    // (app-plugin.ts: its package, the functions of yours it calls, a README of what it asks for; checked, the version before kept)
    const r = (await import("../app-plugin")).appAsPlugin(p.id, { includeRows: !!includeRows });
    return { id: r.id, dir: r.dir, version: r.version, isNew: r.isNew, lambdas: r.lambdas, asks: r.asks };
  });
}

/** A package file (its text) made into pages below a page (or at the top). */
export async function installPackageAction(json: string, parentId: number | null) {
  return run(async () => {
    let pkg: unknown;
    try {
      pkg = JSON.parse(String(json));
    } catch {
      throw new Error(t("This is not a package file."));
    }
    const r = await (await import("../package-life")).installTracked(pkg as never, parentId ?? null);
    return { id: r.rootId, tests: r.tests };
  });
}
