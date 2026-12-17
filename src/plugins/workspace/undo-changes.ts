import { getSqlite } from "@/db";
import { docToMarkdown } from "./doc";
import type { UndoExtra } from "./undo";

/**
 * What an action that can be undone changed, to read: the pages it made and changed (which part of each: its title, its text, a view's
 * template, a field), the flows, functions, blocks and mods beside them — each with what it was and what it is, line by line — and
 * the code among it that is still switched off. The change card (ui/change-card.tsx, the view language's <changes>) draws it: you see
 * what an answer of the AI did before you keep it or take it back. Reads only; server only.
 */

export type ChangeDiff = { label: string; before: string; after: string };
export type ChangeKind = "page" | "database" | "rows" | "flow" | "fields" | "routine" | "form" | "function" | "lambda" | "block" | "mod" | "plugin";
export type Change = {
  kind: ChangeKind;
  how: "made" | "changed" | "removed";
  title: string;
  /** Where to look at it. */
  href?: string;
  /** What of it changed, in a few words each ("title", "text", "view “Board”"). */
  parts: string[];
  diffs: ChangeDiff[];
  /** Code that does nothing yet: you switch it on (a lambda by its name) — with what it may reach. */
  held?: { what: "lambda"; name: string; reach: string[] };
  /** What it asks to be allowed (a flow made without permissions). */
  asks?: string[];
};
export type ChangeSet = { id: number; at: string; label: string; actor: "you" | "ai" | "source"; undone: boolean; undoable: boolean; newerEdits: number; changes: Change[]; /** Changes beyond the ones listed. */ more: number };

type Raw = Record<string, unknown> & { id: number };
const MAX_CHANGES = 60;
const MAX_TEXT = 20000;

const clip = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n… (cut)` : s);
const json = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== "string" || !v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};
const pretty = (v: unknown): string => clip(JSON.stringify(v ?? null, null, 2));
const md = (content: unknown): string => {
  try {
    return clip(docToMarkdown(json<never>(content, { type: "doc", content: [] } as never)).trim());
  } catch {
    return "";
  }
};
const cellWords = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : typeof v === "string" ? v : JSON.stringify(v)).slice(0, 300);

type Schema = { titleName?: string; properties?: { id: string; name: string; type: string }[]; views?: { id: string; name: string; type?: string; template?: string }[] };

/** A database's schema then and now: its fields and views, and each changed template as a diff. */
function schemaChange(before: Schema, after: Schema): { parts: string[]; diffs: ChangeDiff[] } {
  const parts: string[] = [];
  const diffs: ChangeDiff[] = [];
  const bp = new Map((before.properties ?? []).map((p) => [p.id, p]));
  const ap = new Map((after.properties ?? []).map((p) => [p.id, p]));
  const fields = (list: { name: string; type: string }[]) => clip(list.map((p) => `${p.name} (${p.type})`).join("\n"));
  const added = [...ap.values()].filter((p) => !bp.has(p.id));
  const gone = [...bp.values()].filter((p) => !ap.has(p.id));
  const altered = [...ap.values()].filter((p) => bp.has(p.id) && JSON.stringify(bp.get(p.id)) !== JSON.stringify(p));
  if (added.length) parts.push(`${added.length === 1 ? "field" : "fields"} added: ${added.map((p) => p.name).join(", ")}`);
  if (gone.length) parts.push(`${gone.length === 1 ? "field" : "fields"} removed: ${gone.map((p) => p.name).join(", ")}`);
  if (altered.length) parts.push(`${altered.length === 1 ? "field" : "fields"} changed: ${altered.map((p) => p.name).join(", ")}`);
  if (added.length || gone.length || altered.length) diffs.push({ label: "fields", before: fields(before.properties ?? []), after: fields(after.properties ?? []) });
  const bv = new Map((before.views ?? []).map((v) => [v.id, v]));
  const av = new Map((after.views ?? []).map((v) => [v.id, v]));
  for (const v of av.values()) {
    const was = bv.get(v.id);
    if (!was) {
      parts.push(`view added: ${v.name}`);
      if (v.template) diffs.push({ label: `view “${v.name}”`, before: "", after: clip(v.template) });
    } else if ((was.template ?? "") !== (v.template ?? "")) {
      parts.push(`view “${v.name}”: its template`);
      diffs.push({ label: `view “${v.name}”`, before: clip(was.template ?? ""), after: clip(v.template ?? "") });
    } else if (JSON.stringify(was) !== JSON.stringify(v)) parts.push(`view “${v.name}”: its settings`);
  }
  for (const v of bv.values()) if (!av.has(v.id)) parts.push(`view removed: ${v.name}`);
  return { parts, diffs };
}

const flowBody = (f: Record<string, unknown>): string => {
  const { permissions: _p, enabled: _e, pageId: _i, lastRunAt: _l, nextRunAt: _n, ...rest } = f;
  void [_p, _e, _i, _l, _n];
  return pretty(rest);
};
const permWords = (o: unknown): string[] =>
  o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (v === false || v === null || v === undefined || (Array.isArray(v) && !v.length) ? [] : [Array.isArray(v) ? `${k}: ${v.join(", ")}` : v === true ? k : `${k}: ${String(v)}`])) : [];

/** The changes of one entry of the undo history — null when it is gone. */
export async function undoChanges(id: number): Promise<ChangeSet | null> {
  const sqlite = getSqlite();
  let row: { id: number; at: string; label: string; actor: ChangeSet["actor"]; data: string | null; undone: number } | undefined;
  try {
    row = sqlite.prepare("select id, at, label, actor, data, undone from ws_undo where id = ?").get(id) as typeof row;
  } catch {
    return null;
  }
  if (!row) return null;
  const head = { id: row.id, at: row.at, label: row.label, actor: row.actor, undone: !!row.undone, undoable: !!row.data && !row.undone };
  if (!row.data) return { ...head, newerEdits: 0, changes: [], more: 0 };
  const data = json<{ rows: Raw[]; made: number[]; extra?: UndoExtra[] }>(row.data, { rows: [], made: [] });
  const now = (pid: number): Raw | undefined => sqlite.prepare("select * from ws_pages where id = ?").get(pid) as Raw | undefined;
  const { getFlow } = await import("./flows/store");
  const changes: Change[] = [];
  /** The pages a part beside the pages (a flow's definition, a database's fields) speaks for: not listed twice. */
  const parted = new Map<number, Change>();
  const dbTitle = new Map<number, string>();
  const titleOfDb = (dbId: number): string => {
    if (!dbTitle.has(dbId)) dbTitle.set(dbId, String(now(dbId)?.title || "Untitled"));
    return dbTitle.get(dbId)!;
  };
  const schemaOf = (dbId: number): Schema => json<Schema>(now(dbId)?.schema, {});

  // ---- what it made
  const madeRows = new Map<number, number>();
  for (const pid of data.made) {
    const p = now(pid);
    if (!p || p.archived_at) continue;
    if (p.db_id) {
      madeRows.set(Number(p.db_id), (madeRows.get(Number(p.db_id)) ?? 0) + 1);
      continue;
    }
    const flow = getFlow(pid);
    if (flow) {
      const asks = permWords(flow.requested ?? {});
      const c: Change = { kind: "flow", how: "made", title: String(p.title || flow.name), href: `/workspace/${pid}`, parts: [flow.description ? flow.description.slice(0, 200) : `${flow.nodes.length} steps`], diffs: [{ label: "definition", before: "", after: flowBody(flow as unknown as Record<string, unknown>) }], ...(asks.length ? { asks } : {}) };
      changes.push(c);
      parted.set(pid, c);
      continue;
    }
    if (p.kind === "database") {
      const s = json<Schema>(p.schema, {});
      const views = (s.views ?? []).filter((v) => v.template);
      changes.push({ kind: "database", how: "made", title: String(p.title || "Untitled"), href: `/workspace/${pid}`, parts: [`fields: ${[s.titleName ?? "Name", ...(s.properties ?? []).map((x) => x.name)].join(", ")}`, ...(s.views?.length ? [`views: ${s.views.map((v) => v.name).join(", ")}`] : [])], diffs: views.map((v) => ({ label: `view “${v.name}”`, before: "", after: clip(v.template ?? "") })) });
      continue;
    }
    const text = md(p.content);
    changes.push({ kind: "page", how: "made", title: String(p.title || "Untitled"), href: `/workspace/${pid}`, parts: [], diffs: text ? [{ label: "text", before: "", after: text }] : [] });
  }
  for (const [dbId, n] of madeRows) changes.push({ kind: "rows", how: "made", title: `${n} ${n === 1 ? "row" : "rows"} in “${titleOfDb(dbId)}”`, href: `/workspace/${dbId}`, parts: [], diffs: [] });

  // ---- what it changed (or removed)
  // (What it made and then went on shaping is listed once, as made: the entry above says how it is now.)
  const made = new Set(data.made);
  const changedRows = new Map<number, { n: number; removed: number; lines: string[] }>();
  for (const was of data.rows) {
    if (made.has(was.id)) continue;
    const p = now(was.id);
    const gone = !p || (!!p.archived_at && !was.archived_at);
    if (was.db_id) {
      const g = changedRows.get(Number(was.db_id)) ?? { n: 0, removed: 0, lines: [] };
      if (gone) g.removed++;
      else {
        g.n++;
        const props = new Map((schemaOf(Number(was.db_id)).properties ?? []).map((x) => [x.id, x.name]));
        const a = json<Record<string, unknown>>(was.props, {});
        const b = json<Record<string, unknown>>(p!.props, {});
        const what: string[] = [];
        if (was.title !== p!.title) what.push(`title: ${cellWords(was.title)} → ${cellWords(p!.title)}`);
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null) && props.has(k)) what.push(`${props.get(k)}: ${cellWords(a[k])} → ${cellWords(b[k])}`);
        if (was.content !== p!.content) what.push("its page's text");
        if (what.length && g.lines.length < 40) g.lines.push(`${String(p!.title || was.title || "Untitled")} — ${what.join("; ")}`);
      }
      changedRows.set(Number(was.db_id), g);
      continue;
    }
    if (gone) {
      changes.push({ kind: was.kind === "database" ? "database" : "page", how: "removed", title: String(was.title || "Untitled"), parts: ["moved to the trash"], diffs: [] });
      continue;
    }
    const parts: string[] = [];
    const diffs: ChangeDiff[] = [];
    if (was.title !== p!.title) {
      parts.push("title");
      diffs.push({ label: "title", before: String(was.title ?? ""), after: String(p!.title ?? "") });
    }
    if (was.content !== p!.content) {
      const a = md(was.content);
      const b = md(p!.content);
      if (a !== b) {
        parts.push("text");
        diffs.push({ label: "text", before: a, after: b });
      }
    }
    if (was.kind === "database" && was.schema !== p!.schema) {
      const s = schemaChange(json<Schema>(was.schema, {}), json<Schema>(p!.schema, {}));
      parts.push(...s.parts);
      diffs.push(...s.diffs);
    }
    if (was.parent_id !== p!.parent_id) parts.push("moved");
    if (was.icon !== p!.icon || was.cover !== p!.cover) parts.push("icon or cover");
    if (!parts.length) continue;
    const c: Change = { kind: was.kind === "database" ? "database" : "page", how: "changed", title: String(p!.title || "Untitled"), href: `/workspace/${was.id}`, parts, diffs };
    changes.push(c);
    parted.set(was.id, c);
  }
  for (const [dbId, g] of changedRows) {
    if (g.n) changes.push({ kind: "rows", how: "changed", title: `${g.n} ${g.n === 1 ? "row" : "rows"} in “${titleOfDb(dbId)}”`, href: `/workspace/${dbId}`, parts: [], diffs: g.lines.length ? [{ label: "values", before: "", after: clip(g.lines.join("\n")) }] : [] });
    if (g.removed) changes.push({ kind: "rows", how: "removed", title: `${g.removed} ${g.removed === 1 ? "row" : "rows"} in “${titleOfDb(dbId)}”`, href: `/workspace/${dbId}`, parts: ["moved to the trash"], diffs: [] });
  }

  // ---- what it changed beside the pages
  for (const x of data.extra ?? []) {
    try {
      if (x.kind === "part") {
        const v = (await import("./part-versions")).partVersion(x.version);
        if (!v) continue;
        // (a flow, a database's fields, a routine or a form made and then changed within the same action: listed as made)
        if (made.has(v.ref)) continue;
        const title = String(now(v.ref)?.title || `#${v.ref}`);
        if (v.kind === "flow") {
          const cur = getFlow(v.ref);
          const asks = permWords(cur?.requested ?? {});
          changes.push({ kind: "flow", how: cur ? "changed" : "removed", title, href: `/workspace/${v.ref}`, parts: ["its definition"], diffs: [{ label: "definition", before: flowBody((v.body ?? {}) as Record<string, unknown>), after: cur ? flowBody(cur as unknown as Record<string, unknown>) : "" }], ...(asks.length ? { asks } : {}) });
        } else if (v.kind === "fields") {
          // (the database's page says it with its schema — only when that wasn't listed)
          if (parted.has(v.ref)) continue;
          const s = schemaChange((v.body ?? {}) as Schema, { ...schemaOf(v.ref), views: undefined });
          if (s.parts.length) changes.push({ kind: "fields", how: "changed", title, href: `/workspace/${v.ref}`, parts: s.parts, diffs: s.diffs });
        } else if (v.kind === "routine") {
          const cur = (await import("./routines")).getRoutine(v.ref);
          changes.push({ kind: "routine", how: "changed", title, href: `/workspace/${v.ref}`, parts: ["its steps or triggers"], diffs: [{ label: "routine", before: pretty(v.body), after: cur ? pretty({ triggers: cur.triggers, steps: cur.steps }) : "" }] });
        } else changes.push({ kind: "form", how: "changed", title, href: `/workspace/${v.ref}`, parts: ["its questions"], diffs: [] });
      } else if (x.kind === "function") {
        let after = "";
        try {
          after = (await import("@/plugins/notebook/function-source")).functionSource(x.plugin, x.name).code;
        } catch {
          after = "";
        }
        changes.push({ kind: "function", how: "changed", title: `${x.plugin}.${x.name}`, parts: ["its code"], diffs: [{ label: "code", before: clip(x.code), after: clip(after) }] });
      } else if (x.kind === "block") {
        const cur = (await import("./block-store")).getBlock(x.name);
        changes.push({ kind: "block", how: !x.def ? "made" : cur ? "changed" : "removed", title: x.name, parts: [], diffs: [{ label: "block", before: x.def ? pretty(x.def) : "", after: cur ? pretty(cur) : "" }] });
      } else if (x.kind === "mod") changes.push({ kind: "mod", how: x.version === null ? "made" : "changed", title: x.id, href: `/mods#${x.id}`, parts: ["a mod changes Zeff itself — it stays off until you switch it on"], diffs: [] });
      else if (x.kind === "lambda") {
        const { getLambda } = await import("./lambdas/store");
        const { lambdaReach } = await import("./mcp-lambdas");
        const cur = getLambda(x.name);
        const files = (m: string, f: string): string => clip(`lambda.json\n${JSON.stringify(json<unknown>(m, {}), null, 2)}\n\n${Object.entries(json<Record<string, string>>(f, {})).map(([k, code]) => `--- ${k} ---\n${code}`).join("\n\n")}`);
        // (a plugin's own as it ships is what is there once a change of it is gone: "changed", not "removed")
        const stored = !!cur && (!cur.builtin || cur.changed);
        changes.push({
          kind: "lambda",
          how: !x.before ? (cur?.builtin ? "changed" : "made") : stored ? "changed" : "removed",
          title: cur?.manifest.label && cur.manifest.label !== x.name ? `${cur.manifest.label} (${x.name})` : x.name,
          href: "/studio",
          parts: cur?.manifest.what ? [cur.manifest.what] : [],
          diffs: [{ label: "function", before: x.before ? files(x.before.manifest, x.before.files) : "", after: stored ? files(JSON.stringify(cur!.manifest), JSON.stringify(cur!.files)) : "" }],
          ...(cur?.held ? { held: { what: "lambda" as const, name: x.name, reach: lambdaReach(cur.manifest) } } : {}),
        });
      } else if (x.kind === "plugin") {
        // (a plugin folder: each file that differs from the state kept before — its manifest, its translations — what it was, what it is)
        const pv = await import("./plugin-versions");
        const before = x.version ? (pv.pluginVersionFiles(x.version)?.files ?? {}) : {};
        const after = pv.pluginFilesNow(x.id);
        const text = (v: string | null | undefined): string => (v === undefined ? "" : v === null ? "(not text)" : clip(v));
        const files = [...new Set([...Object.keys(before), ...Object.keys(after ?? {})])].sort((a, b) => (a === "zeff-plugin.json" ? -1 : b === "zeff-plugin.json" ? 1 : a.localeCompare(b))).filter((f) => before[f] !== after?.[f]);
        const { getPlugin } = await import("@/lib/ext/registry");
        const p = after ? getPlugin(x.id) : undefined;
        changes.push({
          kind: "plugin",
          how: x.version === null ? "made" : after ? "changed" : "removed",
          title: p?.manifest.name && p.manifest.name !== x.id ? `${p.manifest.name} (${x.id})` : x.id,
          href: "/plugins",
          parts: [...(after && !p?.enabled ? ["switched off — you switch it on under Plugins"] : []), ...files.slice(0, 8)],
          diffs: files.slice(0, 12).map((f) => ({ label: f, before: text(before[f]), after: text(after?.[f]) })),
        });
      }
    } catch {
      // (one that can't be read doesn't hide the others)
    }
  }

  const ids = [...data.rows.map((r) => r.id), ...data.made];
  let newerEdits = 0;
  try {
    newerEdits = ids.length ? (sqlite.prepare(`select count(*) n from ws_pages where id in (${ids.map(() => "?").join(",")}) and updated_at > ?`).get(...ids, row.at) as { n: number }).n : 0;
  } catch {
    newerEdits = 0;
  }
  // Code and what acts first, then what was made, then the rest — as they came.
  const weight = (c: Change): number => (c.held ? 0 : c.kind === "mod" || c.kind === "lambda" || c.kind === "function" || c.kind === "plugin" ? 1 : c.kind === "flow" || c.kind === "routine" ? 2 : c.how === "made" ? 3 : 4);
  const sorted = changes.map((c, i) => ({ c, i })).sort((a, b) => weight(a.c) - weight(b.c) || a.i - b.i).map((x) => x.c);
  return { ...head, newerEdits, changes: sorted.slice(0, MAX_CHANGES), more: Math.max(0, sorted.length - MAX_CHANGES) };
}
