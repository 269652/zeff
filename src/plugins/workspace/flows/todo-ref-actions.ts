import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import { commandGranted, commandRefusal } from "./needs";
import type { FieldSpec } from "./types";

/**
 * Todos for things that have a ref — an appointment, a pull request, an issue, a task elsewhere — for any plugin's flow: made once
 * per ref, with what the thing is (its title, link, author, a few lines: the source the todo shows, lib/source-items.ts), taken
 * away, or settled when the thing is done where it lives. Only todos a flow made are taken away or settled: an open one whose
 * source line starts with the flow's `source`. The writes are commands: the flow's permission "api", or each granted by its name. The kernel's own (always there: the
 * Calendar's flows and any connector's build on them, whether or not the Todos app is on). Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const text = (v: unknown): string => (v == null ? "" : String(v));
const day = (v: unknown): string => (/^\d{4}-\d{2}-\d{2}/.test(text(v)) ? text(v).slice(0, 10) : "");
/** Each is a command: the flow holds api, or was granted it by its name (permissions.commands) — a connector asks for just these. */
const need = (name: string, ctx: { perms: { api?: boolean; commands?: string[] } }) => {
  if (!ctx.perms.api && !commandGranted(ctx.perms.commands, name)) throw new Error(commandRefusal(name));
};
const list = (v: unknown) => (Array.isArray(v) ? v : []).slice(0, 200) as Record<string, unknown>[];

/** The thing's fields an item may carry (the todo's source card). */
const ITEM_FIELDS = "url, title, author, at, excerpt, state, site";

export const REF_TODO_ACTIONS: FlowAction[] = [
  {
    name: "todos.add-by-ref",
    group: "todos",
    label: "Todos for things with a ref, once each",
    summary: `Per item (items: [{ text, due, ref, source, ${ITEM_FIELDS} }]) a todo that carries the ref ("event:12@2026-11-16", "github:pr:owner/repo#12"): made once — when a todo has that ref already, none is made. With any of ${ITEM_FIELDS} the thing is kept as what the todo came from (its card: where it lives, a link, who, a few lines, its state there) — said anew on every run. { added: how many }`,
    input: [f("items", "json", { required: true })],
    output: "{ added }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      need("todos.add-by-ref", ctx);
      if (ctx.dryRun) return { added: 0 };
      const { addCalendarTodo } = await import("@/lib/todos/store");
      const { hasItemFields, saveSourceItem } = await import("@/lib/source-items");
      let added = 0;
      for (const x of list(i.items)) {
        if (!text(x?.text).trim() || !text(x?.ref)) continue;
        const ref = text(x.ref).slice(0, 200);
        if (hasItemFields(x)) saveSourceItem({ ref, site: x.site ?? x.source, title: x.title ?? x.text, url: x.url, author: x.author, at: x.at, excerpt: x.excerpt, state: x.state });
        if (addCalendarTodo({ text: text(x.text), due: day(x.due), ref, source: text(x.source) || "Plugin" })) added++;
      }
      return { added };
    },
  },
  {
    name: "todos.dismiss-by-ref",
    group: "todos",
    label: "Take away the todos made for refs",
    summary: "Per item (items: [{ ref }]) the todo that carries the ref, while it is open and its source line starts with `source` (a todo you made or worked on stays): dismissed. { dismissed: how many }",
    input: [f("items", "json", { required: true }), f("source", "text", { required: true })],
    output: "{ dismissed }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      need("todos.dismiss-by-ref", ctx);
      if (ctx.dryRun) return { dismissed: 0 };
      const { todoByRef, setTodoStatus } = await import("@/lib/todos/store");
      let dismissed = 0;
      for (const x of list(i.items)) {
        const made = text(x?.ref) ? todoByRef(text(x.ref)) : undefined;
        if (made && made.status === "open" && text(i.source) && made.source?.startsWith(text(i.source))) {
          setTodoStatus(made.id, "dismissed");
          dismissed++;
        }
      }
      return { dismissed };
    },
  },
  {
    name: "todos.settle-by-ref",
    group: "todos",
    label: "Settle the todos made for refs: done or no longer needed",
    summary: `Per item (items: [{ ref, status: done|dismissed, ${ITEM_FIELDS} }]) the todo that carries the ref, while it is open and its source line starts with \`source\` (a todo you made stays as it is, one closed already too): done (default — what hangs on it follows, as ticking it off) or dismissed. A state given (merged, closed) is kept on its card. { done, dismissed }`,
    input: [f("items", "json", { required: true }), f("source", "text", { required: true })],
    output: "{ done, dismissed }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      need("todos.settle-by-ref", ctx);
      if (ctx.dryRun) return { done: 0, dismissed: 0 };
      const source = text(i.source);
      if (!source) throw new Error("source: the start of the source line the flow gives its todos (\"GitHub\").");
      const { todoByRef, setTodoStatus } = await import("@/lib/todos/store");
      const { hasItemFields, saveSourceItem } = await import("@/lib/source-items");
      const out = { done: 0, dismissed: 0 };
      for (const x of list(i.items)) {
        const ref = text(x?.ref).slice(0, 200);
        const made = ref ? todoByRef(ref) : undefined;
        if (!made || !made.source?.startsWith(source)) continue;
        if (hasItemFields(x)) saveSourceItem({ ref, site: x.site, title: x.title, url: x.url, author: x.author, at: x.at, excerpt: x.excerpt, state: x.state });
        if (made.status !== "open") continue;
        const status = x.status === "dismissed" ? "dismissed" : "done";
        setTodoStatus(made.id, status);
        out[status]++;
      }
      return out;
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:todo-refs", REF_TODO_ACTIONS);
