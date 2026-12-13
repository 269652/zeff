import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * The kernel's reads of Zeff's shared data for plugins' lambdas and flows (docs/zeff-kernel.md — what a port reads instead of another
 * plugin's code): the money ledger's payments by what they pay, a database's rows by their source's ref, where Zeff's own databases are.
 * Reading only. Server only.
 */

const text = (v: unknown): string => (v == null ? "" : String(v));
const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((x) => String(x).trim()).filter(Boolean).slice(0, max);

/** Cells as a form gives them: a number field's text made a number (a comma for the point; empty: none), an empty date or text: none. */
async function formCells(dbId: number, cells: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { getDatabase } = await import("@/plugins/workspace/store");
  const props = getDatabase(dbId)?.schema.properties ?? [];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cells)) {
    const p = props.find((x) => x.id === k);
    if (p?.type === "number") {
      const n = v === "" || v == null ? null : Number(String(v).replace(",", "."));
      out[k] = n !== null && Number.isFinite(n) ? n : null;
    } else out[k] = v === "" ? null : v;
  }
  return out;
}

export const DATA_ACTIONS: FlowAction[] = [
  {
    name: "mail.messages",
    group: "mail",
    label: "Your mails and messages",
    summary: "The mails and messages Zeff keeps (any folder): those whose subject or preview contains a text, when given — key, subject, preview, when, the sender's address.",
    input: [f("contains", "text"), f("limit", "number", { default: 20000 })],
    output: "{ messages: [{ key, subject, preview, at, email }] }",
    run: async (i) => {
      const { getSqlite } = await import("@/db");
      const contains = typeof i.contains === "string" ? i.contains : "";
      const limit = Math.max(1, Math.min(50000, Number(i.limit) || 20000));
      try {
        return { messages: getSqlite().prepare("select key, subject, preview, received_at at, lower(from_email) email from emails where (? = '' or instr(subject || ' ' || preview, ?) > 0) order by received_at desc limit ?").all(contains, contains, limit) };
      } catch {
        return { messages: [] };
      }
    },
  },
  {
    name: "sources.texts",
    group: "data",
    label: "What sources say",
    summary: "Mails (mail:<key>), letters (doc:<id>) and todos (todo:<id>) by their refs: a mail's sender, subject and preview, a letter's name, summary and text, a todo's text, note and status.",
    input: [f("refs", "list", { required: true })],
    output: "{ sources: { [ref]: { mail? | doc? | todo? } } }",
    run: async (i) => {
      const { getSqlite } = await import("@/db");
      const d = getSqlite();
      const one = <T>(sql: string, arg: unknown): T | undefined => {
        try {
          return d.prepare(sql).get(arg) as T | undefined;
        } catch {
          return undefined; // (the plugin behind it never ran)
        }
      };
      const out: Record<string, unknown> = {};
      for (const ref of strings(i.refs, 2000)) {
        const at = ref.indexOf(":");
        const kind = ref.slice(0, at);
        const id = ref.slice(at + 1);
        const v =
          kind === "mail" ? one("select from_name fromName, subject, preview from emails where key = ?", id)
          : kind === "doc" ? one("select name, summary, text from documents where id = ?", Number(id))
          : kind === "todo" ? one("select text, note, status from todos where id = ?", Number(id))
          : undefined;
        if (v) out[ref] = { [kind]: v };
      }
      return { sources: out };
    },
  },
  {
    name: "todos.texts",
    group: "todos",
    label: "Your todos' texts",
    summary: "Every todo (not merged into another): its text, its note, when it was made.",
    input: [],
    output: "{ todos: [{ id, text, note, at }] }",
    run: async () => {
      const { isInstalled } = await import("@/plugins/state");
      if (!isInstalled("todos")) return { todos: [] };
      const { getSqlite } = await import("@/db");
      return { todos: getSqlite().prepare("select id, text, note, created_at at from todos where merged_into is null").all() };
    },
  },
  {
    name: "money.allocations",
    group: "data",
    label: "Payments by what they pay",
    summary: 'The money ledger\'s payments allocated to these things ("case:12", "debt:3" …), oldest first — a booking\'s, a payment todo\'s, one said by hand.',
    input: [f("refs", "list", { required: true })],
    output: "{ allocations: { [ref]: [{ paymentId, date, amount, key, label, source, tx }] } }",
    run: async (i) => {
      const { allocationsOf } = await import("@/lib/money/ledger");
      return { allocations: Object.fromEntries(strings(i.refs, 2000).map((ref) => [ref, allocationsOf(ref).map((a) => ({ paymentId: a.paymentId, date: a.date, amount: a.amount, key: a.key, label: a.label, source: a.source, tx: a.tx }))])) };
    },
  },
  {
    name: "money.pay",
    group: "money",
    label: "Book a payment",
    summary: 'A payment kept in the money ledger — once per key ("tx:<booking>", "todo:<id>", "hand:<n>") — and allocated to what it pays ("case:12" …): their figures follow (the flows on ledger.changed run). Needs the flow\'s money permission.',
    input: [f("key", "text", { required: true }), f("date", "text", { required: true }), f("amount", "number", { required: true }), f("label", "text", { required: true }), f("source", "text", { required: true, options: ["bank", "todo", "hand"] }), f("tx", "text"), f("allocate", "json", { help: "[{ ref, amount }]" })],
    output: "{ paymentId }",
    writes: true,
    needs: ["money"],
    run: async (i, ctx) => {
      if (!ctx.perms.money) throw new Error("This flow may not book money — grant it under the flow's permissions (money).");
      if (ctx.dryRun) return { paymentId: null, dryRun: true };
      const ledger = await import("@/lib/money/ledger");
      const source = i.source === "bank" || i.source === "todo" ? i.source : "hand";
      const p = ledger.recordPayment({ key: String(i.key), date: String(i.date), amount: Number(i.amount), label: String(i.label), source, tx: typeof i.tx === "string" && i.tx ? i.tx : null });
      for (const a of (Array.isArray(i.allocate) ? i.allocate : []) as { ref?: unknown; amount?: unknown }[]) if (typeof a.ref === "string" && Number.isFinite(Number(a.amount))) ledger.allocate(p.id, a.ref, Number(a.amount));
      return { paymentId: p.id };
    },
  },
  {
    name: "money.confirm",
    group: "money",
    label: "A booking confirms a payment",
    summary: "A payment ticked off or said by hand, confirmed by the bank's booking (its label gets the booking's). Needs the flow's money permission.",
    input: [f("paymentId", "number", { required: true }), f("tx", "text", { required: true }), f("label", "text", { required: true })],
    output: "{}",
    writes: true,
    needs: ["money"],
    run: async (i, ctx) => {
      if (!ctx.perms.money) throw new Error("This flow may not book money — grant it under the flow's permissions (money).");
      if (!ctx.dryRun) (await import("@/lib/money/ledger")).confirmByBank(Number(i.paymentId), String(i.tx), String(i.label));
      return {};
    },
  },
  {
    name: "money.settle",
    group: "money",
    label: "What a payment settles",
    summary: "A payment as evidence (a booking without todo or case): what it pays anyway — a promise to whoever it paid, a debt of yours to them (lib/todos/settle.ts). The refs it settled. Needs the flow's money permission.",
    input: [f("evidence", "json", { required: true })],
    output: "{ settled: string[] }",
    writes: true,
    needs: ["money"],
    run: async (i, ctx) => {
      if (!ctx.perms.money) throw new Error("This flow may not book money — grant it under the flow's permissions (money).");
      if (ctx.dryRun) return { settled: [] };
      const e = (i.evidence && typeof i.evidence === "object" ? i.evidence : {}) as import("@/lib/todos/settle").Evidence;
      return { settled: (await import("@/lib/todos/settle")).settleEvidence(e) };
    },
  },
  {
    name: "todos.transfers",
    group: "todos",
    label: "Open todos that ask you to pay",
    summary: "The open todos with a transfer on them: to whom, the account, how much, the purpose.",
    input: [],
    output: "{ todos: [{ id, op: { name, iban, amount, purpose } }] }",
    run: async () => {
      const { isInstalled } = await import("@/plugins/state");
      if (!isInstalled("todos")) return { todos: [] };
      const { listTodos } = await import("@/lib/todos/store");
      return { todos: listTodos({ status: "open" }).flatMap((t) => t.ops.filter((o) => o.type === "bank-transfer").map((o) => ({ id: t.id, op: o }))) };
    },
  },
  {
    name: "todos.add",
    group: "todos",
    label: "Add a todo",
    summary: "A todo of yours — through the gate every todo goes through (one that repeats an open one isn't made twice: that one is given back) — with a due day and actions (a transfer …). Needs the flow's todos permission.",
    input: [f("text", "text", { required: true }), f("due", "text"), f("ops", "json"), f("ticket", "text", { help: "A ticket key the todo is on (empty: none)." })],
    output: "{ id, ref, merged, message }",
    writes: true,
    needs: ["todos"],
    run: async (i, ctx) => {
      if (!ctx.perms.todos) throw new Error("This flow may not add todos — grant it under the flow's permissions (todos).");
      if (ctx.dryRun) return { id: null, ref: "", merged: false };
      const { addManualTodo, setTodoDue, setTodoOps } = await import("@/lib/todos/store");
      const ticket = typeof i.ticket === "string" && /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(i.ticket.trim()) ? i.ticket.trim().toUpperCase() : "";
      const todo = addManualTodo({ ticket, text: String(i.text) });
      if (typeof i.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(i.due)) setTodoDue(todo.id, i.due);
      const ops = (Array.isArray(i.ops) ? i.ops : []) as { type?: string }[];
      const add = ops.filter((o) => o && typeof o.type === "string" && !todo.ops.some((x) => x.type === o.type));
      if (add.length) setTodoOps(todo.id, [...todo.ops, ...(add as never[])], undefined, true);
      const { t } = await import("@/lib/i18n/server");
      const merged = todo.outcome === "merged";
      return { id: todo.id, ref: todo.ref, merged, message: merged ? t("{ref} says the same already - merged into it.", { ref: todo.ref }) : t("{ref} created.", { ref: todo.ref }) };
    },
  },
  {
    name: "todos.done",
    group: "todos",
    label: "Mark a todo done",
    summary: "A todo done, with a note saying why (a booking that paid it …). Needs the flow's todos permission.",
    input: [f("id", "number", { required: true }), f("note", "text", { required: true })],
    output: "{}",
    writes: true,
    needs: ["todos"],
    run: async (i, ctx) => {
      if (!ctx.perms.todos) throw new Error("This flow may not mark todos done — grant it under the flow's permissions (todos).");
      if (ctx.dryRun) return {};
      const { addTodoUserNote, setTodoStatus } = await import("@/lib/todos/store");
      addTodoUserNote(Number(i.id), String(i.note));
      setTodoStatus(Number(i.id), "done", String(i.note));
      return {};
    },
  },
  {
    name: "workspace.row-source",
    group: "data",
    label: "What a row was made from",
    summary: 'The ref of what a row of a source\'s database stands for ("case:12", "mail:…") — for a row of a database made from another, the row it was made from, followed back.',
    input: [f("row", "row", { required: true })],
    output: "{ ref }",
    run: async (i) => {
      const { getSqlite } = await import("@/db");
      let id = Number(i.row);
      for (let depth = 0; depth < 7 && id > 0; depth++) {
        const r = getSqlite().prepare("select props from ws_pages where id = ?").get(id) as { props: string } | undefined;
        if (!r) break;
        let ref = "";
        try {
          ref = String((JSON.parse(r.props) as Record<string, unknown>).srcref ?? "");
        } catch {
          break;
        }
        const from = /^page:(\d+)$/.exec(ref);
        if (!from) return { ref: ref || null };
        id = Number(from[1]);
      }
      return { ref: null };
    },
  },
  {
    name: "zeff.installed",
    group: "data",
    label: "Which plugins are there",
    summary: "Whether these plugins are installed (a built-in there through its port counts).",
    input: [f("ids", "list", { required: true })],
    output: "{ installed: { [id]: boolean } }",
    run: async (i) => {
      const { isInstalled } = await import("@/plugins/state");
      return { installed: Object.fromEntries(strings(i.ids, 100).map((id) => [id, isInstalled(id as never)])) };
    },
  },
  {
    name: "todos.by-ids",
    group: "todos",
    label: "Todos by their numbers",
    summary: "These todos (not merged into another): text, status, due — the open first, the newest first.",
    input: [f("ids", "list", { required: true })],
    output: "{ todos: [{ id, text, status, due }] }",
    run: async (i) => {
      const ids = strings(i.ids, 2000).map(Number).filter((n) => n > 0);
      if (!ids.length) return { todos: [] };
      const { getSqlite } = await import("@/db");
      try {
        return { todos: getSqlite().prepare(`select id, text, status, due from todos where id in (${ids.map(() => "?").join(",")}) and merged_into is null order by status = 'done', id desc`).all(...ids) };
      } catch {
        return { todos: [] };
      }
    },
  },
  {
    name: "workspace.value",
    group: "data",
    label: "The rows of a value type",
    summary: 'A value type of the Workspace ("Fixkosten": columns of your databases publish what it is) read: its aggregate (sum by default), the total over all its rows, and the rows { id, title, amount, source }. None published: total null.',
    input: [f("type", "text", { required: true })],
    output: "{ agg, total, items }",
    run: async (i) => {
      const { isInstalled } = await import("@/plugins/state");
      if (!isInstalled("workspace")) return { agg: null, total: null, items: [] };
      const { refRows, valueAggregate, valueSources } = await import("@/plugins/workspace/values");
      const { getPage } = await import("@/plugins/workspace/store");
      const { rollup } = await import("@/plugins/workspace/model");
      const type = String(i.type ?? "").trim().toLowerCase();
      const refs = valueSources(type as never);
      if (!refs.length) return { agg: null, total: null, items: [] };
      const had = valueAggregate(type as never);
      const agg = had && had !== "count_unique" ? had : "sum";
      const items = refs.flatMap((ref) => {
        const source = getPage(ref.dbId)?.title || "?";
        return refRows(ref).map((r) => ({ id: `${ref.dbId}:${r.rowId}`, title: r.title, amount: r.value, source }));
      });
      const total = rollup(agg, undefined, items.map((x) => x.amount));
      return { agg, total: typeof total === "number" && Number.isFinite(total) ? Math.round(total * 100) / 100 : null, items };
    },
  },
  {
    name: "metrics.stats",
    group: "data",
    label: "Kennzahlen as a figure widget's tiles",
    summary: 'The tiles of a figure widget: the Kennzahlen named in names (comma-separated; empty: picks), each { name, detail? } of picks the Kennzahl and the one shown under it — with the goal, the tone and the link the figure widgets give. Gives widget data { kind: "stats", tiles } or { kind: "error", message: empty }.',
    input: [f("names", "text"), f("picks", "json", { required: true }), f("empty", "text")],
    output: "widget data",
    run: async (i) => {
      const { metricStats } = await import("@/plugins/workspace/widgets-metrics");
      const picks = (Array.isArray(i.picks) ? i.picks : []).flatMap((x) => {
        const o = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
        return typeof o.name === "string" && o.name ? [{ name: o.name, ...(typeof o.detail === "string" && o.detail ? { detail: o.detail } : {}) }] : [];
      });
      return metricStats(i.names, picks, text(i.empty) || "No metrics yet.");
    },
  },
  {
    name: "workspace.value-sources",
    group: "data",
    label: "The databases that publish a value type",
    summary: 'The databases whose columns publish a value type ("Fixkosten"): for each its id, the published column, its fields { id, name, type }, the rows that count { rowId: value } (running ones) and all its rows { id, title, cells } as kept. [] when none publish it.',
    input: [f("type", "text", { required: true })],
    output: "{ sources: [{ dbId, propId, title, properties, running, rows }] }",
    run: async (i) => {
      const { isInstalled } = await import("@/plugins/state");
      if (!isInstalled("workspace")) return { sources: [] };
      const { refRows, valueSources } = await import("@/plugins/workspace/values");
      const { getDatabase, getPage, rawRows } = await import("@/plugins/workspace/store");
      const type = String(i.type ?? "").trim().toLowerCase();
      const seen = new Set<string>();
      const sources = valueSources(type as never).flatMap((ref) => {
        const d = getDatabase(ref.dbId);
        const key = `${ref.dbId}:${ref.propId}`;
        if (!d || d.page.archivedAt || seen.has(key)) return [];
        seen.add(key);
        return [
          {
            dbId: ref.dbId,
            propId: ref.propId,
            title: getPage(ref.dbId)?.title || "",
            properties: d.schema.properties.map((p) => ({ id: p.id, name: p.name, type: p.type, ...(p.options ? { options: p.options.map((o) => o.name) } : {}) })),
            /** The extension sources its pipeline follows (a source id each). */
            follows: (d.schema.pipeline?.steps ?? []).flatMap((st) => (st.kind === "source" && typeof (st as { ext?: unknown }).ext === "string" ? [String((st as { ext?: unknown }).ext)] : [])),
            running: Object.fromEntries(refRows(ref).map((r) => [String(r.rowId), r.value])),
            rows: rawRows(ref.dbId).map((r) => ({ id: r.id, title: r.title, cells: r.cells })),
          },
        ];
      });
      return { sources };
    },
  },
  {
    name: "db.set-cells", view: "click",
    group: "data",
    label: "Set a row's cells by field id",
    summary: "A row's fields set by their ids — cells { <field id>: value } as kept (a number, a date as text, a person field's ids, a select's option id; null clears), title. For code that knows the fields (the names change with the language).",
    input: [f("row", "row", { required: true }), f("cells", "json", { required: true }), f("title", "text")],
    output: "{ id }",
    writes: true,
    needs: ["write"],
    run: async (i, ctx) => {
      const { getPage, setCell, updatePage } = await import("@/plugins/workspace/store");
      const id = Number(i.row);
      const page = getPage(id);
      if (!page?.dbId) throw new Error(`There is no row ${text(i.row)}.`);
      ctx.canWrite(page.dbId);
      const cells = await formCells(page.dbId, i.cells && typeof i.cells === "object" && !Array.isArray(i.cells) ? (i.cells as Record<string, unknown>) : {});
      for (const [k, v] of Object.entries(cells)) setCell(id, k, v ?? null);
      if (text(i.title).trim()) updatePage(id, { title: text(i.title).trim().slice(0, 500) });
      return { id };
    },
  },
  {
    name: "db.add-cells", view: "click",
    group: "data",
    label: "Add a row with its cells by field id",
    summary: "A new row in a database (by its id): title, cells { <field id>: value } as kept. For code that knows the fields (the names change with the language).",
    input: [f("database", "db", { required: true }), f("title", "text", { required: true }), f("cells", "json")],
    output: "{ id }",
    writes: true,
    needs: ["write"],
    run: async (i, ctx) => {
      const { addRow } = await import("@/plugins/workspace/store");
      const db = Number(i.database);
      ctx.canWrite(db);
      const title = text(i.title).trim().slice(0, 300);
      if (!title) throw new Error("db.add-cells: a row needs a title.");
      return { id: addRow(db, { title, cells: await formCells(db, i.cells && typeof i.cells === "object" && !Array.isArray(i.cells) ? (i.cells as Record<string, unknown>) : {}) }) };
    },
  },
  {
    name: "pref.set", view: "click",
    group: "data",
    label: "Set a preference a port may keep",
    summary: "A preference of Zeff that a port's built-in kept as its own (lib/ext/stores.ts ADOPTABLE_PREFS), set for the plugin named: plugin, key, value (null: cleared). Any other key is refused.",
    input: [f("plugin", "text", { required: true }), f("key", "text", { required: true }), f("value", "json")],
    output: "{ ok }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const plugin = String(i.plugin ?? "").trim();
      const key = String(i.key ?? "").trim();
      const { ADOPTABLE_PREFS } = await import("@/lib/ext/stores");
      const { isEnabled } = await import("@/lib/ext/registry");
      if (!isEnabled(plugin) || !(ADOPTABLE_PREFS[plugin] ?? []).includes(key)) throw new Error(`The preference “${key}” isn't one this plugin may keep.`);
      const { setPref } = await import("@/lib/prefs");
      setPref(key, i.value === undefined ? null : i.value);
      return { ok: true };
    },
  },
  {
    name: "knowledge.profile",
    group: "data",
    label: "What the knowledge knows about you as figures",
    summary: "The figures the knowledge server read off your sources (your net income a month …), one key or all, the newest month first: { facts: [{ key, period, amount, text, pageTitle }] }. Fails when no knowledge server answers.",
    input: [f("key", "text")],
    output: "{ facts }",
    run: async (i) => {
      const { isInstalled } = await import("@/plugins/state");
      if (!isInstalled("knowledge")) throw new Error("There is no knowledge server.");
      const { knowledgeProfile } = await import("@/plugins/knowledge/client");
      return { facts: await knowledgeProfile(text(i.key) || undefined) };
    },
  },
  {
    name: "pref.get",
    group: "data",
    label: "A preference a port may read",
    summary: "A preference of Zeff that the calling plugin's built-in kept as its own (lib/ext/stores.ts ADOPTABLE_PREFS): key → its value (null: not set). Any other key is refused.",
    input: [f("key", "text", { required: true })],
    output: "{ value }",
    run: async (i, ctx) => {
      const key = String(i.key ?? "").trim();
      const lambda = String(ctx.flow ?? "").replace(/^lambda:/, "");
      const { getLambda } = await import("@/plugins/workspace/lambdas/store");
      const plugin = (getLambda(lambda)?.plugin ?? "").replace(/^ext:/, "");
      const { ADOPTABLE_PREFS } = await import("@/lib/ext/stores");
      if (!plugin || !(ADOPTABLE_PREFS[plugin] ?? []).includes(key)) throw new Error(`The preference “${key}” isn't one this plugin may read.`);
      const { getPref } = await import("@/lib/prefs");
      return { value: getPref<unknown>(key, null) };
    },
  },
  {
    name: "db.cells",
    group: "data",
    label: "A database's rows as kept",
    summary: "The rows of a database (by its id) as kept: { id, title, cells } — the cells by their field's id (not its name, which changes with the language), the values as stored (a person field's ids, a select's option id, a date as text). For code that knows the fields it reads.",
    input: [f("db", "db", { required: true }), f("limit", "number", { default: 2000 })],
    output: "{ rows: [{ id, title, cells }] }",
    run: async (i) => {
      const { rawRows } = await import("@/plugins/workspace/store");
      const limit = Math.min(5000, Math.max(1, Number(i.limit) || 2000));
      return { rows: rawRows(Number(i.db)).slice(0, limit).map((r) => ({ id: r.id, title: r.title, cells: r.cells })) };
    },
  },
  {
    name: "workspace.rows-by-ref",
    group: "data",
    label: "A database's rows by their source",
    summary: 'The rows of a database by the ref of what they were made from ("case:12" → the row\'s id) — those starting with prefix only, when given.',
    input: [f("db", "db", { required: true }), f("prefix", "text")],
    output: "{ rows: { [ref]: rowId } }",
    run: async (i) => {
      const { rawRows } = await import("@/plugins/workspace/store");
      const prefix = typeof i.prefix === "string" ? i.prefix : "";
      const out: Record<string, number> = {};
      for (const r of rawRows(Number(i.db))) {
        const ref = String(r.cells.srcref ?? "");
        if (ref && ref.startsWith(prefix)) out[ref] = r.id;
      }
      return { rows: out };
    },
  },
  {
    name: "zeff.places",
    group: "data",
    label: "Where Zeff's databases are",
    summary: "The databases Zeff made for itself, by what they are (null: not made, or gone): cases, debts, people, mail, chats, inbox.",
    input: [],
    output: "{ cases, debts, people, mail, chats, inbox }",
    run: async () => {
      const { getPref } = await import("@/lib/prefs");
      const { getDatabase } = await import("@/plugins/workspace/store");
      const at = (key: string) => {
        const id = getPref<number | null>(key, null);
        const d = id ? getDatabase(id) : null;
        return d && !d.page.archivedAt ? id : null;
      };
      return { cases: at("workspace.casesDb"), debts: at("workspace.debtsDb"), people: at("workspace.peopleDb"), mail: at("workspace.mailDb"), chats: at("workspace.chatsDb"), inbox: at("workspace.inboxDb") };
    },
  },
  {
    name: "apps.list",
    group: "data",
    label: "The apps in Zeff's menu",
    summary: "The pages Zeff's menu offers (the installed plugins' apps): their address, name and plugin — to tell what is there from what is used.",
    input: [],
    output: "{ apps: [{ href, label, plugin }] }",
    run: async () => {
      const { allApps } = await import("@/plugins/tabs");
      return { apps: allApps().map((a) => ({ href: a.href, label: a.label, plugin: a.pluginName })) };
    },
  },
  {
    name: "pages.titles",
    group: "data",
    label: "Workspace pages by their numbers",
    summary:
      "The names of Workspace pages — those of the numbers given (ids, at most 500) or the top-level ones (top=true): id, title, icon, kind (page, database, or row with db and dbTitle — its database), top, href. Names only, never what a page says; a page you may not read (marked secret) is left out.",
    input: [f("ids", "list"), f("top", "boolean")],
    output: "{ pages: [{ id, title, icon, kind, db?, dbTitle?, top, href }] }",
    run: async (i) => {
      const { getSqlite } = await import("@/db");
      const { pageLabel } = await import("@/plugins/workspace/sensitivity");
      const { mayRead } = await import("@/lib/boundaries");
      const { pageHref } = await import("@/plugins/workspace/slugs");
      const ids = [...new Set((Array.isArray(i.ids) ? i.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
      type P = { id: number; title: string; icon: string; kind: string; parent_id: number | null; db_id: number | null };
      const d = getSqlite();
      let rows: P[] = [];
      try {
        const cols = "id, title, icon, kind, parent_id, db_id from ws_pages where archived_at is null and template = 0";
        rows = i.top === true ? (d.prepare(`select ${cols} and parent_id is null and db_id is null order by position limit 500`).all() as P[]) : ids.length ? (d.prepare(`select ${cols} and id in (${ids.map(() => "?").join(",")})`).all(...ids) as P[]) : [];
      } catch {
        return { pages: [] }; // (no Workspace yet)
      }
      const dbTitle = new Map<number, string>();
      const titleOf = (id: number): string => {
        if (!dbTitle.has(id)) dbTitle.set(id, (d.prepare("select title from ws_pages where id = ?").get(id) as { title: string } | undefined)?.title ?? "");
        return dbTitle.get(id)!;
      };
      return {
        pages: rows
          .filter((p) => mayRead(pageLabel(p.id)) && pageLabel(p.id) !== "secret")
          .map((p) => ({ id: p.id, title: p.title, icon: p.icon, kind: p.db_id !== null ? "row" : p.kind, ...(p.db_id !== null ? { db: p.db_id, dbTitle: titleOf(p.db_id) } : {}), top: p.parent_id === null && p.db_id === null, href: pageHref(p.id) })),
      };
    },
  },
];

// The kernel's own: always there (read with the other flow actions — flows/actions.ts flowActions()).
extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:data", DATA_ACTIONS);
