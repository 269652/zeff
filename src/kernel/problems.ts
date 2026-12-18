import type Database from "better-sqlite3";
import { getSqlite } from "@/kernel/storage/db";
import { isTransientError } from "@/kernel/transient-errors";
import { currentSituation, type Situation } from "@/kernel/situation";
import fs from "node:fs";
import path from "node:path";

/**
 * Problems: whatever went wrong in a part of Zeff, kept with what is needed to repair it — which part (a flow, a function, a view,
 * a widget, a sync, a page, a server call), where it is seen, the error, its stack and log. One row per problem (the same part
 * failing the same way counts up), so one button can hand any of them to the AI (./fix.ts) and the Problems page lists them for
 * everyone who uses this Zeff. Per account, like everything a part of it does. A problem fixed and gone quiet stays a while, then
 * goes; one that comes back after a fix is open again. Recording never fails the caller. Server only.
 */

/**
 * task: a job on the clock (a plugin's scheduled task) · probe: a check a plugin keeps on what it set up (contributes.probes) stopped
 * holding · drift: an outside answer (an API, a page) came in a shape the part didn't expect — with a short, redacted sample of it ·
 * tool: a plugin's tool (its MCP server's) failed again and again when the agents called it (src/rsi/tool-failures.ts).
 */
export const PROBLEM_KINDS = ["flow", "lambda", "view", "widget", "sync", "page", "action", "job", "task", "probe", "drift", "tool", "other"] as const;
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
  /** What an outside answer looked like (drift): cut short, tokens and e-mail addresses taken out. */
  sample?: string;
  /**
   * The situation it failed in — what the part was doing and with what (a function's event and the answers its calls got, a flow's
   * input, a sync's job, a tool's arguments, a request): enough to reproduce it in a test (kernel/situation.ts carries it along a run;
   * a recorder may add its own). Values under a secret's name taken out; long ones cut.
   */
  situation?: Situation;
  /** Where it failed: Zeff's version and build, Node, the system, the time zone — filled in when it is recorded. */
  env?: ProblemEnv;
  /** The situations of its last times (newest last, at most SEEN_MAX): the same failure from other inputs. */
  seen?: { at: string; situation: Situation }[];
};

/** The environment a problem happened in. */
export type ProblemEnv = { zeff: string; build?: string; node: string; platform: string; arch: string; tz: string; lang?: string };

/** Situations kept of a problem's last times. */
export const SEEN_MAX = 5;
/** A situation kept, at most (as JSON): a function's recorded answers fit; a page's whole HTML is cut. */
export const SITUATION_MAX = 256_000;

/**
 * Whose a problem is — who repairs it: a part of an app (a plugin's flow, function, view, block, probe) is repaired by the assistant, on
 * trial; the kernel's or the OS's own code only by the developer. Given when it is recorded where the part is known; else the OS
 * works it out (src/rsi/owners.ts).
 */
export type ProblemOwner = {
  layer: "kernel" | "os" | "app";
  /** The plugin (or Workspace package) it belongs to. */
  plugin?: string;
  version?: string;
  /** Which of its parts: a block, a flow, a lambda, a probe, a driver, a step. */
  part?: string;
};

export const OWNER_LAYERS = ["kernel", "os", "app"] as const;

export type ProblemFix = {
  at: string;
  countAtChange?: number;
  verifiedAt?: string;
  reply?: string;
  /** The undo entry of what the AI changed (the change card shows it and takes it back). */
  undo?: number | null;
  error?: string;
  /** Only Zeff's own code can repair it: what the AI found, where, what it suggests. */
  developer?: { analysis: string; where?: string; suggestion?: string };
  /** The repair is a change only a person may apply (a prompt page, a board's agents): the proposals waiting under Review. */
  proposals?: number[];
  /** Zeff started it by itself (src/rsi/auto-fix.ts) — not someone's 🩹. */
  auto?: boolean;
  /** The change is on trial: kept until it is kept or rolled back (its undo entry is held). */
  trial?: boolean;
  /** When the change on trial was kept (it held) — or rolled back (it came back, or someone took it back). */
  kept?: string;
  rolledBack?: string;
  /** An automatic repair that didn't hold: no automatic try again — it waits for someone. */
  autoFailed?: string;
  /**
   * Its check at once (src/rsi/verify.ts): `reproduced` — the failure showed again before the change (red); `ok` — after it the part
   * works (green). Not `checked`: this kind of part can't be checked without running it for real.
   */
  check?: { checked: boolean; reproduced?: boolean; ok?: boolean; why?: string };
  /** What the guard (src/rsi/guard.ts) found suspicious in the change — a failure hidden instead of repaired: never kept by itself. */
  guard?: string[];
  /** Every try of this repair, in order — the archive of its candidates: what each changed, what its check and guard said. */
  attempts?: { n: number; at: string; undo: number | null; reply?: string; check?: ProblemFix["check"]; guard?: string[]; /** It changed nothing. */ unchanged?: boolean; kept: boolean }[];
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
  /** Whose it is, when that was known as it was recorded (src/rsi/owners.ts works it out otherwise). */
  owner: ProblemOwner | null;
};

export type ProblemInput = { kind: ProblemKind; ref?: string; title: string; href?: string | null; error: string; /** (`situation` may be a word: kept as { kind }) */ detail?: Omit<ProblemDetail, "situation"> & { situation?: Situation | string }; owner?: ProblemOwner };

const ready = new WeakSet<Database.Database>();

function table(): Database.Database {
  const d = getSqlite();
  if (ready.has(d)) return d;
  d.exec(`
    create table if not exists problems (id integer primary key autoincrement, kind text not null, ref text not null default '', title text not null, href text, error text not null, detail text not null default '{}', signature text not null unique, count integer not null default 1, first_at text not null, last_at text not null, status text not null default 'open', fix text, returned integer not null default 0);
    create index if not exists problems_status on problems (status, last_at);
    create index if not exists problems_ref on problems (kind, ref);
    create table if not exists repair_history (
      problem integer not null references problems(id) on delete cascade,
      change_id integer not null,
      changed_at text not null,
      verified_at text,
      regressed integer not null,
      kept_at text,
      rolled_back_at text,
      primary key (problem, change_id)
    );
    create trigger if not exists archive_replaced_repair before update of fix on problems
    when old.fix is not null and json_valid(old.fix) and json_extract(old.fix, '$.countAtChange') is not null
      and (json_extract(new.fix, '$.undo') is not json_extract(old.fix, '$.undo')
        or json_extract(new.fix, '$.countAtChange') is null)
    begin
      insert or ignore into repair_history values (
        old.id, json_extract(old.fix, '$.undo'), json_extract(old.fix, '$.at'),
        json_extract(old.fix, '$.verifiedAt'), old.count > json_extract(old.fix, '$.countAtChange'),
        json_extract(old.fix, '$.kept'), json_extract(old.fix, '$.rolledBack')
      );
    end;
  `);
  // (the owner came later: a column added to the problems kept before)
  if (!(d.prepare("pragma table_info(problems)").all() as { name: string }[]).some((c) => c.name === "owner")) d.exec("alter table problems add column owner text");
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

const SECRET_KEY = /^(?:authorization|cookie|set-cookie|proxy-authorization|x-api-key)$|token|secret|password|passwd|pwd|api[_-]?key|apikey|credential|private[_-]?key|session/i;

/**
 * A situation safe and small enough to keep: values under a secret's name hidden (headers, fields), the depth, lists and texts bounded —
 * and, too large still, its long texts cut further until it fits (marked `truncated`). Kept on this computer, with the problem; what the
 * situation's part read stays readable for the test that reproduces it.
 */
export function cleanSituation(s: unknown, max = SITUATION_MAX): Situation | undefined {
  if (s == null) return undefined;
  if (typeof s !== "object" || Array.isArray(s)) return { value: s as unknown };
  // (anything cut — a replay from it may go otherwise: said so)
  let cutAny = false;
  const walk = (v: unknown, depth: number, textMax: number): unknown => {
    if (v == null || typeof v === "number" || typeof v === "boolean") return v;
    if (typeof v === "string") return v.length > textMax ? ((cutAny = true), `${v.slice(0, textMax)}…[${v.length - textMax} more]`) : v;
    if (typeof v === "bigint") return String(v);
    if (typeof v !== "object" || depth > 8) return typeof v === "object" ? "[deeper]" : String(v);
    if (Array.isArray(v)) return v.slice(0, 60).map((x) => walk(x, depth + 1, textMax)).concat(v.length > 60 ? [`[${v.length - 60} more]`] : []);
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 80)) out[k] = SECRET_KEY.test(k) && x != null && x !== "" ? "<secret>" : walk(x, depth + 1, textMax);
    return out;
  };
  for (const textMax of [60_000, 8_000, 1_000, 200]) {
    cutAny = false;
    const v = walk(s, 0, textMax) as Situation;
    if (JSON.stringify(v).length <= max) return cutAny ? { ...v, truncated: true } : v;
  }
  return { truncated: true, keys: Object.keys(s).slice(0, 40) };
}

let envKept: ProblemEnv | null = null;
/** Zeff's version and build, Node, the system, the time zone — read once. */
export function problemEnv(): ProblemEnv {
  if (envKept) return envKept;
  const read = (f: string) => {
    try {
      return fs.readFileSync(path.join(process.cwd(), f), "utf8");
    } catch {
      return "";
    }
  };
  let zeff = "";
  try {
    zeff = String(JSON.parse(read("package.json")).version ?? "");
  } catch {
    zeff = "";
  }
  const build = read(".next/BUILD_ID").trim();
  envKept = { zeff: zeff || "?", ...(build ? { build } : {}), node: process.version, platform: process.platform, arch: process.arch, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(process.env.LANG ? { lang: process.env.LANG } : {}) };
  return envKept;
}

function cleanDetail(d: ProblemInput["detail"] | undefined): ProblemDetail {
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
  if (d.sample) out.sample = redact(cut(d.sample, 800));
  // (a recorder that named its situation in a word: kept as such)
  const sit = typeof d.situation === "string" ? cleanSituation({ kind: d.situation }) : cleanSituation(d.situation);
  if (sit) out.situation = sit;
  if (d.env) out.env = d.env;
  if (d.seen?.length) out.seen = d.seen.slice(-SEEN_MAX);
  return out;
}

function cleanOwner(o: ProblemOwner | undefined): ProblemOwner | null {
  if (!o || !(OWNER_LAYERS as readonly string[]).includes(o.layer)) return null;
  return { layer: o.layer, ...(o.plugin ? { plugin: cut(o.plugin, 80) } : {}), ...(o.version ? { version: cut(o.version, 40) } : {}), ...(o.part ? { part: cut(o.part, 120) } : {}) };
}

/**
 * Text from outside, safe to keep and to show the assistant: what looks like a token, a key, a password or a session (long runs of
 * letters and digits, "Bearer …", a value under such a name) and e-mail addresses taken out.
 */
export function redact(text: string): string {
  return String(text ?? "")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/\b(bearer|basic|token)\s+[\w.~+/=-]{8,}/gi, "$1 <secret>")
    .replace(/("?(?:[\w-]*(?:token|secret|password|passwd|pwd|api[_-]?key|apikey|authorization|cookie|session)[\w-]*)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}&]+)/gi, "$1<secret>")
    .replace(/[A-Za-z0-9_\-+/=]{32,}/g, "<secret>");
}

type Raw = { id: number; kind: string; ref: string; title: string; href: string | null; error: string; detail: string; count: number; first_at: string; last_at: string; status: string; fix: string | null; returned: number; owner?: string | null };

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
  owner: cleanOwner(parse<ProblemOwner | undefined>(r.owner ?? null, undefined)),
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
  // (a moment of the framework or the connection — a tab of an older build, a load cut off — is no fault of the part: not kept)
  if (isTransientError(p.error)) return null;
  try {
    const d = table();
    const ref = cut(p.ref ?? "", 200);
    const error = cut(p.error, 2000) || "(no message)";
    const sig = signatureOf(p.kind, ref, error);
    const at = new Date().toISOString();
    // (the situation it failed in — the run's around it, what the recorder adds — and where: what a test reproduces it from)
    const around = currentSituation();
    const given = typeof p.detail?.situation === "string" ? { kind: p.detail.situation } : p.detail?.situation;
    const situation = around || given ? { ...(around ?? {}), ...(given ?? {}) } : undefined;
    const old = d.prepare("select id, status, detail, last_at from problems where signature = ?").get(sig) as { id: number; status: ProblemStatus; detail: string; last_at: string } | undefined;
    // (its last times' situations: the same failure from other inputs)
    const was = old ? parse<ProblemDetail>(old.detail, {}) : null;
    // (the time before this one joins them, smaller: this one is the problem's situation itself)
    const seen = [...(was?.seen ?? []), ...(was?.situation ? [{ at: old!.last_at, situation: cleanSituation(was.situation, 16_000)! }] : [])].slice(-SEEN_MAX);
    const detail = JSON.stringify(cleanDetail({ ...(p.detail ?? {}), ...(situation ? { situation } : {}), env: problemEnv(), ...(seen.length ? { seen } : {}) }));
    const owner = cleanOwner(p.owner);
    if (!old) {
      const r = d.prepare("insert into problems (kind, ref, title, href, error, detail, signature, first_at, last_at, owner) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(p.kind, ref, cut(p.title, 200) || p.kind, p.href ?? null, error, detail, sig, at, at, owner ? JSON.stringify(owner) : null);
      prune(d);
      return Number(r.lastInsertRowid);
    }
    const back = old.status === "fixed" || old.status === "gone";
    d.prepare(`update problems set count = count + 1, last_at = ?, error = ?, detail = ?, title = ?, href = coalesce(?, href), owner = coalesce(?, owner)${back ? ", status = 'open', returned = 1" : ""} where id = ?`).run(at, error, detail, cut(p.title, 200) || p.kind, p.href ?? null, owner ? JSON.stringify(owner) : null, old.id);
    return old.id;
  } catch {
    return null;
  }
}

/**
 * A page that was drawn again without failing (its route, as the page reports its use: "/jira", "/workspace/[id]", "/"): its problems
 * are over — kept as the route Next names ("/jira/page") or as the page itself.
 */
export function pageWentWell(route: string): void {
  const r = route.replace(/\/+$/, "") || "/";
  for (const ref of new Set([r, r === "/" ? "/page" : `${r}/page`])) partWentWell("page", ref);
}

/** The problems kept before transient errors were told apart (isTransientError): over — once, when the server starts. */
export function settleTransientProblems(): number {
  try {
    const d = table();
    const rows = d.prepare("select id, error from problems where status in ('open', 'fixing', 'developer')").all() as { id: number; error: string }[];
    const gone = rows.filter((r) => isTransientError(r.error));
    for (const r of gone) d.prepare("update problems set status = 'gone' where id = ?").run(r.id);
    return gone.length;
  } catch {
    return 0;
  }
}

/** A part that went well again: its open problems (and those fixed) are over — gone by themselves. */
export function partWentWell(kind: ProblemKind, ref: string): void {
  try {
    table().prepare(`update problems set status = 'gone',
      fix = case when status = 'fixed' and json_valid(fix) then
        case when json_extract(fix, '$.countAtChange') = count and json_extract(fix, '$.verifiedAt') is null
          then json_set(fix, '$.verifiedAt', ?) else fix end
        else fix end
      where kind = ? and ref = ? and status in ('open', 'fixed')`).run(new Date().toISOString(), kind, ref);
  } catch {
    // never fails the caller
  }
}

/**
 * An outside answer in a shape the part didn't expect (an API changed, a page was rebuilt): a problem of kind drift, with a short
 * sample of what came (redacted) — so whoever repairs the part sees what it has to read now. `part` is what read it ("jira.boards").
 */
export function noteDrift(d: { part: string; title: string; expected: string; got: unknown; href?: string | null; owner?: ProblemOwner }): number | null {
  let sample: string;
  try {
    sample = typeof d.got === "string" ? d.got : JSON.stringify(d.got, (_k, v) => (typeof v === "string" && v.length > 120 ? `${v.slice(0, 117)}…` : v));
  } catch {
    sample = String(d.got);
  }
  return recordProblem({ kind: "drift", ref: d.part, title: d.title, href: d.href ?? null, error: `Expected ${d.expected} — got another shape.`, detail: { sample: sample ?? "(nothing)" }, ...(d.owner ? { owner: d.owner } : {}) });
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

/** Recovery is per problem; recurrence is per change, including superseded attempts. */
export function repairMetrics() {
  const rows = table().prepare(`select first_at, status, count,
    (kind = 'other' and ref = 'kit-gap' and status in ('open', 'fixing', 'developer')) gap,
    json_extract(fix, '$.countAtChange') baseline, json_extract(fix, '$.verifiedAt') verified,
    json_extract(fix, '$.rolledBack') rolledBack
    from problems where fix is null or json_valid(fix)`).all() as {
      first_at: string; status: ProblemStatus; count: number; gap: number; baseline: number | null; verified: string | null; rolledBack: string | null;
    }[];
  const history = table().prepare(`select count(*) changes, coalesce(sum(h.regressed), 0) regressed
    from repair_history h join problems p on p.id = h.problem`).get() as { changes: number; regressed: number };
  let { changes, regressed } = history;
  const times: number[] = [];
  for (const row of rows) {
    if (row.baseline == null) continue;
    changes++;
    if (row.count > row.baseline) {
      regressed++;
      continue;
    }
    if (row.status !== "gone" || !row.verified || row.rolledBack) continue;
    const ms = Date.parse(row.verified) - Date.parse(row.first_at);
    if (ms >= 0) times.push(ms);
  }
  times.sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  return {
    problems: rows.length, changes, regressed, verified: times.length,
    openKitGaps: rows.filter((r) => r.gap).length,
    verifiedShare: rows.length ? times.length / rows.length : null,
    regressionShare: changes ? regressed / changes : null,
    medianToSuccessMs: times.length ? (times[mid] + times[Math.floor((times.length - 1) / 2)]) / 2 : null,
  };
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
    ...(p.owner ? ["", `- Owner: ${p.owner.layer}${p.owner.plugin ? ` · ${p.owner.plugin}${p.owner.version ? ` ${p.owner.version}` : ""}` : ""}${p.owner.part ? ` · ${p.owner.part}` : ""}`] : []),
    ...(p.detail.sample ? ["", "## What came (sample, redacted)", "```", p.detail.sample, "```"] : []),
    // (where, and in what situation — redacted, since a report may leave this computer: the developer reproduces it in a failing test first)
    ...(p.detail.env ? ["", "## Environment", `- Zeff ${p.detail.env.zeff}${p.detail.env.build ? ` (build ${p.detail.env.build})` : ""} · Node ${p.detail.env.node} · ${p.detail.env.platform}/${p.detail.env.arch} · ${p.detail.env.tz}${p.detail.env.lang ? ` · ${p.detail.env.lang}` : ""}`] : []),
    ...(p.detail.situation ? ["", "## Situation (redacted)", "```json", redact(cut(JSON.stringify(p.detail.situation, null, 1), 6000)), "```", "", "Reproduce it in a failing test first (red), then fix it (green)."] : []),
    ...(d ? ["", "## What the AI found", d.analysis, ...(d.where ? ["", `Where: ${d.where}`] : []), ...(d.suggestion ? ["", "## Suggested change", d.suggestion] : [])] : []),
  ].join("\n");
}
