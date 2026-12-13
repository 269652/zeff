import { getSqlite } from "@/db";
import { emitChange } from "@/lib/events";
import { createPage } from "../store";
import { normalizeFlow, type FlowDef, type FlowPermissions } from "./types";
import { grandfathered } from "./needs";
import { keepPartVersion } from "../part-versions";
import { partWentWell, recordProblem } from "@/lib/problems";

/**
 * Where flows live: each is a page of the Workspace (its title, its place in the tree — an app's flows under the app) with its
 * definition; its runs with their journal (what every node gave, so a run that waited goes on where it stopped) and their log;
 * the secrets flows use (API keys), which never leave the server: a run's log shows them as •••. Server only.
 */

/** (Set up once per connection: a schema statement each time — this runs several times a second — made SQLite prepare every query anew.) */
const setUp = new WeakSet<object>();
function db() {
  const d = getSqlite();
  if (setUp.has(d)) return d;
  d.exec(`
    create table if not exists ws_flows (page_id integer primary key, name text not null unique, def text not null, enabled integer not null default 1, last_run_at text, next_run_at text);
    create table if not exists ws_flow_runs (id integer primary key autoincrement, page_id integer not null, name text not null, trigger text not null, status text not null, input text not null default '{}', output text, error text, def text not null, journal text not null default '{}', log text not null default '[]', waiting text, wake_at text, dry integer not null default 0, started_at text not null, ended_at text);
    create index if not exists ws_flow_runs_page on ws_flow_runs (page_id, id);
    create index if not exists ws_flow_runs_waiting on ws_flow_runs (status, wake_at);
    create table if not exists ws_flow_secrets (name text primary key, value text not null, updated_at text not null);
    create table if not exists ws_flow_run_steps (id integer primary key autoincrement, run_id integer not null, kind text not null, key text, entry text not null);
    create index if not exists ws_flow_run_steps_run on ws_flow_run_steps (run_id, id);
  `);
  // (A run's sign of life — each step done keeps it: a run "running" that hasn't moved for long was cut off, and is taken up again.)
  if (!(d.prepare("pragma table_info(ws_flow_runs)").all() as { name: string }[]).some((c) => c.name === "touched_at")) d.exec("alter table ws_flow_runs add column touched_at text");
  keepWhatWasOpen(d);
  setUp.add(d);
  return d;
}

const keptIn = new Set<string>();

/**
 * Once per account, when commands came to be granted by name (needs.ts): the flows that are there keep the commands their steps name of
 * those every flow could run until then — written into their permissions, where you see them and can take them back. What they could
 * do, they can still do; a flow made afterwards asks. Marked in the database, so it happens once.
 */
function keepWhatWasOpen(d: ReturnType<typeof getSqlite>): void {
  if (keptIn.has(d.name)) return;
  keptIn.add(d.name);
  grandfatherFlows(d);
}

/** (The step itself, without the memory of having looked: the database's mark decides. Returns how many flows got something.) */
export function grandfatherFlows(d: ReturnType<typeof getSqlite>): number {
  d.exec("create table if not exists ws_flow_marks (name text primary key, at text not null)");
  if (d.prepare("select 1 from ws_flow_marks where name = 'commands-by-name'").get()) return 0;
  let n = 0;
  const rows = d.prepare("select page_id, def from ws_flows").all() as { page_id: number; def: string }[];
  d.transaction(() => {
    for (const r of rows) {
      let def: Record<string, unknown>;
      try {
        def = JSON.parse(r.def) as Record<string, unknown>;
      } catch {
        continue;
      }
      const perms = (def.permissions && typeof def.permissions === "object" ? def.permissions : {}) as FlowPermissions;
      const next = grandfathered(perms, def.nodes);
      if (!next) continue;
      d.prepare("update ws_flows set def = ? where page_id = ?").run(JSON.stringify({ ...def, permissions: next }), r.page_id);
      n++;
    }
    d.prepare("insert or ignore into ws_flow_marks (name, at) values ('commands-by-name', ?)").run(new Date().toISOString());
  })();
  return n;
}

export type Flow = FlowDef & { pageId: number; lastRunAt: string | null; nextRunAt: string | null };
type FRow = { page_id: number; name: string; def: string; enabled: number; last_run_at: string | null; next_run_at: string | null };

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

const toFlow = (r: FRow): Flow => {
  let def: FlowDef;
  try {
    def = normalizeFlow({ ...parse<object>(r.def, {}), name: r.name });
  } catch {
    def = { name: r.name, inputs: [], nodes: [], permissions: {}, triggers: [{ kind: "manual" }] };
  }
  return { ...def, enabled: !!r.enabled, pageId: r.page_id, lastRunAt: r.last_run_at, nextRunAt: r.next_run_at };
};

export function getFlow(pageId: number): Flow | null {
  const r = db().prepare("select * from ws_flows where page_id = ?").get(pageId) as FRow | undefined;
  return r ? toFlow(r) : null;
}

/** A flow by its name (or its page's id as text). */
export function flowByName(name: string): Flow | null {
  const id = Number(name);
  if (Number.isInteger(id) && id > 0) return getFlow(id);
  const r = db().prepare("select * from ws_flows where name = ?").get(name.trim().toLowerCase()) as FRow | undefined;
  return r ? toFlow(r) : null;
}

/** A flow as its row says it, parsed once for as long as the row is the same (the schedules ask for every flow several times a second). */
const parsed = new Map<string, Flow>();
const toFlowKept = (r: FRow): Flow => {
  const key = JSON.stringify([r.page_id, r.name, r.enabled, r.last_run_at, r.next_run_at, r.def]);
  let f = parsed.get(key);
  if (!f) {
    if (parsed.size > 2000) parsed.clear();
    f = toFlow(r);
    parsed.set(key, f);
  }
  return f;
};

/**
 * Every flow (not those in your templates, not archived). One query with the pages' few fields it needs (not each page whole), the way up
 * to a template walked once per page — the schedule and the watches ask this several times a second: it must not hold the server.
 */
export function listFlows(): (Flow & { title: string; parentId: number | null })[] {
  const d = db();
  const rows = d
    .prepare("select f.*, p.title as p_title, p.parent_id as p_parent, p.archived_at as p_archived from ws_flows f join ws_pages p on p.id = f.page_id order by f.name")
    .all() as (FRow & { p_title: string; p_parent: number | null; p_archived: string | null })[];
  // (inTemplates, with what it found on the way kept: the flows share their parents)
  const up = d.prepare("select parent_id, db_id, template from ws_pages where id = ?");
  const known = new Map<number, boolean>();
  const templated = (start: number): boolean => {
    const path: number[] = [];
    let id: number | null = start;
    let found = false;
    for (let i = 0; id && i < 50; i++) {
      const k = known.get(id);
      if (k !== undefined) {
        found = k;
        break;
      }
      path.push(id);
      const p = up.get(id) as { parent_id: number | null; db_id: number | null; template: number } | undefined;
      if (!p) break;
      if (p.template && p.db_id === null) {
        found = true;
        break;
      }
      id = p.db_id ?? p.parent_id;
    }
    for (const x of path) known.set(x, found);
    return found;
  };
  return rows.flatMap((r) => (r.p_archived || templated(r.page_id) ? [] : [{ ...toFlowKept(r), title: r.p_title, parentId: r.p_parent }]));
}

/**
 * Which events flows listen to: by event, the databases they are about ("*": any). Every flow counts — one switched off, archived or in a
 * template too: an event no flow listens to goes no further (fireFlowEvent), the full check (listFlows) is for the others — with 180
 * flows it took 9 ms, for each row a sync wrote. Worked out again when a flow is made, changed or removed here, for each database (an
 * account) on its own, and at least every 30 seconds (a flow written by another of Zeff's processes).
 */
const heardBy = new WeakMap<object, { at: number; events: Map<string, Set<unknown>> }>();
const flowsChanged = () => heardBy.delete(db());
export function flowsMayHear(event: string, dbId?: number): boolean {
  const d = db();
  let h = heardBy.get(d);
  if (!h || Date.now() - h.at > 30000) {
    const events = new Map<string, Set<unknown>>();
    for (const r of d.prepare("select * from ws_flows").all() as FRow[])
      for (const t of toFlowKept(r).triggers) {
        if (t.kind !== "event") continue;
        const dbs = events.get(t.event) ?? new Set<unknown>();
        dbs.add(t.db || "*");
        events.set(t.event, dbs);
      }
    h = { at: Date.now(), events };
    heardBy.set(d, h);
  }
  const dbs = h.events.get(event);
  return !!dbs && (dbs.has("*") || (dbId !== undefined && dbs.has(dbId)));
}

const stored = (f: FlowDef) => JSON.stringify({ ...f, name: undefined, enabled: undefined });

/** A new flow: its page (under `parentId`) and its definition. The name must be free. */
export function createFlow(raw: unknown, parentId: number | null = null): Flow {
  const def = normalizeFlow(raw);
  if (flowByName(def.name)) throw new Error(`There is a flow named “${def.name}” already.`);
  const page = createPage({ parentId, title: def.title || def.name, icon: def.lookup ? "🔎" : "⚡" });
  db().prepare("insert into ws_flows (page_id, name, def, enabled) values (?, ?, ?, ?)").run(page, def.name, stored(def), def.enabled === false ? 0 : 1);
  flowsChanged();
  emitChange("workspace");
  return getFlow(page)!;
}

/** An existing page made a flow (a package installed: the page is made first). The name must be free. */
export function adoptFlow(pageId: number, raw: unknown): Flow {
  const def = normalizeFlow(raw);
  if (flowByName(def.name)) throw new Error(`There is a flow named “${def.name}” already.`);
  if (getFlow(pageId)) throw new Error("This page is a flow already.");
  db().prepare("insert into ws_flows (page_id, name, def, enabled) values (?, ?, ?, ?)").run(pageId, def.name, stored(def), def.enabled === false ? 0 : 1);
  flowsChanged();
  emitChange("workspace");
  return getFlow(pageId)!;
}

/** A flow's definition replaced (its name may change, if the new one is free). */
export function saveFlow(pageId: number, raw: unknown): Flow {
  const cur = getFlow(pageId);
  if (!cur) throw new Error("This page is no flow.");
  const def = normalizeFlow(raw);
  const other = flowByName(def.name);
  if (other && other.pageId !== pageId) throw new Error(`There is a flow named “${def.name}” already.`);
  // The definition it had: a version to go back to (part-versions.ts).
  const was = db().prepare("select name, def, enabled from ws_flows where page_id = ?").get(pageId) as { name: string; def: string; enabled: number };
  if (was.def !== stored(def) || was.name !== def.name || !!was.enabled !== (def.enabled !== false)) keepPartVersion("flow", pageId, { ...parse<object>(was.def, {}), name: was.name, enabled: !!was.enabled });
  db().prepare("update ws_flows set name = ?, def = ?, enabled = ?, next_run_at = null where page_id = ?").run(def.name, stored(def), def.enabled === false ? 0 : 1, pageId);
  flowsChanged();
  emitChange("workspace");
  return getFlow(pageId)!;
}

/** How often a sync flow runs by itself (the Sync settings page): its schedule trigger every `minutes` (its hours kept) — 0: only by hand. */
export function setSyncFlowMinutes(name: string, minutes: number): void {
  const f = flowByName(name);
  if (!f) throw new Error(`There is no flow “${name}”.`);
  const had = f.triggers.find((x) => x.kind === "schedule");
  const rest = f.triggers.filter((x) => x.kind !== "schedule");
  const triggers = minutes > 0 ? [...rest, { ...(had ?? {}), kind: "schedule" as const, everyMinutes: Math.max(5, Math.min(10080, Math.round(minutes))) }] : rest;
  saveFlow(f.pageId, { ...f, triggers: triggers.length ? triggers : [{ kind: "manual" as const }] });
}

/** A database a flow made is one it may write: added to its permissions (seen and taken back in the Studio). */
export function grantWrite(name: string, dbId: number): void {
  const f = flowByName(name);
  if (!f) return;
  const w = f.permissions.write;
  if (w === "all" || (Array.isArray(w) && w.includes(dbId))) return;
  const def = { ...f, permissions: { ...f.permissions, write: [...(Array.isArray(w) ? w : []), dbId] } };
  db().prepare("update ws_flows set def = ? where page_id = ?").run(stored(def), f.pageId);
}

export function deleteFlow(pageId: number): void {
  db().prepare("delete from ws_flows where page_id = ?").run(pageId);
  flowsChanged();
}

export function setFlowNextRun(pageId: number, at: string | null): void {
  db().prepare("update ws_flows set next_run_at = ? where page_id = ?").run(at, pageId);
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export type RunStatus = "running" | "waiting" | "done" | "failed" | "cancelled";
export type LogEntry = { key: string; node: string; kind: string; label?: string; action?: string; status: "ok" | "failed" | "skipped" | "waiting" | "dry"; ms: number; input?: unknown; output?: unknown; error?: string; logs?: string[]; at: string; depth: number };
export type Journal = Record<string, { output: unknown; at: string; until?: string }>;
export type Waiting = { key: string; kind: "approve" | "wait" | "ask"; title?: string; text?: string; options?: string[]; until?: string; fields?: import("./types").AskField[]; /** The question (asks.ts) it waits for. */ askId?: number; expiresMinutes?: number };
export type FlowRun = { id: number; pageId: number; name: string; trigger: unknown; status: RunStatus; input: Record<string, unknown>; output: unknown; error: string | null; def: FlowDef; journal: Journal; log: LogEntry[]; waiting: Waiting | null; wakeAt: string | null; dry: boolean; startedAt: string; endedAt: string | null };
type RRow = { id: number; page_id: number; name: string; trigger: string; status: string; input: string; output: string | null; error: string | null; def: string; journal: string; log: string; waiting: string | null; wake_at: string | null; dry: number; started_at: string; ended_at: string | null };

/**
 * A running run's steps kept since its journal and log were last written whole (keepRunProgress): its journal's entries ("j", by key —
 * the last one wins) and its log's ("l", in order). Read into the run, as if they were written whole; a run that waits or ended has none.
 */
function withSteps(run: FlowRun): FlowRun {
  if (run.status !== "running") return run;
  const steps = db().prepare("select kind, key, entry from ws_flow_run_steps where run_id = ? order by id").all(run.id) as { kind: string; key: string | null; entry: string }[];
  if (!steps.length) return run;
  const log = [...run.log];
  for (const st of steps) {
    const e = parse<unknown>(st.entry, null);
    if (e === null) continue;
    if (st.kind === "j" && st.key) run.journal[st.key] = e as Journal[string];
    else if (st.kind === "l") log.push(e as LogEntry);
  }
  // (as the engine keeps it: the last 2000)
  run.log = log.length > 2000 ? log.slice(-2000) : log;
  return run;
}

const toRun = (r: RRow): FlowRun => withSteps({
  id: r.id,
  pageId: r.page_id,
  name: r.name,
  trigger: parse<unknown>(r.trigger, { kind: "manual" }),
  status: r.status as RunStatus,
  input: parse<Record<string, unknown>>(r.input, {}),
  output: parse<unknown>(r.output, null),
  error: r.error,
  def: parse<FlowDef>(r.def, { name: r.name, inputs: [], nodes: [], permissions: {}, triggers: [] }),
  journal: parse<Journal>(r.journal, {}),
  log: parse<LogEntry[]>(r.log, []),
  waiting: parse<Waiting | null>(r.waiting, null),
  wakeAt: r.wake_at,
  dry: !!r.dry,
  startedAt: r.started_at,
  endedAt: r.ended_at,
});

export function startFlowRun(flow: { pageId: number; name: string; def: FlowDef }, trigger: unknown, input: Record<string, unknown>, dry: boolean): number {
  const at = new Date().toISOString();
  const r = db().prepare("insert into ws_flow_runs (page_id, name, trigger, status, input, def, dry, started_at) values (?, ?, ?, 'running', ?, ?, ?, ?)").run(flow.pageId, flow.name, JSON.stringify(trigger), JSON.stringify(input), JSON.stringify(flow.def), dry ? 1 : 0, at);
  if (!dry) db().prepare("update ws_flows set last_run_at = ? where page_id = ?").run(at, flow.pageId);
  return Number(r.lastInsertRowid);
}

export function saveFlowRun(id: number, v: { status: RunStatus; journal: Journal; log: LogEntry[]; output?: unknown; error?: string | null; waiting?: Waiting | null; wakeAt?: string | null }): void {
  const ended = v.status === "done" || v.status === "failed" || v.status === "cancelled";
  const d = db();
  d.prepare("update ws_flow_runs set status = ?, journal = ?, log = ?, output = ?, error = ?, waiting = ?, wake_at = ?, ended_at = ?, touched_at = ? where id = ?").run(
    v.status,
    JSON.stringify(v.journal),
    JSON.stringify(v.log),
    v.output === undefined ? null : JSON.stringify(v.output),
    v.error ?? null,
    v.waiting ? JSON.stringify(v.waiting) : null,
    v.wakeAt ?? null,
    ended ? new Date().toISOString() : null,
    new Date().toISOString(),
    id,
  );
  // (written whole: the steps kept one by one are in it now)
  d.prepare("delete from ws_flow_run_steps where run_id = ?").run(id);
  if (v.status === "running") markKept(id, v.journal, v.log);
  else keptOf.delete(id);
  if (v.status === "failed" || v.status === "done") noteProblem(id, v);
  emitChange("workspace");
}

/**
 * A run that failed is a problem of its flow (lib/problems: with the step and its log, for the AI to repair); one that went well ends them. A dry run is neither.
 * A sync flow that ran to its end but says it didn't work (its output's ok: false — a sign-in gone, a source that answered wrong) is a
 * problem of its sync step: it ran, but nothing came in.
 */
function noteProblem(id: number, v: { status: RunStatus; log: LogEntry[]; error?: string | null; output?: unknown }): void {
  const r = db().prepare("select page_id, name, dry from ws_flow_runs where id = ?").get(id) as { page_id: number; name: string; dry: number } | undefined;
  if (!r || r.dry) return;
  const ref = `${r.page_id}:${r.name}`;
  if (v.status === "done") {
    partWentWell("flow", ref);
    const out = v.output && typeof v.output === "object" ? (v.output as { ok?: unknown; message?: unknown }) : null;
    const sync = getFlow(r.page_id)?.sync;
    if (!sync) return;
    if (out?.ok === false) {
      const message = typeof out.message === "string" && out.message.trim() ? out.message : "It ran, but said it didn't work (ok: false).";
      // (a sync stopped by hand is no problem)
      if (message.trim() !== "Stopped.")
        recordProblem({ kind: "sync", ref: `flow:${r.name}`, title: `Sync “${sync.label}” didn't work`, href: `/studio?flow=${r.page_id}`, error: message, detail: { runId: id, note: `The sync flow ${r.name} ended with ok: false.` } });
    } else partWentWell("sync", `flow:${r.name}`);
    return;
  }
  const failed = [...v.log].reverse().find((e) => e.status === "failed");
  recordProblem({
    kind: "flow",
    ref,
    title: `Flow “${r.name}” failed${failed ? ` at “${failed.label || failed.node}”` : ""}`,
    href: `/studio?flow=${r.page_id}`,
    error: v.error || failed?.error || "failed",
    detail: { runId: id, ...(failed ? { node: `${failed.label || failed.node}${failed.action ? ` (${failed.action})` : ""}`, ...(failed.logs?.length ? { logs: failed.logs } : {}) } : {}) },
  });
}

/**
 * What of a running run's journal and log this process has kept already (by the entries themselves): a step then writes only what is new,
 * one row each (ws_flow_run_steps) — writing the whole journal at every step made a run with large outputs slower with every step (its
 * journal written again and again). Read back with the run (withSteps); written whole, and the steps cleared, whenever the run is saved.
 */
type Kept = { journal: Journal; log: LogEntry[]; entries: Map<string, unknown>; logged: WeakSet<object> };
const keptOf = new Map<number, Kept>();
function markKept(id: number, journal: Journal, log: LogEntry[]): void {
  // (Runs forgotten — a process that ran thousands — only write whole at their next step.)
  if (keptOf.size > 500) keptOf.clear();
  keptOf.set(id, { journal, log, entries: new Map(Object.entries(journal)), logged: new WeakSet(log) });
}

/**
 * A step done, kept at once (the run's journal and log, its sign of life) — so a run cut off (Zeff stopped, crashed, the computer slept)
 * is taken up again where it was: what was done is read from the journal, not done twice (engine.ts resumeCutOffRuns).
 */
export function keepRunProgress(id: number, journal: Journal, log: LogEntry[]): void {
  const d = db();
  const kept = keptOf.get(id);
  if (!kept || kept.journal !== journal || kept.log !== log) {
    // (The first step this process keeps of the run — or of the run read anew: written whole; from then on only what is new.)
    const changed = d.prepare("update ws_flow_runs set journal = ?, log = ?, touched_at = ? where id = ? and status = 'running'").run(JSON.stringify(journal), JSON.stringify(log), new Date().toISOString(), id).changes;
    if (!changed) return;
    d.prepare("delete from ws_flow_run_steps where run_id = ?").run(id);
    markKept(id, journal, log);
    return;
  }
  // (What is new: a journal entry not kept as it is now — the entries are replaced, never changed in place — and the log's entries after
  // the last one kept. A run ended or cancelled meanwhile takes nothing more.)
  if (!d.prepare("update ws_flow_runs set touched_at = ? where id = ? and status = 'running'").run(new Date().toISOString(), id).changes) return;
  const add = d.prepare("insert into ws_flow_run_steps (run_id, kind, key, entry) values (?, ?, ?, ?)");
  for (const [key, e] of Object.entries(journal)) {
    if (kept.entries.get(key) === e) continue;
    add.run(id, "j", key, JSON.stringify(e));
    kept.entries.set(key, e);
  }
  let from = log.length;
  while (from > 0 && !kept.logged.has(log[from - 1])) from--;
  for (let i = from; i < log.length; i++) {
    add.run(id, "l", null, JSON.stringify(log[i]));
    kept.logged.add(log[i]);
  }
}

/** The runs cut off: "running", without a sign of life for `quietMs` (a step running in another of Zeff's processes keeps it fresh). */
export function cutOffRuns(quietMs: number, now = new Date()): FlowRun[] {
  const before = new Date(now.getTime() - quietMs).toISOString();
  return (db().prepare("select * from ws_flow_runs where status = 'running' and coalesce(touched_at, started_at) < ? order by coalesce(touched_at, started_at) limit 200").all(before) as RRow[]).map(toRun);
}

export const getFlowRun = (id: number): FlowRun | null => {
  const r = db().prepare("select * from ws_flow_runs where id = ?").get(id) as RRow | undefined;
  return r ? toRun(r) : null;
};

export function flowRuns(pageId: number, limit = 20, beforeId?: number): FlowRun[] {
  return (db().prepare("select * from ws_flow_runs where page_id = ? and id < ? order by id desc limit ?").all(pageId, beforeId ?? Number.MAX_SAFE_INTEGER, limit) as RRow[]).map(toRun);
}

/** A flow's last runs are always kept in full (what its page shows). */
export const KEEP_RUNS_PER_FLOW = 20;
/** Beyond those: a run that went through is kept this many days, one that failed or was stopped this many. */
export const KEEP_DONE_RUN_DAYS = 3;
export const KEEP_FAILED_RUN_DAYS = 14;

/**
 * The old runs removed: a run keeps its whole record (the definition it ran, every step's input and output) — a flow by the clock
 * fills hundreds of megabytes in weeks. Kept: every flow's last 20, a finished run for 3 days, a failed or stopped one for 14, and
 * any that still runs or waits. That a flow ran, when, how long and whether it failed stays longer where it is small (lib/usage).
 * How many were removed.
 */
export function pruneFlowRuns(now = new Date()): number {
  const before = (days: number) => new Date(now.getTime() - days * 864e5).toISOString();
  // (Steps of a run that isn't running are in its journal already — left over only when Zeff stopped while saving it.)
  db().prepare("delete from ws_flow_run_steps where run_id not in (select id from ws_flow_runs where status = 'running')").run();
  return db()
    .prepare(
      `delete from ws_flow_runs where status not in ('running', 'waiting')
         and coalesce(ended_at, started_at) < case when status = 'done' then ? else ? end
         and id not in (select id from (select id, row_number() over (partition by page_id order by id desc) rn from ws_flow_runs) where rn <= ?)`,
    )
    .run(before(KEEP_DONE_RUN_DAYS), before(KEEP_FAILED_RUN_DAYS), KEEP_RUNS_PER_FLOW).changes;
}

/** How a flow's newest run ended — without its journal, log and definition (often megabytes), which the sync's overview doesn't show. */
export function lastFlowRun(pageId: number): Pick<FlowRun, "status" | "output" | "error" | "startedAt" | "endedAt"> | null {
  const r = db().prepare("select status, output, error, started_at, ended_at from ws_flow_runs where page_id = ? order by id desc limit 1").get(pageId) as Pick<RRow, "status" | "output" | "error" | "started_at" | "ended_at"> | undefined;
  return r ? { status: r.status as RunStatus, output: parse<unknown>(r.output, null), error: r.error, startedAt: r.started_at, endedAt: r.ended_at } : null;
}

/** The runs that wait for you (an approval, a question), newest first. */
export function waitingRuns(): FlowRun[] {
  return (db().prepare("select * from ws_flow_runs where status = 'waiting' and json_extract(waiting, '$.kind') in ('approve', 'ask') order by id desc limit 200").all() as RRow[]).map(toRun);
}

/** A flow's runs that wait at this node (a question asked again replaces the one still open). */
export function waitingAt(pageId: number, key: string, except: number): FlowRun[] {
  return (db().prepare("select * from ws_flow_runs where page_id = ? and status = 'waiting' and json_extract(waiting, '$.key') = ? and id != ?").all(pageId, key, except) as RRow[]).map(toRun);
}

/** The runs whose wait is over. */
export function dueRuns(now = new Date()): FlowRun[] {
  return (db().prepare("select * from ws_flow_runs where status = 'waiting' and wake_at is not null and wake_at <= ? order by id limit 50").all(now.toISOString()) as RRow[]).map(toRun);
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export function setSecret(name: string, value: string): void {
  if (!SECRET_NAME.test(name)) throw new Error("A secret's name is capitals, digits and _ (TMDB_KEY).");
  if (!value) db().prepare("delete from ws_flow_secrets where name = ?").run(name);
  else db().prepare("insert into ws_flow_secrets (name, value, updated_at) values (?, ?, ?) on conflict(name) do update set value = excluded.value, updated_at = excluded.updated_at").run(name, value, new Date().toISOString());
}

/** The secrets' names (never their values), with when they were set. */
export const secretNames = (): { name: string; updatedAt: string }[] => (db().prepare("select name, updated_at from ws_flow_secrets order by name").all() as { name: string; updated_at: string }[]).map((r) => ({ name: r.name, updatedAt: r.updated_at }));

/** Every secret — for a run only (server side). */
export const secretValues = (): Record<string, string> => Object.fromEntries((db().prepare("select name, value from ws_flow_secrets").all() as { name: string; value: string }[]).map((r) => [r.name, r.value]));
