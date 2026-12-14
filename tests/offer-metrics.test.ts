import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * How fast an offer follows what it is about, and what became of it — measured from the proposals store's times and identifiers
 * only (lib/proposals offerMetrics, kit.health's offers): a detector's sync with observedAt, a repeated sync that must not move
 * the first observation, an offer without a time (no sample, never zero), dismissal, acceptance, and an accepted offer whose
 * occasion went away (resolved) or came back (persisting — the change didn't help or was rolled back). A controlled clock.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  await import("@/plugins/workspace/kit-proposals");
  return { s: await import("@/plugins/workspace/flows/store"), e: await import("@/plugins/workspace/flows/engine") };
}

const T0 = Date.parse("2026-03-01T08:00:00.000Z");
const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
let n = 0;
const name = (base: string) => `${base}.m${++n}`;

test("offers: first observation kept, no time is no sample, decisions timed, accepted occasions resolved or persisting", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: T0 });
  t.after(() => mock.timers.reset());
  const { s, e } = await world();
  const { reviewAct } = await import("@/lib/review");
  const { proposalByHash, inputHashOf, offerMetrics } = await import("@/lib/proposals");

  const syncer = (source: string) =>
    s.createFlow({
      name: name("detect"),
      permissions: { proposals: true },
      nodes: [{ id: "s", kind: "action", action: "proposal.sync", input: { source, label: "Repairs", items: "{{ input.items }}" } }],
      output: "{{ steps.s }}",
    });
  const health = syncer("health");
  const sync = async (flow: ReturnType<typeof syncer>, items: Record<string, unknown>[]) => {
    const r = await e.runFlow(flow, { items });
    assert.equal(r.status, "done", String(r.error));
    return r.output as { put: number; created: number; expired: number };
  };
  const SRC = "kit.mine.health";
  const get = (key: string) => {
    const p = proposalByHash(SRC, inputHashOf(key));
    assert.ok(p, `proposal ${key}`);
    return p;
  };

  // (an hour after T0: four offers — three with the time their occasion was first noticed, one without; one time lies ahead)
  mock.timers.setTime(T0 + H);
  const first = await sync(health, [
    { key: "a", title: "Repair a", observedAt: iso(T0) },
    { key: "b", title: "Repair b" },
    { key: "c", title: "Repair c", observedAt: iso(T0 + H / 2) },
    { key: "d", title: "Repair d", observedAt: iso(T0) },
    { key: "f", title: "Repair f", observedAt: iso(T0 + 5 * H) },
  ]);
  assert.deepEqual([first.created, first.expired], [5, 0]);
  assert.equal(get("a").observedAt, iso(T0));
  assert.equal(get("b").observedAt, null, "no time given: none kept");
  assert.equal(get("f").observedAt, null, "a time ahead of now is no observation");

  // (again an hour later: a later time for a never moves its first observation; c is no longer found — it expires)
  mock.timers.setTime(T0 + 2 * H);
  const second = await sync(health, [
    { key: "a", title: "Repair a", observedAt: iso(T0 + 1.5 * H) },
    { key: "b", title: "Repair b" },
    { key: "d", title: "Repair d", observedAt: iso(T0) },
    { key: "f", title: "Repair f" },
  ]);
  assert.deepEqual([second.created, second.expired], [0, 1]);
  assert.equal(get("a").observedAt, iso(T0), "a repeated sync doesn't reset the first observation");
  assert.equal(get("a").seenAt, iso(T0 + 2 * H));
  assert.equal(get("c").status, "expired");

  // (decisions: b dismissed after 1.5 h, a and d accepted after 2 h)
  mock.timers.setTime(T0 + 2.5 * H);
  await reviewAct(`${SRC}:${get("b").id}`, "no");
  mock.timers.setTime(T0 + 3 * H);
  await reviewAct(`${SRC}:${get("a").id}`, "yes");
  await reviewAct(`${SRC}:${get("d").id}`, "yes");

  const before = offerMetrics();
  assert.deepEqual(before.afterAccept, { resolved: 0, persisting: 0, unknown: 2 }, "nothing looked since: too early to tell");

  // (the detector runs again: a's occasion is gone, d's came back — the change didn't help, or was rolled back)
  mock.timers.setTime(T0 + 4 * H);
  await sync(health, [
    { key: "d", title: "Repair d", observedAt: iso(T0) },
    { key: "f", title: "Repair f" },
  ]);
  assert.equal(get("d").status, "accepted", "a decided offer stays decided when named again");

  const m = offerMetrics();
  assert.deepEqual(
    { offers: m.offers, open: m.open, accepted: m.accepted, dismissed: m.dismissed, expired: m.expired, observed: m.observed },
    { offers: 5, open: 1, accepted: 2, dismissed: 1, expired: 1, observed: 3 },
  );
  // (a: 1 h, c: 0.5 h, d: 1 h — b and f have no time and are no sample)
  assert.equal(m.medianObservedToOfferMs, H);
  assert.equal(m.acceptedShare, 2 / 3);
  // (b: 1.5 h, a and d: 2 h; c expired, never decided)
  assert.equal(m.medianOfferToDecisionMs, 2 * H);
  assert.deepEqual(m.afterAccept, { resolved: 1, persisting: 1, unknown: 0 });
  assert.deepEqual(m.sources, [{ source: SRC, offers: 5, open: 1, accepted: 2, dismissed: 1, expired: 1 }]);
  assert.equal(/Repair/.test(JSON.stringify(m)), false, "no offer's words in the measurements");

  // (a source whose offers carry no time at all: no sample — null, never zero)
  mock.timers.setTime(T0 + 5 * H);
  await sync(syncer("quiet"), [{ key: "q", title: "Tidy q" }]);
  const quiet = offerMetrics({ prefix: "kit.mine.quiet" });
  assert.deepEqual(
    [quiet.offers, quiet.observed, quiet.medianObservedToOfferMs, quiet.acceptedShare, quiet.medianOfferToDecisionMs],
    [1, 0, null, null, null],
  );
  assert.deepEqual(quiet.afterAccept, { resolved: 0, persisting: 0, unknown: 0 });
});

test("kit.health: findings carry when they were first seen, and the offers aggregate", async () => {
  await world();
  const { recordProblem, listProblems } = await import("@/lib/problems");
  recordProblem({ kind: "action", ref: "offer-metrics.test", title: "A test problem", error: "made up" });
  const { kitHealth } = await import("@/plugins/workspace/kit-health");
  const h = await kitHealth();
  const p = listProblems({ limit: 100 }).find((x) => x.ref === "offer-metrics.test");
  assert.ok(p);
  const f = h.findings.find((x) => x.key === `health.problem.${p.id}`);
  assert.ok(f, "the problem is a finding");
  assert.equal(f.observedAt, p.firstAt);
  assert.ok(h.offers, "offers aggregate there");
  assert.equal(typeof h.offers.offers, "number");
});
