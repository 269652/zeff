import assert from "node:assert/strict";
import vm from "node:vm";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * The browser's one connection to Zeff's changes (lib/live-events.ts): the shared worker (GET /api/events/worker) opens /api/events
 * once for all tabs of an account and passes each change to every tab still there.
 */
test("the shared worker: one connection per account route, each change to every tab, a tab gone gets nothing", async () => {
  const { GET } = await import("@/app/api/events/worker/route");
  const res = GET();
  assert.match(res.headers.get("content-type") ?? "", /^text\/javascript/);
  const code = await res.text();
  const run = (name: string) => {
    const opened: string[] = [];
    const sources: { listeners: Record<string, (e: { data: string }) => void> }[] = [];
    class FakeEventSource {
      listeners: Record<string, (e: { data: string }) => void> = {};
      constructor(url: string) {
        opened.push(url);
        sources.push(this);
      }
      addEventListener(type: string, fn: (e: { data: string }) => void) {
        this.listeners[type] = fn;
      }
    }
    const self: { name: string; onconnect?: (e: { ports: unknown[] }) => void } = { name };
    vm.runInNewContext(code, { self, EventSource: FakeEventSource });
    const port = () => {
      const got: unknown[] = [];
      const p = { got, onmessage: null as null | ((m: { data: unknown }) => void), postMessage: (m: unknown) => got.push(JSON.parse(JSON.stringify(m))), start: () => {} };
      self.onconnect!({ ports: [p] });
      return p;
    };
    const change = (topic: string) => sources[0].listeners.change({ data: topic });
    return { opened, port, change };
  };
  const w = run("zeff-events/privat");
  const a = w.port();
  const b = w.port();
  assert.deepEqual(w.opened, ["/privat/api/events"], "one connection for both tabs, under the account's route");
  w.change("todos");
  assert.deepEqual(a.got, [{ topic: "todos" }]);
  assert.deepEqual(b.got, [{ topic: "todos" }]);
  b.onmessage!({ data: "bye" });
  w.change("work");
  assert.deepEqual(b.got, [{ topic: "todos" }], "a tab that went away is told nothing more");
  assert.deepEqual(a.got, [{ topic: "todos" }, { topic: "work" }]);
  b.onmessage!({ data: "hi" });
  w.change("sync");
  assert.deepEqual(b.got.at(-1), { topic: "sync" }, "back from the back/forward cache: told again");

  assert.deepEqual(run("zeff-events").opened.length, 0, "nothing opened before a tab connects");
  const first = run("zeff-events");
  first.port();
  assert.deepEqual(first.opened, ["/api/events"], "the first account: no route");
  const odd = run('zeff-events/../x"');
  odd.port();
  assert.deepEqual(odd.opened, ["/api/events"], "a name that is no account route opens the plain one");
});

/** kernel/storage/memo.ts: a value worked out from the database is kept until the database changes — a write here or by another connection. */
test("dbMemo: kept until a write, by this connection or another", async () => {
  const { dbMemo } = await import("@/kernel/storage/memo");
  const { getSqlite } = await import("@/db");
  const Database = (await import("better-sqlite3")).default;
  const db = getSqlite();
  db.exec("create table if not exists memo_probe (n integer)");
  let runs = 0;
  const read = () =>
    dbMemo("probe", () => {
      runs++;
      return (db.prepare("select count(*) n from memo_probe").get() as { n: number }).n;
    });
  assert.equal(read(), 0);
  assert.equal(read(), 0);
  assert.equal(runs, 1, "asked again without a write: kept");
  db.prepare("insert into memo_probe values (1)").run();
  assert.equal(read(), 1, "a write of this connection");
  assert.equal(runs, 2);
  const other = new Database(db.name);
  other.prepare("insert into memo_probe values (2)").run();
  other.close();
  assert.equal(read(), 2, "a write of another connection (a script, the sync host)");
  assert.equal(runs, 3);
  assert.equal(read(), 2);
  assert.equal(runs, 3);
});

/** The Workspace's reads that every page makes, kept cheap: the tree kept until a write, the row counts in one query. */
test("the tree follows every write; row counts are rawRows' counts", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  const store = await import("@/plugins/workspace/store");
  const before = store.tree().length;
  const page = store.createPage({ title: "Speed probe" });
  assert.equal(store.tree().length, before + 1, "a new page is in the tree at once");
  store.updatePage(page, { title: "Speed probe, renamed" });
  assert.equal(store.tree().find((x) => x.id === page)?.title, "Speed probe, renamed");
  const t = store.tree();
  t.length = 0;
  assert.equal(store.tree().length, before + 1, "what a caller does with its list doesn't change the kept one");
  const dbId = store.createPage({ title: "Counted", kind: "database" });
  store.addRow(dbId, { title: "a" });
  store.addRow(dbId, { title: "b" });
  assert.equal(store.rowCounts().get(dbId), store.rawRows(dbId).length);
  assert.equal(store.rawRowCount(dbId), 2);
});
