import assert from "node:assert/strict";
import test, { before } from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

// The registrations the server brings at start (instrumentation imports plugins/contributions): a test brings them itself.
before(async () => void (await import("@/plugins/contributions")));

const ctx = (extra: Record<string, unknown> = {}) => ({ perms: { api: true }, ...extra }) as never;

test("todos by ref are the kernel's: there with neither the Calendar nor the Todos app on, a write a flow may do with “api”, never a view; a connector is granted just these by name", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("calendar", false);
  setInstalled("todos", false);
  const { flowAction, flowActions } = await import("@/plugins/workspace/flows/actions");
  const names = flowActions().map((a) => a.name);
  for (const n of ["todos.add-by-ref", "todos.dismiss-by-ref", "todos.settle-by-ref"]) {
    assert.equal(names.filter((x) => x === n).length, 1, `${n} listed once`);
    assert.deepEqual(flowAction(n)!.needs, ["api"]);
  }
  await assert.rejects(() => Promise.resolve(flowAction("todos.add-by-ref")!.run({ items: [] }, { perms: {} } as never)), /may not run “todos.add-by-ref”/);
  await assert.rejects(() => Promise.resolve(flowAction("todos.settle-by-ref")!.run({ items: [], source: "X" }, { perms: { commands: ["todos.add-by-ref"] } } as never)), /may not run “todos.settle-by-ref”/, "granted another command only");
  assert.deepEqual(await flowAction("todos.settle-by-ref")!.run({ items: [], source: "X" }, { perms: { commands: ["todos.settle-by-ref"] } } as never), { done: 0, dismissed: 0 }, "granted by its name: no api needed");
  const dry = await flowAction("todos.settle-by-ref")!.run({ items: [{ ref: "x:1" }], source: "X" }, ctx({ dryRun: true }));
  assert.deepEqual(dry, { done: 0, dismissed: 0 });
  const { viewMay } = await import("@/os/rights");
  for (const n of ["todos.add-by-ref", "todos.settle-by-ref"]) assert.equal(viewMay(n, "view"), false, `${n}: not a view's`);
});

test("a connector's todo: made once per ref, it shows the thing it came from (as the connector said it), settles when that is done there — only its own todos", async () => {
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  const add = (items: unknown[]) => flowAction("todos.add-by-ref")!.run({ items }, ctx()) as Promise<{ added: number }>;
  const settle = (items: unknown[], source: string) => flowAction("todos.settle-by-ref")!.run({ items, source }, ctx()) as Promise<{ done: number; dismissed: number }>;
  const pr = {
    text: "Review: Fix the login redirect (example/web#12)",
    ref: "example:pr:example/web#12",
    source: "Example · review requested",
    site: "Example",
    url: "https://example.org/example/web/pull/12",
    author: "a-person",
    at: "2026-03-01T08:00:00Z",
    excerpt: "Redirects back to the page you came from.",
    state: "open",
  };
  assert.deepEqual(await add([pr, { text: "", ref: "example:pr:example/web#13" }, { text: "no ref" }]), { added: 1 }, "an item without text or ref is skipped");
  assert.deepEqual(await add([{ ...pr, title: "Fix the login redirect (renamed)", url: "javascript:alert(1)" }]), { added: 0 }, "once per ref");

  const { todoByRef } = await import("@/lib/todos/store");
  const todo = todoByRef(pr.ref)!;
  assert.equal(todo.status, "open");
  assert.equal(todo.source, pr.source);
  const { todoSources } = await import("@/lib/todos/sources");
  const s = todoSources([todo], [])[pr.ref];
  assert.equal(s?.source, "item");
  if (s?.source !== "item") return;
  assert.equal(s.item.title, "Fix the login redirect (renamed)", "said anew on the next run");
  assert.equal(s.item.url, null, "a link that is not http(s) is dropped");
  assert.equal(s.item.site, "Example");
  assert.equal(s.item.author, "a-person");
  assert.equal(s.item.at, "2026-03-01T08:00:00.000Z");
  const { entityDone, entityHeadline } = await import("@/lib/entities-shared");
  assert.equal(entityHeadline(s), "Example: Fix the login redirect (renamed)");
  assert.equal(entityDone(s), false);

  assert.deepEqual(await settle([{ ref: pr.ref }], "Other"), { done: 0, dismissed: 0 }, "another flow's source: not its todo");
  assert.deepEqual(await settle([{ ref: pr.ref, state: "merged", url: pr.url }, { ref: "example:pr:example/web#99" }], "Example"), { done: 1, dismissed: 0 });
  const after = todoByRef(pr.ref)!;
  assert.equal(after.status, "done");
  const card = todoSources([after], [])[pr.ref];
  assert.equal(card?.source === "item" && card.item.state, "merged");
  assert.equal(card?.source === "item" && card.item.title, "Fix the login redirect (renamed)", "a field left out stays");
  assert.equal(card?.source === "item" && card.item.url, pr.url);
  assert.equal(card && entityDone(card), true, "merged: done where it lives");
  assert.deepEqual(await settle([{ ref: pr.ref, status: "dismissed" }], "Example"), { done: 0, dismissed: 0 }, "closed already: left as it is");

  await add([{ text: "Answer the issue", ref: "example:issue:example/web#7", source: "Example · assigned" }]);
  assert.deepEqual(await settle([{ ref: "example:issue:example/web#7", status: "dismissed" }], "Example"), { done: 0, dismissed: 1 });
  assert.equal(todoByRef("example:issue:example/web#7")!.status, "dismissed");
  const plain = todoSources([todoByRef("example:issue:example/web#7")!], []);
  assert.equal(plain["example:issue:example/web#7"], undefined, "no item fields: no card");

  await add([{ text: "Look at it", ref: "example:issue:example/web#8", source: "Example · mentioned" }]);
  const dismissed = await flowAction("todos.dismiss-by-ref")!.run({ items: [{ ref: "example:issue:example/web#8" }], source: "Example" }, ctx());
  assert.deepEqual(dismissed, { dismissed: 1 });
});
