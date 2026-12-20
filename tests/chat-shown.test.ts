import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { setupTempData } from "./helpers";

/**
 * What Zeff's tools show in a plugin's chat (manifest chats[].conversation.shown): a widget the agent builds becomes a message of its own,
 * at the place it was said, its whole content kept as data — and a view draws it with <embed>, the widget with "Keep as app".
 */
setupTempData();
process.env.ZEFF_PLUGINS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
after(() => fs.rmSync(process.env.ZEFF_PLUGINS_DIR!, { recursive: true, force: true }));

test("a widget built in a plugin's chat is a message of the conversation where it was said — kept whole, drawn by <embed>", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  const { metaRun } = await import("@/plugins/workspace/meta");
  const { setEnabled } = await import("@/lib/ext/registry");
  const store = await import("@/plugins/workspace/store");
  const db = store.createPage({ kind: "database", title: "Messages" });
  store.updateSchema(db, {
    ...store.getDatabase(db)!.schema,
    properties: [
      { id: "text", name: "Text", type: "text" },
      { id: "conv", name: "Conversation", type: "text" },
      { id: "role", name: "Role", type: "select", options: [{ id: "a", name: "assistant", color: "blue" }, { id: "y", name: "you", color: "gray" }, { id: "s", name: "system", color: "gray" }] },
      { id: "kind", name: "Kind", type: "select", options: [{ id: "m", name: "message", color: "gray" }, { id: "w", name: "widget", color: "violet" }] },
      { id: "run", name: "Run", type: "number" },
      { id: "order", name: "Order", type: "number" },
      { id: "shown", name: "Shown", type: "text" },
    ],
  });
  metaRun("plugin.save", {
    id: "talker",
    manifest: {
      name: "Talker",
      apiVersion: 1,
      contributes: { chats: [{ id: "main", rules: "rules.md", tools: ["workspace_widget"], conversation: { database: String(db), text: "Text", role: "Role", roles: { you: "you", agent: "assistant", system: "system" }, key: "Conversation", kind: "Kind", run: "Run", order: "Order", shown: "Shown" } }] },
    },
    files: { "rules.md": "Help." },
  });
  setEnabled("talker", true);
  const { extChat, ensureChatTodo } = await import("@/lib/work/ext-chat");
  const todo = ensureChatTodo(extChat("talker.main")!, "c1", "Talker: c1");
  const work = await import("@/lib/work/store");
  const run = work.createRun({ ticket: "", todoId: todo, mode: "chat", provider: "claude", model: null, permissionMode: null, repo: null, prompt: "Eine Liste für meine Bücher" } as never);
  work.updateRun(run.id, { status: "running", startedAt: new Date().toISOString() });
  const { logPath } = await import("@/lib/work/log");
  fs.mkdirSync(path.dirname(logPath(run.id)), { recursive: true });
  const say = (content: unknown[]) => JSON.stringify({ type: "assistant", message: { content } });
  fs.writeFileSync(
    logPath(run.id),
    [
      say([{ type: "text", text: "Hier ist ein Formular:" }]),
      say([{ type: "tool_use", id: "t1", name: "mcp__zeff__workspace_widget", input: { title: "Bücher", html: "<form></form>" } }]),
      say([{ type: "text", text: "Trag sie ein." }]),
    ].join("\n") + "\n",
  );

  // The tool, called by the chat's run through Zeff's MCP guard (its result carries what it shows)
  const { guardTools } = await import("@/mcp/tool-guard");
  const handlers = new Map<string, (...a: unknown[]) => Promise<unknown>>();
  const server = { registerTool: (name: string, _def: unknown, h: (...a: unknown[]) => Promise<unknown>) => void handlers.set(name, h) };
  guardTools(server as never);
  const { withEmbeds } = await import("@/plugins/workspace/chat-embed");
  const embed = { kind: "widget" as const, href: "#w", title: "Bücher", html: "<form></form>", libs: [], writes: [db], ai: false, pageId: null };
  let through!: () => void;
  const wait = new Promise<void>((r) => (through = r));
  server.registerTool("workspace_widget", {}, async () => (await wait, withEmbeds({ content: [{ type: "text", text: "ready" }] }, [embed])));
  const { withCallerRun } = await import("@/mcp/caller");
  const call = withCallerRun(String(run.id), () => handlers.get("workspace_widget")!({ title: "Bücher" }));

  const conv = await import("@/plugins/workspace/chat-conversation");
  const kinds = () => conv.messagesOf(todo).map((m) => [m.kind, m.text]);
  // Not through yet: what came before it is there, the rest waits for it
  conv.syncChat(todo);
  assert.deepEqual(kinds(), [["message", "Hier ist ein Formular:"]]);
  through();
  await call;
  conv.syncChat(todo);
  assert.deepEqual(kinds(), [["message", "Hier ist ein Formular:"], ["widget", "Bücher"], ["message", "Trag sie ein."]]);
  const row = store.rawRows(db).find((r) => r.title.includes("Bücher") && r.cells.shown)!;
  assert.deepEqual(JSON.parse(String(row.cells.shown)), embed, "kept whole, as it was shown");
  conv.syncChat(todo);
  assert.equal(conv.messagesOf(todo).length, 3, "written once");

  // A chat that keeps nothing shown: its calls are not counted
  assert.equal(conv.shownBegin(999999, "workspace_widget"), null);

  // The view draws it with <embed> — no error, the value and where to keep it handed on
  const { renderView } = await import("@/plugins/workspace/view-template");
  const v = renderView(`{{#each rows}}<embed value="{{ Shown }}" keep="@talker.i1"/>{{/each}}`, { rows: [{ ...row, cells: row.cells }], props: store.getDatabase(db)!.schema.properties, titleName: "Name", state: {} } as never);
  assert.deepEqual(v.errors, []);
  const node = JSON.stringify(v.nodes);
  assert.match(node, /"t":"embed"/);
  assert.match(node, /Bücher/);
  assert.match(node, /@talker\.i1/);

  // Keep as app: a page of its own with the widget in it
  const { keepWidgetAsPageAction } = await import("@/plugins/workspace/actions/apps");
  const kept = await keepWidgetAsPageAction(null, { title: embed.title, html: embed.html, libs: [], writes: [db], ai: false });
  assert.ok(kept.ok);
  const page = store.getPage((kept as { pageId: number }).pageId)!;
  assert.equal(page.title, "Bücher");
  assert.equal((page.content.content[0] as { type: string }).type, "zeffApp");
});

test("a call the guard never saw holds nothing back once the AI has moved on — the chat shows what it says while it works", async () => {
  const { extChat, ensureChatTodo } = await import("@/lib/work/ext-chat");
  const todo = ensureChatTodo(extChat("talker.main")!, "c2", "Talker: c2");
  const work = await import("@/lib/work/store");
  const run = work.createRun({ ticket: "", todoId: todo, mode: "chat", provider: "claude", model: null, permissionMode: null, repo: null, prompt: "Memes" } as never);
  work.updateRun(run.id, { status: "running", startedAt: new Date().toISOString() });
  const { logPath } = await import("@/lib/work/log");
  const say = (content: unknown[]) => JSON.stringify({ type: "assistant", message: { content } });
  const result = (id: string) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "docs" }] } });
  const write = (lines: string[]) => fs.writeFileSync(logPath(run.id), lines.join("\n") + "\n");
  const lines = [
    say([{ type: "text", text: "Ich schaue nach, wie das geht." }]),
    say([{ type: "tool_use", id: "d1", name: "mcp__zeff__workspace_flow_docs", input: {} }]),
  ];
  write(lines);
  const conv = await import("@/plugins/workspace/chat-conversation");
  const texts = () => conv.messagesOf(todo).map((m) => m.text);
  conv.syncChat(todo);
  assert.deepEqual(texts(), ["Ich schaue nach, wie das geht."], "the call may only just be on its way: what follows it waits");
  write([...lines, result("d1"), say([{ type: "text", text: "Ich baue jetzt den Meme-Scroller." }])]);
  conv.syncChat(todo);
  assert.deepEqual(texts(), ["Ich schaue nach, wie das geht.", "Ich baue jetzt den Meme-Scroller."], "moved on: said at once, not when the run is over");
});

test("what a plugin's chat makes without naming a place goes to its home (manifest chats[].home) — a database, a page, a flow", async () => {
  const { metaRun } = await import("@/plugins/workspace/meta");
  const { setEnabled } = await import("@/lib/ext/registry");
  const store = await import("@/plugins/workspace/store");
  const apps = store.createPage({ title: "Apps" });
  metaRun("plugin.save", { id: "maker", manifest: { name: "Maker", apiVersion: 1, contributes: { chats: [{ id: "main", rules: "rules.md", home: String(apps) }] } }, files: { "rules.md": "Build." } });
  setEnabled("maker", true);
  const { extChat, ensureChatTodo } = await import("@/lib/work/ext-chat");
  const todo = ensureChatTodo(extChat("maker.main")!, "m1", "Maker: m1");
  const work = await import("@/lib/work/store");
  const run = work.createRun({ ticket: "", todoId: todo, mode: "chat", provider: "claude", model: null, permissionMode: null, repo: null, prompt: "Memes" } as never);
  work.updateRun(run.id, { status: "running", startedAt: new Date().toISOString() });
  const other = work.createRun({ ticket: "", todoId: ensureChatTodo(extChat("talker.main")!, "c3", "Talker: c3"), mode: "chat", provider: "claude", model: null, permissionMode: null, repo: null, prompt: "x" } as never);

  const { guardTools } = await import("@/mcp/tool-guard");
  const handlers = new Map<string, (...a: unknown[]) => Promise<unknown>>();
  const server = { registerTool: (name: string, _def: unknown, h: (...a: unknown[]) => Promise<unknown>) => void handlers.set(name, h) };
  guardTools(server as never);
  const got: unknown[] = [];
  for (const name of ["workspace_create_database", "workspace_create_page", "workspace_save_flow", "workspace_search"]) server.registerTool(name, {}, async (input: unknown) => (got.push([name, input]), { content: [] }));
  const { withCallerRun } = await import("@/mcp/caller");
  for (const name of ["workspace_create_database", "workspace_create_page", "workspace_save_flow"]) await withCallerRun(String(run.id), () => handlers.get(name)!({ title: "Memes" }));
  await withCallerRun(String(run.id), () => handlers.get("workspace_create_page")!({ title: "Elsewhere", parent: 5 }));
  await withCallerRun(String(run.id), () => handlers.get("workspace_search")!({ query: "x" }));
  await withCallerRun(String(other.id), () => handlers.get("workspace_create_page")!({ title: "No home" }));
  await handlers.get("workspace_create_page")!({ title: "Yours" });
  assert.deepEqual(got, [
    ["workspace_create_database", { title: "Memes", parent: apps }],
    ["workspace_create_page", { title: "Memes", parent: apps }],
    ["workspace_save_flow", { title: "Memes", parent: apps }],
    ["workspace_create_page", { title: "Elsewhere", parent: 5 }],
    ["workspace_search", { query: "x" }],
    ["workspace_create_page", { title: "No home" }],
    ["workspace_create_page", { title: "Yours" }],
  ]);
});
