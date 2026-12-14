import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

setupTempData();

/**
 * The Trello connector (zeff-plugins/plugins/trello-ext), against a Trello kept in memory with made-up boards: a board becomes a
 * Workspace board with Trello's lists in Trello's order, its cards with their labels, members, due dates and descriptions; a card
 * dropped into another list is moved on Trello — the plugin's only write, and only then. Kit only: no code of the kernel for Trello.
 */
const skip = skipWithoutRepo("trello-ext");

type TList = { id: string; name: string; pos: number; closed?: boolean };
type TCard = { id: string; name: string; idList: string; pos: number; labels: { name: string; color: string }[]; idMembers: string[]; due: string | null; dueComplete: boolean; desc: string; closed?: boolean };
type TBoard = { id: string; shortLink: string; name: string; lists: TList[]; cards: TCard[]; members: { id: string; username: string; fullName: string }[] };

const hex = (n: number, at = 0x65a1b2c3) => at.toString(16) + n.toString(16).padStart(16, "0");
const tr = {
  boards: [] as TBoard[],
  auth: `OAuth oauth_consumer_key="testkey0123", oauth_token="testtoken0123456789"`,
  writes: [] as { card: string; idList: string }[],
  mayWrite: false,
  calls: [] as string[],
};
const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeTrello(input: string | URL, init?: RequestInit): Response {
  const url = new URL(String(input));
  assert.equal(url.hostname, "api.trello.com", "only Trello's API");
  assert.ok(!url.searchParams.has("key") && !url.searchParams.has("token"), "the key and token never in an address");
  const method = String(init?.method ?? "GET");
  tr.calls.push(`${method} ${url.pathname}`);
  if (new Headers(init?.headers).get("authorization") !== tr.auth) return new Response("invalid token", { status: 401 });
  const board = (idOrShort: string) => tr.boards.find((b) => b.id === idOrShort || b.shortLink === idOrShort);
  let m = /^\/1\/boards\/([A-Za-z0-9]+)$/.exec(url.pathname);
  if (m) {
    const b = board(m[1]);
    return b ? json({ id: b.id, name: b.name, url: `https://trello.example/b/${b.shortLink}/x`, shortLink: b.shortLink, closed: false }) : new Response("The requested resource was not found.", { status: 404 });
  }
  m = /^\/1\/boards\/([a-f0-9]{24})\/(lists|members|cards)$/.exec(url.pathname);
  if (m) {
    const b = board(m[1])!;
    assert.equal(b.id, m[1], "the rest read by the board's own id");
    // Trello hands its lists in any order (pos says it), and a card of an archived list as open.
    if (m[2] === "lists") return json(b.lists.filter((l) => !l.closed).reverse().map((l) => ({ id: l.id, name: l.name, pos: l.pos })));
    if (m[2] === "members") return json(b.members);
    return json(b.cards.filter((c) => !c.closed).map((c) => ({ ...c, shortUrl: `https://trello.example/c/${c.id.slice(-8)}`, dateLastActivity: "2026-12-01T09:00:00.000Z" })));
  }
  m = /^\/1\/cards\/([a-f0-9]{24})$/.exec(url.pathname);
  if (m) {
    const b = tr.boards.find((x) => x.cards.some((c) => c.id === m![1]));
    const card = b?.cards.find((c) => c.id === m![1]);
    if (!b || !card) return new Response("not found", { status: 404 });
    if (method === "GET") return json({ id: card.id, idBoard: b.id, idList: card.idList });
    assert.equal(method, "PUT");
    assert.ok(tr.mayWrite, "a write to Trello only when a card is dropped");
    const body = JSON.parse(String(init?.body)) as { idList: string };
    tr.writes.push({ card: card.id, idList: body.idList });
    card.idList = body.idList;
    return json({ id: card.id, idList: card.idList });
  }
  return new Response("not found", { status: 404 });
}

const roadmap: TBoard = {
  id: hex(1, 0x65000001),
  shortLink: "AbCd1234",
  name: "Roadmap",
  lists: [
    { id: hex(11), name: "Ideas", pos: 1024 },
    { id: hex(12), name: "Doing", pos: 2048 },
    { id: hex(13), name: "Done", pos: 4096 },
    { id: hex(14), name: "Old", pos: 8192, closed: true },
  ],
  members: [{ id: hex(91), username: "ana", fullName: "Ana Example" }],
  cards: [
    { id: hex(101), name: "Export as CSV", idList: hex(11), pos: 2, labels: [{ name: "export", color: "green" }, { name: "", color: "red" }], idMembers: [hex(91)], due: "2026-12-20T12:00:00.000Z", dueComplete: false, desc: "Comma separated, **UTF-8**." },
    { id: hex(102), name: "Faster search", idList: hex(12), pos: 1, labels: [], idMembers: [], due: null, dueComplete: false, desc: "" },
    { id: hex(103), name: "In an archived list", idList: hex(14), pos: 1, labels: [], idMembers: [], due: null, dueComplete: false, desc: "" },
    { id: hex(104), name: "Archived card", idList: hex(11), pos: 3, labels: [], idMembers: [], due: null, dueComplete: false, desc: "", closed: true },
  ],
};
const other: TBoard = { id: hex(2, 0x65000002), shortLink: "ZzYy9876", name: "Other", lists: [{ id: hex(21), name: "Ideas", pos: 1 }], members: [], cards: [{ id: hex(201), name: "Elsewhere", idList: hex(21), pos: 1, labels: [], idMembers: [], due: null, dueComplete: false, desc: "" }] };

before(async () => {
  if (skip) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-trello-ext-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("trello-ext"), path.join(dir, "trello-ext"), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  await import("@/plugins/workspace/server");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  assert.ok(reg.getPlugin("trello-ext"), "the plugin is found (its manifest valid)");
  reg.setEnabled("trello-ext", true);
  (await import("@/lib/ext/plugin-settings")).saveSettings("trello-ext", reg.getPlugin("trello-ext")!.manifest, {
    TRELLO_KEY: "testkey0123",
    TRELLO_TOKEN: "testtoken0123456789",
    TRELLO_BOARDS: "https://trello.com/b/AbCd1234/roadmap\nhttps://trello.com/b/AbCd1234/roadmap-again, not a board",
  });
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => fakeTrello(input, init)) as typeof fetch;
  const life = await import("@/plugins/workspace/package-life");
  const pkg = await life.offeredPackage("trello-ext");
  assert.ok(pkg, "the plugin brings its package");
  await life.installTracked(pkg!, null, { allow: true });
  const flows = await import("@/plugins/workspace/flows/store");
  for (const name of ["trello.sync-boards", "trello.move-card"]) {
    const f = flows.flowByName(name)!;
    assert.ok(f, name);
    assert.equal(f.permissions?.api, undefined, `${name}: not api`);
    flows.saveFlow(f.pageId, { ...f, triggers: [] });
  }
});
after(() => {
  globalThis.fetch = realFetch;
});

const runIt = async (name: string): Promise<Record<string, unknown>> => {
  const { runFlow } = await import("@/plugins/workspace/flows/engine");
  const r = await runFlow(name, {});
  assert.equal(r.status, "done", r.error ?? JSON.stringify(r.output));
  return r.output as Record<string, unknown>;
};
const dbId = async () => (await import("@/lib/prefs")).getPref<number | null>("ext.mirror.trello-ext.cards#AbCd1234", null)!;
const columnsOf = async () => {
  const ws = await import("@/plugins/workspace/store");
  return ws.getDatabase(await dbId())!.schema.properties.find((p) => p.id === "list")!.options!.map((o) => o.name);
};
const listOf = async (key: string) => {
  const ws = await import("@/plugins/workspace/store");
  const d = ws.getDatabase(await dbId())!;
  const r = ws.rawRows(d.page.id).find((x) => x.cells.key === key)!;
  return d.schema.properties.find((p) => p.id === "list")!.options!.find((o) => o.id === r.cells.list)?.name ?? null;
};

test("a Trello board becomes a Workspace board: Trello's open lists in Trello's order, its open cards with labels, members, due date and description — reading only", { skip }, async () => {
  tr.boards = [roadmap, other];
  const out = await runIt("trello.sync-boards");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.match(String(out.message), /^1 boards mirrored\.$/, "a board named twice is mirrored once");
  assert.equal(tr.writes.length, 0);
  assert.ok(tr.calls.every((c) => c.startsWith("GET ")), "reads only");

  const ws = await import("@/plugins/workspace/store");
  const db = await dbId();
  assert.ok(db, "the board's database");
  const d = ws.getDatabase(db)!;
  assert.equal(d.page.title, "Roadmap");
  assert.equal(d.schema.views.find((v) => v.type === "board")?.groupBy, "list", "a board by Trello's lists");
  assert.deepEqual(await columnsOf(), ["Ideas", "Doing", "Done"], "the open lists, in Trello's order");
  const rows = ws.rawRows(db);
  assert.deepEqual(rows.map((r) => r.title).sort(), ["Export as CSV", "Faster search"], "no archived card, no card of an archived list");
  const csv = rows.find((r) => r.cells.key === hex(101))!;
  const labels = d.schema.properties.find((p) => p.id === "labels")!.options!;
  assert.deepEqual((csv.cells.labels as string[]).map((id) => labels.find((o) => o.id === id)?.name), ["export", "red"], "a label without a name by its colour");
  assert.equal(csv.cells.members, "Ana Example");
  assert.equal(csv.cells.due, "2026-12-20");
  assert.equal(csv.cells.url, `https://trello.example/c/${hex(101).slice(-8)}`);
  assert.equal(await listOf(hex(101)), "Ideas");

  const { runLambda } = await import("@/plugins/workspace/lambdas/run");
  const { getLambda } = await import("@/plugins/workspace/lambdas/store");
  const status = await runLambda(getLambda("trello.status")!, {}, {});
  assert.ok(status.ok, JSON.stringify(status));
  const s = status.ok ? (status.result as { credentialsSet: boolean; boardsSet: boolean; boards: { database: number; title: string }[] }) : null;
  assert.deepEqual({ c: s?.credentialsSet, b: s?.boardsSet, boards: s?.boards.map((b) => [b.title, b.database]) }, { c: true, b: true, boards: [["Roadmap", db]] }, "the page lists the board, with its database");

  const pkg = JSON.parse(fs.readFileSync(path.join(repoPlugin("trello-ext"), "trello.package.json"), "utf8")) as { blocks: { def: { name: string; template: string } }[] };
  const { renderView } = await import("@/plugins/workspace/view-template");
  const { viewMay } = await import("@/os/rights");
  const blocks = pkg.blocks.map((b) => ({ params: [], description: "", ...b.def }));
  for (const b of pkg.blocks) {
    const r = renderView(b.def.template, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data: { s }, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never, { blocks: blocks as never });
    assert.deepEqual(r.errors, [], b.def.name);
    for (const m of b.def.template.matchAll(/<data\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "view"), `${b.def.name}: a view can't read ${m[1]}`);
    for (const m of b.def.template.matchAll(/<(?:button|on)\b[^>]*\bdo="([^"]+)"/g)) assert.ok(viewMay(m[1], "click"), `${b.def.name}: a button can't do ${m[1]}`);
  }
});

test("a card dropped into another list is moved on Trello, then mirrored again; only a card of that board; Trello's lists change, the board follows", { skip }, async () => {
  const ws = await import("@/plugins/workspace/store");
  const d = ws.getDatabase(await dbId())!;
  const done = d.schema.properties.find((p) => p.id === "list")!.options!.find((o) => o.name === "Done")!.id;
  const row = ws.rawRows(d.page.id).find((x) => x.cells.key === hex(101))!;
  const { moveMirroredCardAction } = await import("@/plugins/workspace/actions/flows");
  tr.writes = [];
  tr.mayWrite = true;
  const moved = await moveMirroredCardAction(row.id, done);
  tr.mayWrite = false;
  assert.equal(moved.ok, true, moved.ok ? "" : moved.error);
  assert.equal(moved.ok && moved.message, "Moved to “Done” on Trello.");
  assert.deepEqual(tr.writes, [{ card: hex(101), idList: hex(13) }], "one write: the card into Trello's list Done");
  assert.equal(await listOf(hex(101)), "Done", "mirrored again: in its new list");

  // A card of another board is never moved through this board's name.
  const { runLambda } = await import("@/plugins/workspace/lambdas/run");
  const { getLambda } = await import("@/plugins/workspace/lambdas/store");
  tr.mayWrite = true;
  const foreign = await runLambda(getLambda("trello.move")!, { part: "AbCd1234", key: hex(201), column: "Ideas" }, {});
  tr.mayWrite = false;
  assert.equal(foreign.ok, false);
  assert.match(foreign.ok ? "" : String(foreign.error), /isn't on this board/);
  assert.equal(tr.writes.length, 1, "nothing written for it");

  roadmap.lists.splice(1, 0, { id: hex(15), name: "Review", pos: 1500 });
  roadmap.lists.find((l) => l.name === "Done")!.closed = true;
  roadmap.cards.find((c) => c.id === hex(101))!.idList = hex(15);
  await runIt("trello.sync-boards");
  assert.deepEqual(await columnsOf(), ["Ideas", "Review", "Doing"], "a list added in its place, an archived one gone");
  assert.equal(await listOf(hex(101)), "Review");
});

test("a refused token: the boards stay as they are, and the notice says to make a new token — not to sign in in a browser", { skip }, async () => {
  const ws = await import("@/plugins/workspace/store");
  const before2 = ws.rawRows(await dbId()).length;
  const good = tr.auth;
  tr.auth = "something else";
  const out = await runIt("trello.sync-boards");
  assert.equal(out.ok, false);
  assert.equal(ws.rawRows(await dbId()).length, before2, "nothing taken away on a failed read");
  const { listAttention } = await import("@/lib/attention");
  const notice = (await listAttention()).find((a) => a.key === "login:trello") as { body?: string; href?: string } | undefined;
  assert.ok(notice, "a notice");
  assert.match(String(notice.body), /token was refused: make a new one/);
  assert.doesNotMatch(String(notice.body), /automation Chrome/);
  tr.auth = good;
  assert.equal((await runIt("trello.sync-boards")).ok, true);
  assert.ok(!(await listAttention()).some((a) => a.key === "login:trello"), "the notice goes once it works");
});
