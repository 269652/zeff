import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * The RSI layer (docs/rsi.md): its language compiled and interpreted, the situations read from what Zeff keeps, if (doesntWork)
 * makeItWork() for code, the offers and what doing one does — each within its safety — and that the layers below only signal.
 */
setupTempData();

test("the RSI language: rules and goals compiled — aliases, numbers, several intents; what is wrong said with line and column", async () => {
  const { compile } = await import("@/rsi/language");
  const c = compile(`# notes are left out
when flow:* fails 3 times in 7 days => repair
if tool:browser-mcp/* doesnt-work => make-it-work
when action:* slow over 3s => look, propose
when facing obstacle => build-tool
when routine 4 times => automate(button)
goal flow:* fails < 10%
goal view:* slow < 2s`);
  assert.deepEqual(c.errors, []);
  assert.equal(c.rules.length, 5);
  assert.deepEqual(
    c.rules.map((r) => [r.situation, r.subject, r.times ?? 1, r.intents.map((i) => i.name + (i.arg ? `(${i.arg})` : "")).join(",")]),
    [
      ["fails", "flow:*", 3, "repair"],
      ["fails", "tool:browser-mcp/*", 1, "make-it-work"],
      ["slow", "action:*", 1, "look,propose"],
      ["obstacle", "*", 1, "build-tool"],
      ["routine", "*", 4, "automate(button)"],
    ],
  );
  assert.equal(c.rules[0].days, 7);
  assert.equal(c.rules[2].overMs, 3000);
  assert.deepEqual(c.goals.map((g) => [g.subject, g.metric, g.below]), [["flow:*", "fails", 0.1], ["view:*", "slow", 2000]]);

  const bad = compile("when flow:* explodes => repair\nwhen fails => fly\nwhen gizmo:* fails => repair\nsometimes => repair\nwhen fails 3 times");
  assert.deepEqual(bad.errors.map((e) => [e.line, e.col]), [[1, 13], [2, 15], [3, 6], [4, 1], [5, 19]]);
  assert.match(bad.errors[0].message, /no situation/);
  assert.match(bad.errors[1].message, /nothing Zeff can do/);
  assert.match(bad.errors[2].message, /no kind of part/);
});

test("the interpreter: a rule holds by its situation, part and numbers; improve and make-it-work become what fits; the first rule that says an intent counts", async () => {
  const { compile, evaluate, offGoals } = await import("@/rsi/language");
  const rules = compile("when flow:7:* fails 2 times => escalate\nwhen fails => improve\nwhen slow over 3s => propose\nif tool:* doesnt-work => make-it-work\nwhen routine 4 times => automate", "you").rules;
  const sits = [
    { kind: "fails" as const, subject: "flow:7:sync", title: "sync fails", n: 3, problemId: 1 },
    { kind: "fails" as const, subject: "flow:8:mail", title: "mail fails", n: 1, problemId: 2 },
    { kind: "slow" as const, subject: "action:x", title: "x slow", n: 5, ms: 2000 },
    { kind: "fails" as const, subject: "tool:browser-mcp/click", title: "click", n: 4 },
    { kind: "routine" as const, subject: "routine:a>b>c", title: "a → b → c", n: 3 },
  ];
  const offers = evaluate(rules, sits);
  assert.deepEqual(
    offers.map((o) => [o.situation.subject, o.intent.name, o.safety]),
    [
      ["flow:7:sync", "escalate", "click"],
      ["flow:7:sync", "repair", "trial"],
      ["flow:8:mail", "repair", "trial"],
      // (tool fails without a problem: make-it-work can only look — and improve repairs)
      ["tool:browser-mcp/click", "repair", "trial"],
      ["tool:browser-mcp/click", "look", "none"],
    ],
    "slow 2 s is under 3 s; a routine done 3 times isn't 4",
  );
  const off = offGoals(compile("goal flow:* fails < 10%").goals, [{ subject: "flow:1:a", n: 10, fails: 2, ms: 100 }, { subject: "flow:2:b", n: 10, fails: 0, ms: 100 }]);
  assert.deepEqual(off.map((s) => [s.kind, s.subject]), [["off-goal", "flow:1:a"]]);
});

test("situations: from the problems (a tool, a hanging job, an obstacle), the uses' totals (failing, slow) and the trail (a routine)", async () => {
  const { fromProblems, fromTotals, fromTrail } = await import("@/rsi/situations");
  const p = (x: Partial<import("@/lib/problems").Problem>) => ({ id: 1, kind: "flow", ref: "1:a", title: "t", href: null, error: "e", detail: {}, count: 2, firstAt: "2026-01-01", lastAt: "2026-01-02", status: "open", fix: null, returned: false, owner: null, ...x }) as import("@/lib/problems").Problem;
  const s = fromProblems([p({}), p({ id: 2, kind: "tool", ref: "x:y/z" }), p({ id: 3, kind: "task", ref: "w:jobs", title: "The job “jobs” of w hangs" }), p({ id: 4, kind: "job", ref: "9", error: "Blocked: no access to the backend" }), p({ id: 5, status: "fixed" })]);
  assert.deepEqual(s.map((x) => [x.kind, x.subject, x.problemId]), [["fails", "flow:1:a", 1], ["tool-fails", "tool:x:y/z", 2], ["hangs", "task:w:jobs", 3], ["obstacle", "job:9", 4]]);
  const tot = fromTotals([
    { kind: "flow", name: "sync", ref: "12", n: 10, fails: 4, ms: 1000, days: 3, last: "" },
    { kind: "action", name: "slowone", ref: "", n: 4, fails: 0, ms: 20000, days: 2, last: "" },
    { kind: "page", name: "/x", ref: "", n: 100, fails: 50, ms: 1e9, days: 9, last: "" },
  ]);
  assert.deepEqual(tot.map((x) => [x.kind, x.subject]), [["fails", "flow:12"], ["slow", "action:slowone"]]);
  const day = (d: number, m: number) => new Date(Date.UTC(2026, 0, d, 9, m)).toISOString();
  const trail = [1, 2, 3, 4].flatMap((d) => ["/a", "/b", "/c"].map((name, i) => ({ at: day(d, i), day: `2026-01-0${d}`, kind: "page", name, via: "" })));
  assert.deepEqual(fromTrail(trail).map((x) => [x.kind, x.n]), [["routine", 4]]);
});

test("attempt / makeItWork: tried again, then the fallback; never worked — a problem of the part, over the next time it works", async () => {
  const { attempt, makeItWork } = await import("@/rsi/attempt");
  const { listProblems } = await import("@/lib/problems");
  const { onSignal } = await import("@/kernel/signals");
  const seen: string[] = [];
  const stop = onSignal((s) => void seen.push(`${s.kind}:${s.subject}`), ["attempt.ok", "attempt.failed", "attempt.fallback"]);
  let n = 0;
  assert.equal(await attempt("flow:1:x", () => (++n < 2 ? Promise.reject(new Error("flaky")) : "ok"), { backoffMs: 1 }), "ok");
  assert.equal(n, 2);
  assert.equal(await attempt("flow:1:y", () => Promise.reject(new Error("no")), { retries: 0, fallback: () => "other way" }), "other way");
  await assert.rejects(makeItWork("lambda:never", () => Promise.reject(new Error("broken for good")), { backoffMs: 1 }), /broken for good/);
  const p = listProblems().find((x) => x.kind === "lambda" && x.ref === "never");
  assert.ok(p, "recorded");
  assert.match(p.error, /broken for good/);
  assert.equal(await attempt("lambda:never", () => 42), 42);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!listProblems().some((x) => x.kind === "lambda" && x.ref === "never"), "over once it works");
  assert.equal(await attempt("lambda:quiet", () => Promise.reject(new Error("x")), { retries: 0, otherwise: "value", value: "default", record: false }), "default");
  stop();
  assert.ok(seen.includes("attempt.failed:flow:1:x") && seen.includes("attempt.ok:flow:1:x") && seen.includes("attempt.fallback:flow:1:y"));
});

test("offers and act: a problem gives its repair and look by Zeff's rules; propose goes to the review queue; your rules go first and are saved only when they compile", async () => {
  await import("@/plugins/contributions");
  const { recordProblem } = await import("@/lib/problems");
  const engine = await import("@/rsi/engine");
  const rules = await import("@/rsi/rules");
  const id = recordProblem({ kind: "flow", ref: "77:nightly", title: "The flow nightly failed", error: "boom" })!;
  let list = await engine.improve("flow:77:*");
  assert.deepEqual(list.map((o) => [o.intent, o.safety, o.from]), [["repair", "trial", "zeff"], ["look", "none", "zeff"]]);
  const look = await engine.act(list[1].key);
  assert.equal(look.href, `/problems#problem-${id}`);
  // Yours: propose instead.
  const bad = rules.saveOwnRules("when flow:77:* fails => propos");
  assert.equal(bad.errors.length, 1);
  assert.equal(rules.ownRules(), "", "nothing saved");
  assert.deepEqual(rules.saveOwnRules("when flow:77:* fails => propose").errors, []);
  list = await engine.improve("flow:77:*");
  assert.equal(list[0].intent, "propose");
  assert.equal(list[0].from, "you");
  const r = await engine.act(list[0].key);
  assert.ok(r.proposal);
  const { openProposals } = await import("@/lib/proposals");
  const open = openProposals().filter((p) => p.source === "rsi");
  assert.equal(open.length, 1);
  assert.equal(open[0].subjectRef, "flow:77:nightly");
  await assert.rejects(engine.act("gone|x|repair"), /isn't there any more/);
  rules.saveOwnRules("");
});

test("the layer is plugged in: its actions (offers and checks a view reads by itself, doing one only on a click), its items in the 🔔, a run's end signalled to it", async () => {
  await import("@/plugins/contributions");
  const { flowActions } = await import("@/plugins/workspace/flows/actions");
  const by = Object.fromEntries(flowActions().filter((a) => a.name.startsWith("rsi.")).map((a) => [a.name, a.view ?? "-"]));
  assert.deepEqual(by, { "rsi.offers": "auto", "rsi.act": "click", "rsi.rules": "auto", "rsi.report": "auto", "rsi.effects": "auto", "rsi.check": "auto", "rsi.rules.save": "click", "rsi.slot": "auto", "rsi.slot.pin": "click", "rsi.slot.hide": "click", "rsi.slot.reset": "click", "rsi.attempt": "-" });
  const { attentionSources } = await import("@/os/notifications");
  assert.ok(attentionSources.list().some((c) => c.plugin === "core:rsi"));
  const { recordProblem } = await import("@/lib/problems");
  recordProblem({ kind: "view", ref: "5:board", title: "A view failed", error: "x" });
  const { osAttention } = await import("@/os/notifications");
  assert.ok((await osAttention()).some((a) => a.kind === "problem"), "the problems line comes from the RSI layer");
});
