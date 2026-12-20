import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * What you are likely to do next (src/rsi/anticipate.ts, the view action trail.next): read from the trail — names and numbers only, no
 * AI — where you usually go from the page you are at, and at a sitting's start where the last one ended. A plugin shows it in a strip on
 * every page (manifest bars).
 */
setupTempData();

const at = (day: number, h: number, m: number) => new Date(Date.UTC(2026, 11, day, h, m)).toISOString();
const page = (iso: string, name: string, ref = "") => ({ at: iso, kind: "page", name, ref });
/** (The Workspace page the trail of the second test went to.) */
let board = 0;

test("from here you usually go there: what followed this page twice or more, the recent and the same hour counting more; a sitting's start offers where the last one ended", async () => {
  const { nextSteps, hereOf, hrefOf } = await import("@/rsi/anticipate");
  assert.deepEqual(hereOf("/workspace/12?x=1", ["/workspace/[id]", "/heute"]), { name: "/workspace/[id]", ref: "12" });
  assert.deepEqual(hereOf("/heute/", ["/workspace/[id]", "/heute"]), { name: "/heute", ref: "" });
  assert.equal(hrefOf("/workspace/[id]", "7"), "/workspace/7");
  assert.equal(hrefOf("/jira/[key]/[tab]", "7"), null, "a route Zeff can't build an address for");

  const trail = [
    // three mornings: Today → the board (12), twice Today → mail
    page(at(10, 8, 0), "/heute"), page(at(10, 8, 1), "/workspace/[id]", "12"), page(at(10, 8, 5), "/mail"),
    page(at(11, 8, 0), "/heute"), page(at(11, 8, 1), "/workspace/[id]", "12"),
    page(at(12, 8, 0), "/heute"), page(at(12, 8, 2), "/mail"), page(at(12, 8, 3), "/heute"), page(at(12, 8, 4), "/workspace/[id]", "12"),
    page(at(13, 8, 0), "/heute"), page(at(13, 8, 1), "/mail"),
    // once Today → settings: chance
    page(at(14, 8, 0), "/heute"), page(at(14, 8, 1), "/settings"),
    // yesterday evening's sitting ended on page 40
    page(at(18, 17, 0), "/heute"), page(at(18, 17, 30), "/workspace/[id]", "40"),
  ];
  const now = new Date(at(19, 8, 0));
  const steps = nextSteps(trail as never, { name: "/heute", ref: "" }, now);
  assert.deepEqual(steps.map((s) => [s.kind, s.href, s.n]), [["resume", "/workspace/40", 1], ["next", "/workspace/12", 3], ["next", "/mail", 2]]);
  assert.ok(steps[1].share > steps[2].share);
  // On the page where it ended: no resume — and nothing it never was followed by
  assert.deepEqual(nextSteps(trail as never, { name: "/workspace/[id]", ref: "40" }, now).map((s) => s.kind), []);
  // In the middle of a sitting: no resume
  const busy = [...trail, page(at(19, 7, 58), "/mail"), page(at(19, 7, 59), "/heute")];
  assert.deepEqual(nextSteps(busy as never, { name: "/heute", ref: "" }, now).map((s) => s.kind), ["next", "next"]);
});

test("trail.next reads by itself what you did — the Workspace page's title in words — and a plugin's strip is declared in its manifest", async () => {
  const { setInstalled } = await import("@/plugins/state");
  setInstalled("workspace", true);
  await import("@/plugins/contributions");
  const store = await import("@/plugins/workspace/store");
  board = store.createPage({ title: "Board", icon: "📋" });
  const { recordUse } = await import("@/lib/usage");
  const t0 = Date.now() - 3 * 864e5;
  for (let d = 0; d < 3; d++) {
    recordUse({ kind: "page", name: "/heute" }, new Date(t0 + d * 864e5));
    recordUse({ kind: "page", name: "/workspace/[id]", ref: String(board) }, new Date(t0 + d * 864e5 + 60000));
    recordUse({ kind: "page", name: "/mail" }, new Date(t0 + d * 864e5 + 120000));
  }
  const { runUserAction } = await import("@/plugins/workspace/actions/flows");
  const r = (await runUserAction("trail.next", { path: "/heute" }, { auto: true })) as { ok: true; output: { steps: { kind: string; href: string; title: string; n: number }[] } };
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.output.steps.map((s) => [s.kind, s.href, s.title, s.n]), [["resume", "/mail", "Mail", 1], ["next", `/workspace/${board}`, "📋 Board", 3]]);

  const { manifestSchema } = await import("@/lib/ext/manifest");
  const m = manifestSchema.parse({ id: "nexty", name: "Next", version: "0.1.0", apiVersion: 1, contributes: { bars: [{ id: "next", block: "nexty.bar" }] } });
  assert.deepEqual(m.contributes.bars, [{ id: "next", block: "nexty.bar" }]);
});

test("what you use most (kind often, twice or more, the recent counting more — not where you are), and where you are in words: what a small model picks from", async () => {
  const { oftenPages } = await import("@/rsi/anticipate");
  const trail = [
    page(at(1, 9, 0), "/settings"), page(at(2, 9, 0), "/settings"), page(at(3, 9, 0), "/settings"),
    page(at(17, 9, 0), "/workspace/[id]", "12"), page(at(18, 9, 0), "/workspace/[id]", "12"),
    page(at(18, 10, 0), "/mail"), page(at(18, 11, 0), "/mail"), page(at(18, 12, 0), "/mail"),
    page(at(18, 13, 0), "/jira/[key]/[tab]", "x"), page(at(18, 14, 0), "/jira/[key]/[tab]", "x"),
    page(at(18, 15, 0), "/once"),
  ];
  const now = new Date(at(19, 8, 0));
  assert.deepEqual(oftenPages(trail as never, { name: "/heute", ref: "" }, now).map((s) => [s.kind, s.href, s.n]), [["often", "/mail", 3], ["often", "/workspace/12", 2], ["often", "/settings", 3]]);
  assert.deepEqual(oftenPages(trail as never, { name: "/mail", ref: "" }, now, { max: 1 }).map((s) => s.href), ["/workspace/12"], "not where you are");

  const { runUserAction } = await import("@/plugins/workspace/actions/flows");
  const r = (await runUserAction("trail.next", { path: "/mail" }, { auto: true })) as { ok: true; output: { here: { href: string; title: string }; often: { href: string; title: string }[] } };
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.output.here, { href: "/mail", title: "Mail" });
  assert.deepEqual(r.output.often.map((s) => [s.href, s.title]), [[`/workspace/${board}`, "📋 Board"], ["/heute", "Heute"]], "(the board a minute later each day: a little more recent)");
});
