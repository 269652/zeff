"use server";

import { run } from "./shared";

// ---------------------------------------------------------------------------
// Flows (flows/): what a view's run= and <data> call, what the Studio edits and runs, the lifecycles' transitions
// ---------------------------------------------------------------------------

const MAX_INPUT = 200_000;

/** The Workspace page this was asked from (its number; "" none) — noted with the use: lib/usage/page-ref.ts. */
const fromPage = async (): Promise<string> => (await import("@/lib/usage/page-ref")).requestPageRef();

function inputOf(raw: unknown): Record<string, unknown> {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (JSON.stringify(o).length > MAX_INPUT) throw new Error("The input is too large.");
  return o;
}

/** A flow run by its name — a view's button (run="…") or <data>. Its output; `row`: the row the button stands in. */
export async function runFlowAction(name: string, input: Record<string, unknown> = {}, opts: { row?: number; dry?: boolean; /** Without a click (a view's <data>): noted as the view's reading, not as yours (lib/usage). */ auto?: boolean } = {}) {
  return run(async () => {
    const { runFlow } = await import("../flows/engine");
    const { timed } = await import("../perf");
    const page = await fromPage();
    return timed(`flow ${String(name)}`, () => runFlow(String(name), inputOf(input), { trigger: { kind: "button" }, ...(Number(opts.row) > 0 ? { row: Number(opts.row) } : {}), dry: opts.dry === true, ...(opts.auto === true ? { via: "view" } : {}), page }));
  });
}

/**
 * A card of a mirrored board (flows/mirror-actions.ts: a board elsewhere — a GitHub project's, Trello's) dropped into another column: the
 * mirror's move flow run, by your drag as a button's run= is by your click, with the card's key, the column's name and the one it came
 * from. Only a flow allowed to keep that mirror (its store permission) is run. It moves the card where it lives; the next sync shows it.
 */
export async function moveMirroredCardAction(rowId: number, toOptionId: string) {
  return run(async () => {
    const ws = await import("../store");
    const { t } = await import("@/lib/i18n/server");
    const row = ws.getPage(Number(rowId));
    const dbId = row?.dbId ?? null;
    const meta = dbId ? await (await import("../flows/mirror-actions")).mirrorMeta(dbId) : null;
    if (!row || !dbId || !meta?.move) throw new Error(t("This card isn't on a mirrored board whose cards can be moved."));
    const prop = ws.getDatabase(dbId)?.schema.properties.find((p) => p.id === meta.move!.prop);
    const column = prop?.options?.find((o) => o.id === String(toOptionId))?.name;
    if (!prop || !column) throw new Error(t("That column isn't one of the board's."));
    const had = row.props[prop.id];
    const from = prop.options?.find((o) => o.id === (Array.isArray(had) ? had[0] : had))?.name ?? null;
    const flow = (await import("../flows/store")).flowByName(meta.move.flow);
    if (!flow || !(flow.permissions?.store ?? []).includes(meta.name)) throw new Error(t("The board's move flow “{flow}” isn't there, or may not keep this board.", { flow: meta.move.flow }));
    const { runFlow } = await import("../flows/engine");
    const r = await runFlow(meta.move.flow, { key: String(row.props[meta.key] ?? ""), column, from, row: row.id, part: meta.part }, { trigger: { kind: "button" }, row: row.id, page: await fromPage() });
    if (r.status !== "done") throw new Error(r.error ?? t("The move failed."));
    const out = r.output && typeof r.output === "object" ? (r.output as Record<string, unknown>) : {};
    return { message: typeof out.message === "string" && out.message ? out.message : t("Moved to “{column}”.", { column }) };
  });
}

/**
 * A lambda run by its name for a view (<data lambda="…">): a function lambda — a plugin's or yours — with the view's values as its event;
 * its result as a flow's output. Lambdas only read (their own sandbox: lambdas/run.ts), so a view may ask one like a flow.
 */
export async function runLambdaAction(name: string, input: Record<string, unknown> = {}) {
  return run(async () => {
    const { getLambda } = await import("../lambdas/store");
    const l = getLambda(String(name));
    if (!l) throw new Error(`There is no lambda “${String(name)}”.`);
    if (l.manifest.kind !== "function") throw new Error(`“${l.manifest.name}” is a lookup, not a function.`);
    const { runLambda } = await import("../lambdas/run");
    const { timed } = await import("../perf");
    const page = await fromPage();
    const r = await timed(`lambda ${String(name)}`, () => runLambda(l, inputOf(input), { via: "view", page }));
    return r.ok ? { status: "done" as const, output: r.result, error: null } : { status: "failed" as const, output: null, error: r.error };
  });
}

/**
 * One of Zeff's own actions done by you from a view's button (<button do="…">): only those that say a button may (their `view`;
 * os/rights.ts) — with your authority, as the built-in views' buttons act, so no flow permission is asked. Its answer.
 */
export async function runUserAction(name: string, input: Record<string, unknown> = {}, opts: { /** Without a click (<data do>): only what a view may do by itself. */ auto?: boolean } = {}) {
  return run(async () => {
    const { doViewAction } = await import("../flows/view-actions");
    return { output: await doViewAction(String(name), inputOf(input), { auto: opts.auto === true, ref: await fromPage() }) };
  });
}

/** Mails, letters, appointments by their refs as a todo's sources are shown (<sources>): those found, in the order asked. */
export async function sourceCardsAction(refs: string[]) {
  return run(async () => {
    const wanted = (Array.isArray(refs) ? refs : []).map(String).slice(0, 200);
    if (!wanted.length) return { sources: [] as import("@/lib/todos/shared").TodoSource[] };
    const { todoSources } = await import("@/lib/todos/sources");
    const found = todoSources([{ refs: wanted } as unknown as import("@/lib/todos/shared").TodoView], []);
    return { sources: wanted.map((r) => found[r]).filter((s): s is import("@/lib/todos/shared").TodoSource => !!s) };
  });
}

/**
 * The context of todos, for <sources todo=…>: per todo what it came from (comments, messages, mails, merge requests …) and the notes on it (yours, the runs'
 * reports, those of the todos before it) — what the todo's "Context" fold shows. Settings → Todos may hide it (then nothing).
 */
export async function todoContextsAction(ids: number[]) {
  return run(async () => {
    const want = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 300);
    const { getTodoDisplayOff } = await import("@/lib/todo-display-store");
    const { areaOn } = await import("@/lib/todo-display");
    type Ctx = { sources: import("@/lib/todos/shared").TodoSource[]; notes: import("@/lib/todos/shared").TodoUserNote[]; knowledge: import("@/plugins/knowledge/shared").TodoKnowledge | null };
    const off = getTodoDisplayOff();
    if (!want.length) return { contexts: {} as Record<number, Ctx> };
    const { todosByIds } = await import("@/lib/todos/store");
    const { withAlternatives } = await import("@/lib/todos/alternatives");
    const { todoSources } = await import("@/lib/todos/sources");
    const { sourcesOf } = await import("@/lib/todos/shared");
    const { lastGoodRun, latestRun } = await import("@/lib/runs/store");
    const latest = latestRun();
    const tickets = (latest?.status === "ok" ? latest : lastGoodRun())?.tickets ?? [];
    const list = withAlternatives([...todosByIds(want).values()]);
    const all = todoSources(list, tickets);
    // The knowledge the Wissens-Zuordnung picked for each (as Settings → Todos lets it show: which kinds, entities, links).
    const { kindOfPage, kindOn } = await import("@/lib/todo-display");
    const { entitiesFor, pagesFor } = await import("@/plugins/knowledge/shared");
    const knowledgeOn = (await import("@/plugins/state")).isInstalled("knowledge") && areaOn(off, "knowledge");
    const knowledgeOf = (t: (typeof list)[number]) => {
      if (!knowledgeOn || !t.knowledge) return null;
      const pages = pagesFor(t.knowledge.pages, t.id).filter((x) => kindOn(off, kindOfPage(x)));
      const entities = off.includes("entities") ? [] : entitiesFor(t.knowledge.entities, pages);
      const links = off.includes("links") ? [] : (t.knowledge.links ?? []);
      const repo = off.includes("links") ? undefined : t.knowledge.repo;
      return pages.length || entities.length || links.length || repo ? { ...t.knowledge, pages, entities, links, repo } : null;
    };
    const context = areaOn(off, "context");
    return { contexts: Object.fromEntries(list.map((t): [number, Ctx] => [t.id, { sources: context ? sourcesOf(t.refs, all) : [], notes: context ? [...t.userNotes, ...(t.relatedNotes ?? [])] : [], knowledge: knowledgeOf(t) }])) };
  });
}

/** Every flow (name, title, inputs, whether it is a lookup), for the Studio and a template's checks. */
export async function listFlowsAction() {
  return run(async () => ({ flows: (await import("../flows/store")).listFlows().map((f) => ({ pageId: f.pageId, parentId: f.parentId, name: f.name, title: f.title, description: f.description ?? "", inputs: f.inputs, lookup: !!f.lookup, enabled: f.enabled !== false, triggers: f.triggers, lastRunAt: f.lastRunAt })) }));
}

export async function getFlowAction(pageId: number) {
  return run(async () => {
    const f = (await import("../flows/store")).getFlow(Number(pageId));
    if (!f) throw new Error("This page is no flow.");
    return { flow: f };
  });
}

/** A flow as the Studio saves it: with the commands its steps name and it doesn't hold among what it asks for (flows/asks.ts) — its page then offers to grant them. */
const asking = async (def: unknown) => (def && typeof def === "object" ? (await import("../flows/asks")).withAskedCommands(def as { nodes?: unknown }) : def);

export async function createFlowAction(def: unknown, parentId: number | null = null) {
  return run(async () => ({ flow: (await import("../flows/store")).createFlow(await asking(def), parentId === null ? null : Number(parentId)) }));
}

export async function saveFlowAction(pageId: number, def: unknown) {
  return run(async () => ({ flow: (await import("../flows/store")).saveFlow(Number(pageId), await asking(def)) }));
}

/** A flow's runs, newest first (the run console). */
export async function flowRunsAction(pageId: number, beforeId?: number) {
  return run(async () => ({ runs: (await import("../flows/store")).flowRuns(Number(pageId), 20, beforeId === undefined ? undefined : Number(beforeId)) }));
}

export async function flowRunAction(runId: number) {
  return run(async () => ({ run: (await import("../flows/store")).getFlowRun(Number(runId)) }));
}

/** The runs that wait for your approval. */
export async function waitingFlowRunsAction() {
  return run(async () => ({ runs: (await import("../flows/store")).waitingRuns().map((r) => ({ id: r.id, name: r.name, pageId: r.pageId, waiting: r.waiting, startedAt: r.startedAt })) }));
}

export async function resumeFlowRunAction(runId: number, choice: string, note?: string) {
  return run(async () => (await import("../flows/engine")).resumeFlowRun(Number(runId), { choice: String(choice), ...(note ? { note: String(note).slice(0, 2000) } : {}) }));
}

export async function cancelFlowRunAction(runId: number) {
  return run(async () => ((await import("../flows/engine")).cancelFlowRun(Number(runId)), {}));
}

/** What a flow's nodes can call: the actions with their inputs, and the filters of the expressions. */
export async function flowCatalogAction() {
  return run(async () => {
    const { declaredCatalog } = await import("../flows/declare");
    const { FLOW_FILTERS } = await import("../flows/expr");
    return { actions: declaredCatalog(), filters: Object.fromEntries(Object.entries(FLOW_FILTERS).map(([k, v]) => [k, v.what])) };
  });
}

/** The secrets' names (never their values). */
export async function flowSecretsAction() {
  return run(async () => ({ secrets: (await import("../flows/store")).secretNames() }));
}

/** A secret set (an empty value removes it). */
export async function setFlowSecretAction(name: string, value: string) {
  return run(async () => ((await import("../flows/store")).setSecret(String(name).trim(), String(value)), {}));
}

/** A row takes a transition of its lifecycle (a button with transition="…"). */
export async function takeTransitionAction(rowId: number, transition: string, note?: string) {
  return run(async () => (await import("../flows/lifecycle")).takeTransition(Number(rowId), String(transition), { by: "you", ...(note ? { note: String(note).slice(0, 2000) } : {}) }));
}

/** A row's transitions now (which can be taken, why not) and its way so far. */
export async function rowLifecycleAction(rowId: number) {
  return run(async () => {
    const { getPage, rowsOf } = await import("../store");
    const page = getPage(Number(rowId));
    const d = page?.dbId ? rowsOf(page.dbId) : null;
    const row = d?.rows.find((r) => r.id === Number(rowId));
    if (!d || !row || !d.schema.lifecycle) return { transitions: [], history: [] };
    const { transitionsOf, rowHistory } = await import("../flows/lifecycle");
    // (The states and transitions by their names, as they read now.)
    const lc = d.schema.lifecycle;
    const opts = d.schema.properties.find((p) => p.id === lc.field)?.options ?? [];
    const state = (id: string | null) => (id ? (opts.find((o) => o.id === id)?.name ?? id) : null);
    const named = (id: string | null) => (id ? (lc.transitions.find((x) => x.id === id)?.name ?? id) : null);
    return { transitions: transitionsOf(d.schema, row), history: rowHistory(row.id).map((h) => ({ ...h, from: state(h.from), to: state(h.to) ?? h.to, transition: named(h.transition) })) };
  });
}

/** The databases with a status or select field (the lifecycles' editor): their fields' options, their lifecycle. */
export async function lifecycleDatabasesAction() {
  return run(async () => {
    const { tree, getDatabase } = await import("../store");
    const dbs = tree()
      .filter((p) => p.kind === "database" && !p.system)
      .flatMap((p) => {
        const s = getDatabase(p.id)?.schema;
        if (!s) return [];
        const fields = s.properties.filter((q) => q.type === "status" || q.type === "select").map((q) => ({ id: q.id, name: q.name, options: (q.options ?? []).map((o) => ({ id: o.id, name: o.name, color: o.color })) }));
        return fields.length ? [{ id: p.id, title: p.title || "", icon: p.icon ?? "", fields, props: s.properties.map((q) => ({ id: q.id, name: q.name, type: q.type })), lifecycle: s.lifecycle ?? null }] : [];
      });
    return { databases: dbs };
  });
}

/** A database's lifecycle set (null: none). */
export async function saveLifecycleAction(dbId: number, lifecycle: unknown) {
  return run(async () => {
    const { getDatabase, updateSchema } = await import("../store");
    const d = getDatabase(Number(dbId));
    if (!d) throw new Error("There is no such database.");
    const { lifecycle: _was, ...rest } = d.schema;
    const saved = updateSchema(Number(dbId), lifecycle ? { ...rest, lifecycle: lifecycle as never } : rest);
    if (lifecycle && !saved.lifecycle) throw new Error("The lifecycle needs a status or select field.");
    return { lifecycle: saved.lifecycle ?? null };
  });
}

/** A flow put away (its page to the trash; it can be brought back). */
export async function archiveFlowAction(pageId: number) {
  return run(async () => {
    const { archivePage } = await import("../store");
    archivePage(Number(pageId));
    return {};
  });
}

/** A flow's problems (unknown actions, missing inputs, broken expressions) — shown while it is edited. */
export async function checkFlowAction(def: unknown) {
  return run(async () => {
    const { normalizeFlow } = await import("../flows/types");
    const { checkFlow } = await import("../flows/check");
    return { problems: checkFlow(normalizeFlow(def)) };
  });
}

/** Every database (a flow's write permission, an event trigger). */
export async function flowDatabasesAction() {
  return run(async () => {
    const { tree } = await import("../store");
    return { databases: tree().filter((p) => p.kind === "database" && !p.system).map((p) => ({ id: p.id, title: p.title || "", icon: p.icon ?? "" })) };
  });
}

/** What waits for you now: the questions to you (a flow's, an agent's, an approval) — the card on every page shows them. */
export async function pendingAsksAction() {
  return run(async () => {
    const { openAsks } = await import("../asks");
    return { asks: openAsks().slice(0, 10).map((a) => ({ id: a.id, from: a.from, source: a.source.kind, title: a.title, text: a.text, fields: a.fields, expiresAt: a.expiresAt, at: a.createdAt })) };
  });
}

/** A question answered (its answers checked); whoever asked goes on with them. */
export async function answerAskAction(askId: number, answers: Record<string, unknown>) {
  return run(async () => {
    const a = await (await import("../asks")).answerAsk(Number(askId), answers && typeof answers === "object" ? answers : {});
    return { status: a.status };
  });
}

/** A question dismissed: whoever asked hears there is no answer. */
export async function dismissAskAction(askId: number) {
  return run(async () => {
    await (await import("../asks")).cancelAsk(Number(askId));
    return {};
  });
}
