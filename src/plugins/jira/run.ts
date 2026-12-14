/**
 * The Jira plugin's actions, run: in one session of Zeff's Jira connection (the Jira MCP server)
 * for the ones in a row — afterwards the tickets read anew. Server only.
 */
import { sql } from "drizzle-orm";
import { getDb, getSqlite, schema } from "@/db";
import { newTicketPrefs } from "@/lib/jira/new-ticket-prefs";
import { norm, transitionsOf } from "@/lib/runs/actions";
import type { TodoOp } from "@/lib/todos/shared";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { resultToPayload } from "@/lib/mcp/stdio";
import { runJiraSession } from "@/lib/jira/port-ops";
import { extractIssues, normalizeIssue, type NormalizedTicket } from "@/lib/jira/normalize";
import { getJiraTicket, upsertTickets } from "@/lib/jira/store";
import { getJiraSyncConfig } from "@/lib/jira/sync";

type Call = (tool: string, args: Record<string, unknown>) => Promise<unknown>;
export type JiraOp = Extract<TodoOp, { type: `jira-${string}` }>;

/** The issue types to try for a new ticket, in order: as asked, its German name, the source ticket's, the project's (most used first). */
function issueTypesFor(asked: string, ticket: string): string[] {
  const ALIASES: Record<string, string[]> = { task: ["Task", "Aufgabe"], aufgabe: ["Aufgabe", "Task"], bug: ["Bug", "Fehler"], fehler: ["Fehler", "Bug"], story: ["Story"] };
  const project = ticket.split("-")[0];
  const used = getDb()
    .select({ t: schema.jiraTickets.issueType, n: sql<number>`count(*)` })
    .from(schema.jiraTickets)
    .where(sql`${schema.jiraTickets.key} like ${`${project}-%`} and ${schema.jiraTickets.issueType} is not null`)
    .groupBy(schema.jiraTickets.issueType)
    .orderBy(sql`count(*) desc`)
    .all()
    .map((r) => r.t!)
    .filter((t) => !/sub-?task|epic|unteraufgabe/i.test(t));
  return [...new Set([asked, ...(ALIASES[asked.trim().toLowerCase()] ?? []), getJiraTicket(ticket)?.issueType ?? "", ...used].filter(Boolean))].slice(0, 6);
}

/** The types a sub-task can have here — Jira's own names, German ones, and those this Jira's sub-tasks have. */
function subtaskTypes(project: string): string[] {
  const used = getDb()
    .select({ t: schema.jiraTickets.issueType })
    .from(schema.jiraTickets)
    .where(sql`${schema.jiraTickets.key} like ${`${project}-%`} and ${schema.jiraTickets.issueType} is not null`)
    .groupBy(schema.jiraTickets.issueType)
    .all()
    .map((r) => r.t!)
    .filter((t) => /sub-?task|unteraufgabe|teilaufgabe/i.test(t));
  return [...new Set([...used, "Sub-task", "Unteraufgabe", "Subtask", "Teilaufgabe"])].slice(0, 6);
}

/** The key of a ticket jira_create_issue made ({ issue: { key } }, { key }, or in its words). */
function createdKey(payload: unknown): string | null {
  const o = (payload ?? {}) as Record<string, unknown>;
  const issue = (o.issue ?? o) as Record<string, unknown>;
  if (typeof issue.key === "string") return issue.key;
  return /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(typeof payload === "string" ? payload : JSON.stringify(payload ?? ""))?.[1] ?? null;
}

/** One Jira operation, in an open session of Zeff's Jira connection. What happened. */
/** The login Zeff signs in to Jira with (the Jira overview plugin knows it), or null. */
export async function myJiraLogin(): Promise<string | null> {
  try {
    const { jiraUsername } = await import("@/plugins/jira-lage/me");
    return jiraUsername();
  } catch {
    return null;
  }
}

/**
 * A new ticket into the running sprint of its project's scrum board — the synced board its source ticket is on first, else
 * the project's synced scrum boards. Answers the note for the result (empty: no scrum board, no running sprint).
 */
async function intoActiveSprint(call: Call, key: string, project: string, linkTo: string | null): Promise<string> {
  const raw = getSqlite();
  let boards: { id: number; name: string }[] = [];
  try {
    boards = raw
      .prepare(
        `select b.id, b.name from jira_boards b
         where b.enabled = 1 and lower(coalesce(b.type, '')) = 'scrum' and (upper(coalesce(b.project_key, '')) = ? or exists (select 1 from jira_board_tickets m where m.board_id = b.id and m.key = ?))
         order by exists (select 1 from jira_board_tickets m where m.board_id = b.id and m.key = ?) desc, b.member_count desc`,
      )
      .all(project.toUpperCase(), (linkTo ?? "").toUpperCase(), (linkTo ?? "").toUpperCase()) as { id: number; name: string }[];
  } catch {
    return "";
  }
  for (const board of boards) {
    let sprint: { id?: number; name?: string } | undefined;
    try {
      const sp = resultToPayload(await call("jira_get_sprints_from_board", { board_id: String(board.id), state: "active" }));
      const list = (Array.isArray(sp) ? sp : ((sp as { values?: unknown[] })?.values ?? [])) as { id?: number; name?: string }[];
      sprint = list.find((x) => x?.id);
    } catch {
      continue;
    }
    if (!sprint?.id) continue;
    try {
      await call("jira_add_issues_to_sprint", { sprint_id: String(sprint.id), issue_keys: key });
      // (on the board at once — not only after the next sync)
      try {
        raw.prepare("insert or replace into jira_board_tickets (board_id, key, sprint, sprint_state) values (?, ?, ?, 'active')").run(board.id, key.toUpperCase(), sprint.name ?? "");
      } catch {
        // (the next sync puts it there)
      }
      return ` ${t("(in sprint {sprint})", { sprint: sprint.name ?? String(sprint.id) })}`;
    } catch {
      return ` ${t("(putting it into sprint {sprint} didn't work — please do it in Jira)", { sprint: sprint.name ?? String(sprint.id) })}`;
    }
  }
  return "";
}

async function jiraOp(call: Call, op: JiraOp): Promise<string> {
  if (op.type === "jira-transition") {
    const list = transitionsOf(
      resultToPayload(
        await call("jira_get_transitions", { issue_key: op.ticket }),
      ),
    );
    const want = norm(op.to);
    const hit =
      list.find((t) => norm(t.name) === want || norm(t.to) === want) ??
      list.find(
        (t) =>
          !!want && (norm(t.name).includes(want) || norm(t.to).includes(want)),
      );
    if (!hit)
      throw new Error(
        t("{ticket}: no transition “{to}” from here — possible: {list}.", { ticket: op.ticket, to: op.to, list: list.map((x) => x.name).join(", ") || t("none") }),
      );
    await call("jira_transition_issue", {
      issue_key: op.ticket,
      transition_id: hit.id,
    });
    return `${op.ticket} → ${hit.to ?? hit.name}`;
  }
  if (op.type === "jira-assign") {
    await call("jira_update_issue", {
      issue_key: op.ticket,
      fields: JSON.stringify({ assignee: op.assignee }),
    });
    return t("{ticket} assigned: {assignee}", { ticket: op.ticket, assignee: op.assignee });
  }
  if (op.type === "jira-create") {
    // The description goes as Markdown — the Jira connection writes it as Jira's markup.
    // The type as asked, else as this Jira names it (a German one: Aufgabe, Fehler), the source
    // ticket's, the ones the project has — till one is taken.
    // (a sub-task: in its parent's project)
    const parent = op.parent?.trim().toUpperCase() || null;
    const project = (parent ?? op.ticket).split("-")[0];
    // (no source ticket — only its project, a ticket asked for in a chat: not linked, nothing taken over)
    const linkTo = op.ticket.includes("-") ? op.ticket : null;
    // Its source ticket's labels and components: they put a ticket on its board (PROJ: "Relaunch" or "Support") — from no ticket, those of
    // one on the board you work on (`like`, runJiraOps).
    const template = linkTo ?? (op as { like?: string }).like ?? null;
    const source = template ? (resultToPayload(await call("jira_get_issue", { issue_key: template, fields: "labels,components" })) as { labels?: unknown; components?: unknown }) : {};
    const names = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : String((x as { name?: string })?.name ?? ""))).filter(Boolean) : []);
    const labels = names(source.labels);
    const components = names(source.components);
    let created: unknown = null;
    let lastError: unknown = null;
    const more = { ...(labels.length ? { labels } : {}), ...(parent ? { parent } : {}) };
    for (const issueType of parent ? subtaskTypes(project) : issueTypesFor(op.issueType, op.ticket)) {
      try {
        created = resultToPayload(
          await call("jira_create_issue", {
            project_key: project,
            summary: op.summary,
            issue_type: issueType,
            description: op.body,
            ...(components.length ? { components: components.join(",") } : {}),
            ...(Object.keys(more).length ? { additional_fields: JSON.stringify(more) } : {}),
          }),
        );
        break;
      } catch (e) {
        lastError = e;
        if (!/vorgangstyp|issue ?type|issuetype/i.test(errorMessage(e))) throw e;
      }
    }
    if (!created) throw lastError ?? new Error(t("No issue type worked."));
    const key = createdKey(created);
    if (!key) throw new Error(t("Jira created the ticket but didn't return a key: {answer}", { answer: JSON.stringify(created).slice(0, 200) }));
    let assigned = "";
    // Nobody named: you, when Settings → Jira says so.
    const assignee = op.assignee || (newTicketPrefs().assignMe ? await myJiraLogin() : null);
    if (assignee) {
      try {
        await call("jira_update_issue", { issue_key: key, fields: JSON.stringify({ assignee }) });
        assigned = ` ${t("(assigned: {assignee})", { assignee })}`;
      } catch {
        assigned = ` ${t("(assigning {assignee} didn't work — please set it in Jira)", { assignee })}`;
      }
    }
    // (a sub-task goes where its parent goes)
    const sprinted = newTicketPrefs().sprint && !parent ? await intoActiveSprint(call, key, project, linkTo) : "";
    let linked = "";
    if (linkTo)
      try {
        await call("jira_create_issue_link", { link_type: "Relates", inward_issue_key: key, outward_issue_key: linkTo });
        linked = ` ${t("(linked to {ticket})", { ticket: linkTo })}`;
      } catch {
        linked = ` ${t("(linking to {ticket} didn't work — please set it in Jira)", { ticket: linkTo })}`;
      }
    const sibling =
      linkTo ??
      getDb()
        .select({ key: schema.jiraTickets.key })
        .from(schema.jiraTickets)
        .where(sql`${schema.jiraTickets.key} like ${`${project}-%`} and ${schema.jiraTickets.url} is not null`)
        .limit(1)
        .get()?.key;
    const url = sibling ? getJiraTicket(sibling)?.url?.replace(/\/browse\/.*$/, `/browse/${key}`) : undefined;
    return `${t("Ticket {key} created", { key })}${parent ? ` ${t("(a sub-task of {ticket})", { ticket: parent })}` : ""}${assigned}${labels.length ? ` ${t("(labels: {labels})", { labels: labels.join(", ") })}` : ""}${sprinted}${linked}${url ? `: ${url}` : ""}`;
  }
  await call("jira_add_comment", { issue_key: op.ticket, body: op.body });
  return t("Comment posted on {ticket}", { ticket: op.ticket });
}

/**
 * A comment's @-tagged people (@Thomas Becker, @thobecke1) as Jira mentions ([~username]) — Jira users Zeff knows tied to their profile
 * first, one still without an account asked of Jira by name. Not reachable: the name is written out.
 */
async function withMentions(body: string): Promise<string> {
  if (!body.includes("@")) return body;
  try {
    const { linkJiraAccounts, resolveJiraAccounts, mentionsToJira } = await import("@/plugins/people/accounts");
    const { listPeople } = await import("@/plugins/people/store");
    linkJiraAccounts();
    const first = mentionsToJira(body);
    if (!first.noAccount.length) return first.text;
    await resolveJiraAccounts({ ids: listPeople().filter((p) => first.noAccount.includes(p.name)).map((p) => p.id) });
    return mentionsToJira(body).text;
  } catch {
    return body;
  }
}

/** A comment or a report through Zeff's Jira mirror (lib/jira/outbox.ts): kept, shown at once, sent now; what was done — or that the sync sends it. */
async function viaOutbox(o: Extract<JiraOp, { type: "jira-comment" | "jira-report" }>, note: (line: string) => void): Promise<string> {
  const outbox = await import("@/lib/jira/outbox");
  const { myJiraName, getJiraTicket } = await import("@/lib/jira/store");
  const e = outbox.queueJiraComment({ ticket: o.ticket, body: await withMentions(o.body), files: o.type === "jira-report" ? o.files : [], to: o.type === "jira-report" ? (o.to ?? null) : null, origin: `ticket:${o.ticket.toUpperCase()}`, author: myJiraName() ?? "Zeff" });
  note(`[Zeff] ${o.ticket}: in Zeff's Jira mirror (outbox #${e.id})`);
  await outbox.flushJiraOutbox();
  const now = outbox.waitingOutbox().find((x) => x.id === e.id) ?? null;
  const url = getJiraTicket(o.ticket)?.url ?? null;
  const sentLines = (x: import("@/lib/jira/outbox").OutboxEntry) => outbox.doneLines(x).join(" · ");
  if (!now) {
    const sent = outbox.latestOutbox(`ticket:${o.ticket.toUpperCase()}`);
    return `${sent && sent.id === e.id ? sentLines(sent) : t("Comment posted on {ticket}", { ticket: o.ticket })}${url ? ` — ${url}` : ""}`;
  }
  return t("{ticket}: in Zeff's Jira mirror — Jira didn't answer now ({error}); the Jira sync sends it", { ticket: o.ticket, error: now.error ?? "?" });
}

/**
 * Jira operations in a row, in one session — each noted as it's done; then the tickets as Jira
 * has them now (assignee, status). What was done; on a failure, what was done before it
 * (`done`) and the error.
 */
/** A ticket key as Jira writes it (PROJ-12) — a project alone (PROJ) is none. */
const ISSUE_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

/**
 * The ticket a create made, read from what it said ("Ticket PROJ-12 created …", in any language: one line per operation, in order) — the
 * first key of its project (`project`: the op's ticket, its project or a ticket of it), else the first key. Null: none named.
 */
export function createdKeyOf(line: string, project = ""): string | null {
  const keys = String(line ?? "").match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? [];
  const p = String(project ?? "").split("-")[0].trim().toUpperCase();
  return (p && keys.find((k) => k.startsWith(`${p}-`))) || keys[0] || null;
}

/** The tickets a run of Jira operations created, by what each said (`done`: the lines, one per operation of `run`, in order). */
export const createdTickets = (run: { type: string; ticket: string }[], done: string[]): string[] =>
  [...new Set(run.flatMap((o, i) => (o.type === "jira-create" && done[i] ? [createdKeyOf(done[i], (o as { parent?: string }).parent || o.ticket)] : [])).filter((k): k is string => !!k))];

export async function runJiraOps(run: JiraOp[], note: (line: string) => void): Promise<string[]> {
  // A new ticket's place: its source ticket, else its project (the only one there is, when none is named) — never sent without one;
  // from no ticket, it takes the labels and components of a ticket on the board you work on (`like`): it lands on that board.
  if (run.some((o) => o.type === "jira-create")) {
    const { createTarget, boardTemplate, jiraProjects } = await import("@/lib/todos/create-target");
    run = run.map((o) => {
      if (o.type !== "jira-create") return o;
      // (none named at all: the project most of your tickets are in — as the auto-actions are told)
      const target = createTarget(o.ticket) ?? (o.ticket.trim() ? null : (jiraProjects()[0] ?? null));
      if (!target) throw new Error(t("Which Jira project the new ticket goes into isn't known — name the ticket it comes from, or its project."));
      return { ...o, ticket: target, ...(target.includes("-") ? {} : { like: o.like || (boardTemplate(target) ?? undefined) }) };
    });
  }
  // (who it goes to by their full name — "Oliver" as the todo says it is the Oliver Zeff knows: Jira finds a person by it)
  if (run.some((o) => (o.type === "jira-assign" || o.type === "jira-create") && o.assignee)) {
    const { fullNameOf } = await import("@/plugins/people/full-name");
    run = await Promise.all(run.map(async (o) => ((o.type === "jira-assign" || o.type === "jira-create") && o.assignee ? { ...o, assignee: await fullNameOf(o.assignee) } : o)));
  }
  // Comments and reports are Zeff operations: into Zeff's Jira mirror and its outbox, sent now — and by the sync, should Jira not answer now.
  if (run.some((o) => o.type === "jira-comment" || o.type === "jira-report")) {
    const done: string[] = [];
    let rest: JiraOp[] = [];
    const flushRest = async () => {
      if (rest.length) done.push(...(await runJiraOps(rest, note)));
      rest = [];
    };
    for (const o of run) {
      if (o.type !== "jira-comment" && o.type !== "jira-report") {
        rest.push(o);
        continue;
      }
      await flushRest();
      done.push(await viaOutbox(o, note));
    }
    await flushRest();
    return done;
  }
  // The Jira plugin does the changes while it is on (lib/jira/port-ops.ts): the same session, the same words, the tickets read anew.
  const { jiraPortOn, runJiraPortOps } = await import("@/lib/jira/port-ops");
  if (await jiraPortOn()) {
    const ops = run.map((o) =>
      o.type === "jira-transition"
        ? { type: "transition" as const, ticket: o.ticket, to: o.to }
        : o.type === "jira-assign"
          ? { type: "assign" as const, ticket: o.ticket, assignee: o.assignee }
          : o.type === "jira-create"
            ? { type: "create" as const, ticket: o.ticket, like: o.like, parent: o.parent, summary: o.summary, body: o.body, assignee: o.assignee, issueTypes: o.parent ? subtaskTypes(o.parent.split("-")[0]) : issueTypesFor(o.issueType, o.ticket), browseUrl: getJiraTicket(o.ticket)?.url ?? getJiraTicket(o.parent ?? "")?.url ?? getJiraTicket(o.like ?? "")?.url ?? undefined }
            : { type: "comment" as const, ticket: o.ticket, body: (o as { body: string }).body },
    );
    const done = await runJiraPortOps(ops);
    for (const line of done) note(`[Zeff] ✓ ${line}`);
    note(`[Zeff] ${[...new Set(run.map((o) => o.ticket.toUpperCase()))].join(", ")} re-read from Jira`);
    return done;
  }
  const cfg = getJiraSyncConfig();
  if (!cfg.configured) throw new Error(t("Zeff's Jira connection isn't set up (Jira tab)."));
  const results: string[] = [];
  try {
    await runJiraSession("Jira",
      async (call) => {
        for (const o of run) {
          results.push(await jiraOp(call, o));
          note(`[Zeff] ✓ ${results[results.length - 1]}`);
        }
        // The tickets as Jira has them now (assignee, status) — not only at the next sync; a new one too (a project alone is no key).
        const keys = [...new Set([...run.map((o) => o.ticket.toUpperCase()), ...createdTickets(run, results)])].filter((k) => ISSUE_KEY.test(k));
        if (keys.length)
          try {
            const p = resultToPayload(await call(cfg.tool, { jql: `key in (${keys.join(",")})`, limit: keys.length, fields: cfg.fields }));
            const fresh = extractIssues(p)
              .map((i) => normalizeIssue(i, cfg.baseUrl))
              .filter((t): t is NormalizedTicket => t !== null);
            if (fresh.length) upsertTickets(fresh);
            note(`[Zeff] ${keys.join(", ")} re-read from Jira`);
          } catch {
            note(`[Zeff] ${keys.join(", ")} couldn't be re-read — the next Jira sync gets it`);
          }
      },
      120000,
    );
  } catch (e) {
    throw Object.assign(new Error(errorMessage(e)), { done: results });
  }
  return results;
}
