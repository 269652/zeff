import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Hints (lib/hints, docs/hints.md): a short note a flow leaves for you on a page of Zeff — shown there until you close it or it
 * runs out; put again it is the same hint, and one you closed stays closed; only a flow granted `hints` leaves one; its link
 * goes to a page of Zeff, never elsewhere.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  return { hints: await import("@/lib/hints"), s: await import("@/plugins/workspace/flows/store"), e: await import("@/plugins/workspace/flows/engine") };
}

let n = 0;
const name = (base: string) => `${base}.h${++n}`;

test("a hint shows on its page until you close it; put again it is the same one, and stays closed", async () => {
  const { hints } = await world();
  const now = new Date(2026, 11, 2, 12);
  const a = hints.putHint({ key: "t.slow", page: "/workspace/[id]", ref: 12, text: "This view takes 9 s to load.", href: "/workspace/40", label: "See why" }, now);
  assert.equal(a.shown, true);
  hints.putHint({ key: "t.all", page: "/workspace/[id]", text: "A hint for every Workspace page." }, now);
  hints.putHint({ key: "t.todos", page: "/todos", text: "For the Todos page." }, now);
  assert.deepEqual(hints.hintsFor("/workspace/[id]", "12", now).map((h) => h.key), ["t.all", "t.slow"]);
  assert.deepEqual(hints.hintsFor("/workspace/[id]", "13", now).map((h) => h.key), ["t.all"]);
  assert.deepEqual(hints.hintsFor("/todos", "", now).map((h) => [h.text, h.href]), [["For the Todos page.", null]]);
  assert.deepEqual(hints.hintsFor("/mail", "", now), []);
  // (put again: the same hint, its text renewed)
  const again = hints.putHint({ key: "t.slow", page: "/workspace/[id]", ref: 12, text: "This view takes 11 s to load." }, now);
  assert.deepEqual([again.id, again.shown], [a.id, true]);
  assert.equal(hints.hintsFor("/workspace/[id]", "12", now).find((h) => h.key === "t.slow")?.text, "This view takes 11 s to load.");
  // (closed: gone, and it stays gone when its flow puts it once more)
  hints.dismissHint(a.id, now);
  assert.deepEqual(hints.hintsFor("/workspace/[id]", "12", now).map((h) => h.key), ["t.all"]);
  assert.equal(hints.putHint({ key: "t.slow", page: "/workspace/[id]", ref: 12, text: "Still slow." }, now).shown, false);
  assert.deepEqual(hints.hintsFor("/workspace/[id]", "12", now).map((h) => h.key), ["t.all"]);
  // (taken back by its flow)
  assert.equal(hints.clearHint("t.all"), true);
  assert.equal(hints.clearHint("t.all"), false);
});

test("a hint runs out, at most three show, a link leaves Zeff never, a text is one short line", async () => {
  const { hints } = await world();
  const now = new Date(2026, 11, 2, 12);
  hints.putHint({ key: "x.short", page: "/mail", text: "Two days only.", days: 2 }, now);
  assert.equal(hints.hintsFor("/mail", "", new Date(now.getTime() + 864e5)).length, 1);
  assert.equal(hints.hintsFor("/mail", "", new Date(now.getTime() + 3 * 864e5)).length, 0);
  for (let i = 0; i < 5; i++) hints.putHint({ key: `x.many.${i}`, page: "/kanban", text: `Hint ${i}` }, now);
  assert.deepEqual(hints.hintsFor("/kanban", "", now).map((h) => h.text), ["Hint 4", "Hint 3", "Hint 2"]);
  for (const href of ["https://evil.example/x", "//evil.example", "javascript:alert(1)", "evil"]) {
    hints.putHint({ key: "x.link", page: "/jobs", text: "t", href, label: "Go" }, now);
    assert.deepEqual([hints.hintsFor("/jobs", "", now)[0].href, hints.hintsFor("/jobs", "", now)[0].label], [null, null]);
  }
  hints.putHint({ key: "x.text", page: "/jobs", text: `  two\nlines ${"x".repeat(400)}` }, now);
  const t = hints.hintsFor("/jobs", "", now).find((h) => h.key === "x.text")!.text;
  assert.ok(t.startsWith("two lines x") && t.length === 300);
  assert.throws(() => hints.putHint({ key: "bad key!", page: "/jobs", text: "t" }), /needs a key/);
  assert.throws(() => hints.putHint({ key: "x.empty", page: "/jobs", text: "  " }), /needs a text/);
  // (a page named with what it was opened for is cleaned as lib/usage cleans it)
  hints.putHint({ key: "x.page", page: "/workspace/12", text: "t" }, now);
  assert.equal(hints.hintsFor("/workspace/[n]", "", now).length, 1);
  // (long over: removed)
  assert.ok(hints.pruneHints(new Date(now.getTime() + 200 * 864e5)) >= 5);
});

test("only a flow granted `hints` leaves one; a dry run leaves none", async () => {
  const { hints, s, e } = await world();
  const put = (permissions: Record<string, unknown>, key: string) =>
    s.createFlow({ name: name("hint"), permissions, nodes: [{ id: "h", kind: "action", action: "hint.put", input: { key, page: "/todos", text: "You sort this list by hand every morning." } }], output: "{{ steps.h }}" });
  const refused = await e.runFlow(put({}, "f.no"), {});
  assert.equal(refused.status, "failed");
  assert.match(String(refused.error), /may not leave hints/);
  const dry = await e.runFlow(put({ hints: true }, "f.dry"), {}, { dry: true });
  assert.equal(dry.status, "done");
  assert.equal(hints.hintsFor("/todos").some((h) => h.key === "f.dry"), false);
  const flow = put({ hints: true }, "f.yes");
  const done = await e.runFlow(flow, {});
  assert.equal(done.status, "done", String(done.error));
  const shown = hints.hintsFor("/todos").find((h) => h.key === "f.yes");
  assert.deepEqual([shown?.text, shown?.source], ["You sort this list by hand every morning.", flow.name]);
});
