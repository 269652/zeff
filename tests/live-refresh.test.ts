import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/** What a sync brought reaches the open pages: one topic "sync" for any step, and the sync host's topics (workspace, sync) are passed on to the web server. */
test("a change of the topic sync is told to the pages that follow", async () => {
  const { emitChange, onChange } = await import("@/lib/events");
  const seen: string[] = [];
  const off = onChange((t) => seen.push(t));
  emitChange("sync");
  emitChange("workspace");
  off();
  assert.deepEqual(seen, ["sync", "workspace"]);
});

test("the sync host tells the web server: workspace and sync get through, what is unknown does not, no token no entry", async () => {
  process.env.ZEFF_SYNC_TOKEN = "t0ken";
  const { onChange } = await import("@/lib/events");
  const { POST } = await import("@/app/api/host-event/route");
  const seen: string[] = [];
  const off = onChange((t) => seen.push(t));
  const call = (topic: string, token = "t0ken") => POST(new Request("http://x/api/host-event", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ topic }) }));
  assert.equal((await call("workspace")).status, 200);
  assert.equal((await call("sync")).status, 200);
  await call("nonsense");
  assert.equal((await call("sync", "wrong")).status, 401);
  off();
  assert.deepEqual(seen, ["workspace", "sync"]);
});

test("the pages follow: every page refreshes on a sync, the live ones on their own topics too", async () => {
  const { topicsFor } = await import("@/components/live-topics");
  assert.ok(topicsFor("/workspace/1317").includes("sync"));
  assert.deepEqual(topicsFor("/settings/mail"), ["sync"]);
  assert.deepEqual(topicsFor("/mail"), ["sync"]);
  assert.deepEqual(topicsFor("/todos"), ["work", "todos", "attention", "sync"]);
  assert.deepEqual(topicsFor("/kanban"), ["sync"], "(Kanban went: its old links lead to the Workspace)");
});

test("a page follows its own account's changes only — a change relayed by the sync host keeps its account", async () => {
  process.env.ZEFF_SYNC_TOKEN = "t0ken";
  const a = await import("@/db/accounts");
  const { emitChange } = await import("@/lib/events");
  const { GET } = await import("@/app/api/events/route");
  const { POST } = await import("@/app/api/host-event/route");
  const other = a.addAccount("Kollegin", "#336699");
  const mine = a.currentAccountId();
  assert.notEqual(other.id, mine);

  // A page of my account, following /api/events.
  const ctl = new AbortController();
  const res = await a.withAccount(mine, () => GET(new Request("http://x/api/events", { signal: ctl.signal })));
  const reader = res.body!.getReader();
  const got: string[] = [];
  const reading = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const r = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (r.done) return;
      for (const m of dec.decode(r.value).matchAll(/data: (\w+)/g)) got.push(m[1]);
    }
  })();

  a.withAccount(other.id, () => emitChange("sync"));
  a.withAccount(mine, () => emitChange("workspace"));
  const relay = (topic: string, account?: string) => POST(new Request("http://x/api/host-event", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer t0ken" }, body: JSON.stringify({ topic, ...(account ? { account } : {}) }) }));
  await relay("todos", other.id);
  await relay("work", mine);
  await new Promise((r) => setTimeout(r, 50));
  ctl.abort();
  await reader.cancel().catch(() => undefined);
  await reading;
  assert.deepEqual(got, ["workspace", "work"], "the other account's sync and its relayed change aren't mine");
});
