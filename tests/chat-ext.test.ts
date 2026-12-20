import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

/**
 * Chat (zeff-plugins/plugins/chat-ext): talk to Zeff like in ChatGPT, and what it builds for you (a form, a tracker) is a message of the
 * conversation, drawn with <embed> and kept as an app on a click. Built of the kit alone: a package with an app view and a plugin chat
 * whose conversation — and what its tools showed — is a database.
 */
setupTempData();
const PLUGINS = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-plugins-"));
process.env.ZEFF_PLUGINS_DIR = PLUGINS;
const SOURCE = repoPlugin("chat-ext");
const SKIP = skipWithoutRepo("chat-ext");

before(async () => void (await import("@/plugins/contributions")));
after(() => fs.rmSync(PLUGINS, { recursive: true, force: true }));

test("the plugin folder is valid; on, it offers its package and a chat that keeps its conversation and what it built", { skip: SKIP }, async () => {
  fs.cpSync(SOURCE, path.join(PLUGINS, "chat-ext"), { recursive: true });
  const { checkPluginFolder } = await import("@/lib/ext/check");
  const checked = checkPluginFolder(path.join(PLUGINS, "chat-ext"));
  assert.deepEqual(checked.errors, [], checked.errors.join("; "));
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "work"]) setInstalled(id, true);
  const { setEnabled } = await import("@/lib/ext/registry");
  setEnabled("chat-ext", true);
  const { extChat } = await import("@/lib/work/ext-chat");
  const c = extChat("chat-ext.assistant")!;
  assert.ok(c);
  assert.equal(c.conversation?.shown, "Shown");
  assert.equal(c.home, "@chat-ext.i4", "what it builds goes under its Apps page");
  assert.ok(c.tools.includes("workspace_widget") && c.tools.includes("workspace_widget_docs"));
  assert.ok(!c.only, "a chat with you: its usual tools too");
  // (the view is kept as src/chat.html — the package has the same)
  const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE, "chat.package.json"), "utf8"));
  assert.equal(pkg.items.find((i: { id: string }) => i.id === "i2").schema.views[0].template, fs.readFileSync(path.join(SOURCE, "src", "chat.html"), "utf8").trim());
});

test("installed: the app draws Home, a chat with messages and what was built in it — without errors, only actions a view may do", { skip: SKIP }, async () => {
  const life = await import("@/plugins/workspace/package-life");
  const pkg = (await life.findOffered("chat-ext"))!;
  assert.deepEqual(life.checkRequirements(pkg), []);
  const r = await life.installTracked(pkg, null, { allow: true });
  assert.ok(r.remembered);
  const map = life.getInstalled("chat-ext")!.map;
  const store = await import("@/plugins/workspace/store");
  const chats = store.getDatabase(map.i2)!;
  const view = chats.schema.views.find((v) => v.id === "app")!;
  const conv = store.addRow(map.i2, { title: "Bücherliste", cells: {} });
  const { renderView } = await import("@/plugins/workspace/view-template");
  const draw = (state: Record<string, string>, m: unknown[] = []) =>
    renderView(view.template!, { rows: store.rowsOf(map.i2)!.rows, props: chats.schema.properties, titleName: chats.schema.titleName, state, data: { m: { rows: m, count: m.length } }, db: { id: map.i2, title: "Chats" } } as never);

  const home = draw({});
  assert.deepEqual(home.errors, [], JSON.stringify(home.errors));
  assert.match(JSON.stringify(home.nodes), /What do you want to do\?/);
  assert.match(JSON.stringify(home.nodes), /Bücherliste/, "recent chats");

  const widget = { kind: "widget", href: "#w", title: "Bücher", html: "<form></form>", libs: [], writes: [], ai: false, pageId: null };
  const open = draw({ conv: String(conv) }, [
    { id: 1, title: "x", Text: "Eine Liste für meine Bücher", Role: "you", Kind: "message", Run: 1, Order: 0 },
    { id: 2, title: "y", Text: "Hier ist ein Formular:", Role: "assistant", Kind: "message", Run: 1, Order: 1000 },
    { id: 3, title: "z", Text: "Bücher", Role: "assistant", Kind: "widget", Run: 1, Order: 1001, Shown: JSON.stringify(widget) },
  ]);
  assert.deepEqual(open.errors, [], JSON.stringify(open.errors));
  const nodes = JSON.stringify(open.nodes);
  assert.match(nodes, /"t":"embed"/);
  assert.match(nodes, /"t":"chat"/);
  assert.match(nodes, /chat-ext\.assistant/);
  assert.match(nodes, /Eine Liste für meine Bücher/);
  assert.match(nodes, new RegExp(`@chat-ext\\.i4`), "kept apps go under Apps");

  // Every action its buttons and data do is one a view may do (os/rights.ts)
  const { whyNot } = await import("@/os/rights");
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  for (const name of [...new Set([...view.template!.matchAll(/\bdo="([\w.-]+)"/g)].map((x) => x[1]))]) assert.equal(whyNot({ kind: "click" }, flowAction(name) ?? name), null, name);
});
