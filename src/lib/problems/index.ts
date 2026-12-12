import type Database from "better-sqlite3";
import { getSqlite } from "@/db";

/**
 * Problems: whatever went wrong in a part of Zeff, kept with what is needed to repair it — which part (a flow, a function, a view,
 * a widget, a sync, a page, a server call), where it is seen, the error, its stack and log. One row per problem (the same part
 * failing the same way counts up), so one button can hand any of them to the AI (./fix.ts) and the Problems page lists them for
 * everyone who uses this Zeff. Per account, like everything a part of it does. A problem fixed and gone quiet stays a while, then
 * goes; one that comes back after a fix is open again. Recording never fails the caller. Server only.
 */

export const PROBLEM_KINDS = ["flow", "lambda", "view", "widget", "sync", "page", "action", "job", "other"] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/**
 * open: waits for someone · fixing: the AI is on it · fixed: the AI changed something (open again when it comes back) ·
 * developer: only a change to Zeff's own code repairs it (the AI's analysis is kept for the developer) · dismissed: not worth it ·
 * gone: went well since, by itself.
 */
export const PROBLEM_STATUSES = ["open", "fixing", "fixed", "developer", "dismissed", "gone"] as const;
export type ProblemStatus = (typeof PROBLEM_STATUSES)[number];

export type ProblemDetail = {
  stack?: string;
  logs?: string[];
  runId?: number;
  /** The step of a flow that failed. */
  node?: string;
  /** What it was given (short). */
  input?: string;
  /** How it was started (a view, a click, a schedule). */
  via?: string;
  /** A server error's digest (the log line it is under). */
  digest?: string;
  /** Anything else worth reading, in a line or two. */
  note?: string;
};

export type ProblemFix = {
  at: string;
  reply?: string;
  /** The undo entry of what the AI changed (the change card shows it and takes it back). */
  undo?: number | null;
  error?: string;
  /** Only Zeff's own code can repair it: what the AI found, where, what it suggests. */
  developer?: { analysis: string; where?: string; suggestion?: string };
  /** The repair is a change only a person may apply (a prompt page, a board's agents): the proposals waiting under Review. */
  proposals?: number[];
};

/** A repair proposed (workspace_propose_change): the problem waits for a person to apply it. */
export function noteProposal(id: number, proposal: number): void {
  const p = getProblem(id);
  if (!p) return;
  setProblemStatus(id, p.status, { ...(p.fix ?? { at: new Date().toISOString() }), proposals: [...new Set([...(p.fix?.proposals ?? []), proposal])] });
}

export type Problem = {
  id: number;
  kind: ProblemKind;
  /** The part, as the tools name it: a flow "<page id>:<name>", a lambda's name, a view "<database id>:<view>", a sync step's key. */
  ref: string;
  title: string;
  href: string | null;
  error: string;
  detail: ProblemDetail;
  count: number;
  firstAt: string;
  lastAt: string;
  status: ProblemStatus;
  fix: ProblemFix | null;
  /** It came back after it was fixed. */
  returned: boolean;
};

export type ProblemInput = { kind: ProblemKind; ref?: string; title: string; href?: string | null; error: string; detail?: ProblemDetail };

const ready = new WeakSet<Database.Database>();

function table(): Database.Database {
  const d = getSqlite();
  if (ready.has(d)) return d;
  d.exec(`
    create table if not exists problems (id integer primary key autoincrement, kind text not null, ref text not null default '', title text not null, href text, error text not null, detail text not null default '{}', signature text not null unique, count integer not null default 1, first_at text not null, last_at text not null, status text not null default 'open', fix text, returned integer not null default 0);
    create index if not exists problems_status on problems (status, last_at);
    create index if not exists problems_ref on problems (kind, ref);
  `);
  ready.add(d);
  return d;
}

const cut = (s: unknown, n: number): string => {
  const t = String(s ?? "").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** What makes two failures the same problem: the part, and the error without its numbers (ids, times, counts). */
export function signatureOf(kind: string, ref: string, error: string): string {
  const norm = error
    .toLowerCase()
    .replace(/[0-9a-f]{8,}/g, "#")
    .replace(/\d+([.,]\d+)?/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return `${kind}|${ref}|${norm}`;
}

function cleanDetail(d: ProblemDetail | undefined): ProblemDetail {
  if (!d) return {};
  const out: ProblemDetail = {};
  if (d.stack) out.stack = cut(d.stack, 3000);
  if (d.logs?.length) out.logs = d.logs.slice(-30).map((l) => cut(l, 400));
  if (Number.isInteger(d.runId)) out.runId = d.runId;
  if (d.node) out.node = cut(d.node, 120);
  if (d.input) out.input = cut(d.input, 800);
  if (d.via) out.via = cut(d.via, 60);
  if (d.digest) out.digest = cut(d.digest, 60);
  if (d.note) out.note = cut(d.note, 600);
  return out;
}

type Raw = { id: number; kind: string; ref: string; title: string; href: string | null; error: string; detail: string; count: number; first_at: string; last_at: string; status: string; fix: string | null; returned: number };

const parse = <T>(s: string | null, fallback: T): T => {
  if (!s) return fallback;
  try {
    return (JSON.parse(s) as T) ?? fallback;
  } catch {
    return fallback;
  }
};

const toProblem = (r: Raw): Problem => ({
  id: r.id,
  kind: (PROBLEM_KINDS as readonly string[]).includes(r.kind) ? (r.kind as ProblemKind) : "other",
  ref: r.ref,
  title: r.title,
  href: r.href,
  error: r.error,
  detail: parse<ProblemDetail>(r.detail, {}),
  count: r.count,
  firstAt: r.first_at,
  lastAt: r.last_at,
  status: (PROBLEM_STATUSES as readonly string[]).includes(r.status) ? (r.status as ProblemStatus) : "open",
  fix: parse<ProblemFix | null>(r.fix, null),
  returned: r.returned === 1,
});

/** How long a problem that is over (fixed, gone, dismissed) is kept after it was last seen. */
const KEEP_MS = 30 * 864e5;
const g = globalThis as { __zeffProblemsPruned?: Map<Database.Database, number> };

function prune(d: Database.Database): void {
  const seen = (g.__zeffProblemsPruned ??= new Map());
  if (Date.now() - (seen.get(d) ?? 0) < 36e5) return;
  seen.set(d, Date.now());
  d.prepare("delete from problems where status in ('fixed', 'gone', 'dismissed') and last_at < ?").run(new Date(Date.now() - KEEP_MS).toISOString());
}

/**
 * A failure written down: new, or counted on the one it is (same part, same error). One fixed or gone that comes again is open again
 * (marked as come back); a dismissed one stays dismissed; one the AI is fixing stays so. The problem's number — null when it couldn't
 * be kept (it never fails the caller).
 */
export function recordProblem(p: ProblemInput): number | null {
  try {
    const d = table();
    const ref = cut(p.ref ?? "", 200);
    const error = cut(p.error, 2000) || "(no message)";
    const sig = signatureOf(p.kind, ref, error);
    const at = new Date().toISOString();
    const detail = JSON.stringify(cleanDetail(p.detail));
    const old = d.prepare("select id, status from problems where signature = ?").get(sig) as { id: number; status: ProblemStatus } | undefined;
    if (!old) {
      const r = d.prepare("insert into problems (kind, ref, title, href, error, detail, signature, first_at, last_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(p.kind, ref, cut(p.title, 200) || p.kind, p.href ?? null, error, detail, sig, at, at);
      prune(d);
      return Number(r.lastInsertRowid);
    }
    const back = old.status === "fixed" || old.status === "gone";
    d.prepare(`update problems set count = count + 1, last_at = ?, error = ?, detail = ?, title = ?, href = coalesce(?, href)${back ? ", status = 'open', returned = 1" : ""} where id = ?`).run(at, error, detail, cut(p.title, 200) || p.kind, p.href ?? null, old.id);
    return old.id;
  } catch {
    return null;
  }
}

/** A part that went well again: its open problems (and those fixed) are over — gone by themselves. */
export function partWentWell(kind: ProblemKind, ref: string): void {
  try {
    table().prepare("update problems set status = 'gone' where kind = ? and ref = ? and status in ('open', 'fixed')").run(kind, ref);
  } catch {
    // never fails the caller
  }
}

/** The problem a server error was kept as, by the id the page showed (its digest) — the browser only gets a generic message. */
export function problemByDigest(digest: string): Problem | null {
  if (!/^[\w-]{4,60}$/.test(digest)) return null;
  const r = table().prepare("select * from problems where detail like ? order by last_at desc limit 1").get(`%"digest":"${digest}"%`) as Raw | undefined;
  return r ? toProblem(r) : null;
}

export function getProblem(id: number): Problem | null {
  const r = table().prepare("select * from problems where id = ?").get(id) as Raw | undefined;
  return r ? toProblem(r) : null;
}

/** The problems, newest first: those that need someone (open, being fixed, for the developer) — or with `all`, the ones over too. */
export function listProblems(opts: { all?: boolean; kind?: ProblemKind; limit?: number } = {}): Problem[] {
  const where = [opts.all ? "1 = 1" : "status in ('open', 'fixing', 'developer')", ...(opts.kind ? ["kind = ?"] : [])].join(" and ");
  const rows = table()
    .prepare(`select * from problems where ${where} order by case status when 'fixing' then 0 when 'open' then 1 when 'developer' then 2 else 3 end, last_at desc limit ?`)
    .all(...(opts.kind ? [opts.kind] : []), Math.max(1, Math.min(500, opts.limit ?? 200))) as Raw[];
  return rows.map(toProblem);
}

/** How many need someone now (open, or for the developer). */
export function openProblemCount(): number {
  try {
    return (table().prepare("select count(*) n from problems where status in ('open', 'developer')").get() as { n: number }).n;
  } catch {
    return 0;
  }
}

export function setProblemStatus(id: number, status: ProblemStatus, fix?: ProblemFix | null): void {
  if (!(PROBLEM_STATUSES as readonly string[]).includes(status)) throw new Error(`No such status: ${status}`);
  if (fix === undefined) table().prepare("update problems set status = ? where id = ?").run(status, id);
  else table().prepare("update problems set status = ?, fix = ?, returned = 0 where id = ?").run(status, fix ? JSON.stringify(fix) : null, id);
}

/** Only Zeff's own code can repair it: the problem goes to the developer, with what the AI found. */
export function markForDeveloper(id: number, developer: NonNullable<ProblemFix["developer"]>, reply?: string): void {
  const p = getProblem(id);
  if (!p) throw new Error(`There is no problem ${id}.`);
  setProblemStatus(id, "developer", { ...(p.fix ?? {}), at: new Date().toISOString(), ...(reply ? { reply } : {}), developer: { analysis: cut(developer.analysis, 3000), ...(developer.where ? { where: cut(developer.where, 600) } : {}), ...(developer.suggestion ? { suggestion: cut(developer.suggestion, 3000) } : {}) } });
}

/** A problem as text for someone who repairs Zeff's code (a developer, or a coding agent in Zeff's repository). */
export function developerReport(p: Problem): string {
  const d = p.fix?.developer;
  return [
    `# ${p.title}`,
    "",
    `- Kind: ${p.kind}${p.ref ? ` (${p.ref})` : ""}`,
    `- Seen: ${p.count}× — first ${p.firstAt.slice(0, 16).replace("T", " ")}, last ${p.lastAt.slice(0, 16).replace("T", " ")}`,
    ...(p.href ? [`- Where: ${p.href}`] : []),
    "",
    "## Error",
    "```",
    p.error,
    "```",
    ...(p.detail.stack ? ["", "## Stack", "```", p.detail.stack, "```"] : []),
    ...(p.detail.logs?.length ? ["", "## Log", "```", ...p.detail.logs, "```"] : []),
    ...(p.detail.node || p.detail.via || p.detail.input || p.detail.note ? ["", "## Context", ...(p.detail.node ? [`- Step: ${p.detail.node}`] : []), ...(p.detail.via ? [`- Started by: ${p.detail.via}`] : []), ...(p.detail.input ? [`- Input: ${p.detail.input}`] : []), ...(p.detail.note ? [`- ${p.detail.note}`] : [])] : []),
    ...(d ? ["", "## What the AI found", d.analysis, ...(d.where ? ["", `Where: ${d.where}`] : []), ...(d.suggestion ? ["", "## Suggested change", d.suggestion] : [])] : []),
  ].join("\n");
}
