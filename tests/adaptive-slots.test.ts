import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * Adaptive slots (docs/adaptive-slots.md): a view's <adaptive> draws only the candidates relevant now — its own and what plugins offer
 * — and the page ranks them by your pins and hides, weight and what was learned; what was learned comes from use through the RSI
 * layer's rules (never stored); your say is kept per account.
 */
setupTempData();

const nodes = (v: unknown): { t: string; a: Record<string, string>; c: unknown[] }[] => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === "object");

test("<adaptive> draws its candidates that fit now: when=, hours, days, the slot's about — and what plugins offer for it; mistakes said", async () => {
  const { renderView } = await import("@/plugins/workspace/view-template");
  const monday9 = new Date(2026, 11, 14, 9, 0);
  const src = `<adaptive name="ticket.top" about="ticket" max="2" layout="tabs" empty="Nothing">
  <candidate id="qa" when="state.failed" weight="3" why="The check failed">QA</candidate>
  <candidate id="always" why="Always">A</candidate>
  <candidate id="morning" at="08:30-10:00" days="mon-fri">M</candidate>
  <candidate id="weekend" days="sat,sun">W</candidate>
  <candidate id="person" about="person">P</candidate>
</adaptive>`;
  const draw = (state: Record<string, string>, slotItems: import("@/plugins/workspace/view-template").SlotItemDef[] = []) =>
    renderView(src, { rows: [], props: [], titleName: "Name", state, now: monday9 } as never, { blocks: [{ name: "deploy-state", params: [], template: "<p>deploying</p>" } as never], slotItems });
  let r = draw({ failed: "" });
  assert.deepEqual(r.errors, []);
  const slot = nodes(r.nodes).find((n) => n.t === "adaptive")!;
  assert.deepEqual(slot.a, { name: "ticket.top", about: "ticket", max: "2", layout: "tabs", empty: "Nothing" });
  assert.deepEqual(nodes(slot.c).map((c) => c.a.id), ["always", "morning"]);
  r = draw({ failed: "yes" }, [
    { slot: "ticket.top", id: "deploy", block: "deploy-state", why: "A deploy runs", plugin: "gitlab-ext", about: "ticket" },
    { slot: "ticket.top", id: "other", block: "deploy-state", plugin: "x", when: "state.nope" },
    { slot: "today.side", id: "elsewhere", block: "deploy-state", plugin: "x" },
  ]);
  const c = nodes(nodes(r.nodes).find((n) => n.t === "adaptive")!.c);
  assert.deepEqual(c.map((x) => [x.a.id, x.a.weight, x.a.from ?? ""]), [["qa", "3", ""], ["always", "1", ""], ["morning", "1", ""], ["deploy", "1", "gitlab-ext"]]);
  assert.match(JSON.stringify(c[3].c), /deploying/);
  const bad = renderView(`<adaptive><candidate>x</candidate></adaptive>\n<adaptive name="a"><p>no</p><candidate>y</candidate></adaptive>\n<candidate id="z"/>`, { rows: [], props: [], titleName: "Name", state: {} } as never, { blocks: [] });
  assert.deepEqual(
    bad.errors.filter((e) => !/^Unknown tag/.test(e.message)).map((e) => e.message.slice(0, 30)),
    ['<adaptive> needs name="…" — th', "<adaptive> holds <candidate>s ", '<candidate> needs id="…" (stab', "<candidate> stands inside <ada"],
  );
});

test("the order: your pins first, what you hid never, then weight × learned (ties as written)", async () => {
  const { rankCandidates } = await import("@/plugins/workspace/ui/adaptive-box");
  const list = [{ id: "a", weight: 1 }, { id: "b", weight: 2 }, { id: "c", weight: 1 }, { id: "d", weight: 1 }];
  assert.deepEqual(rankCandidates(list, { pinned: [], hidden: [], learned: {} }), ["b", "a", "c", "d"]);
  assert.deepEqual(rankCandidates(list, { pinned: ["d"], hidden: ["b"], learned: { c: 4 } }), ["d", "c", "a"]);
});

test("learning from use: shown and never used — down; used nearly always — up; closed — down; a reset counts from then; pins and hides kept", async () => {
  const slots = await import("@/rsi/slots");
  const day = (d: number) => new Date(Date.UTC(2026, 0, d, 9)).toISOString();
  const uses = [
    ...Array.from({ length: 12 }, (_, i) => ({ at: day(1 + i), name: "today.side/tips", via: "shown" })),
    ...Array.from({ length: 4 }, (_, i) => [{ at: day(1 + i), name: "today.side/mrs", via: "shown" }, { at: day(1 + i), name: "today.side/mrs", via: "used" }]).flat(),
    { at: day(3), name: "today.side/news", via: "closed" },
    { at: day(4), name: "today.side/news", via: "closed" },
  ];
  const sits = slots.slotSituations(uses, () => ({ pinned: [], hidden: [] }));
  assert.deepEqual(sits.map((s) => [s.kind, s.subject, s.n]).sort(), [["closed", "slot:today.side/news", 2], ["favoured", "slot:today.side/mrs", 4], ["ignored", "slot:today.side/tips", 12]]);
  assert.deepEqual(slots.slotSituations(uses, () => ({ pinned: [], hidden: [], since: day(20) })), [], "nothing since the reset");

  const { compile, evaluate } = await import("@/rsi/language");
  const { DEFAULT_RULES } = await import("@/rsi/rules");
  const offers = evaluate(compile(DEFAULT_RULES, "zeff").rules, sits).map((o) => ({ subject: o.situation.subject, intent: o.intent.name }));
  assert.deepEqual(slots.learnedFactors(offers, "today.side"), { tips: 0.5, mrs: 2, news: 0.5 });

  slots.pinSlotItem("today.side", "mrs");
  slots.hideSlotItem("today.side", "news");
  assert.deepEqual(slots.slotOwn("today.side"), { pinned: ["mrs"], hidden: ["news"] });
  slots.hideSlotItem("today.side", "mrs");
  assert.deepEqual(slots.slotOwn("today.side"), { pinned: [], hidden: ["news", "mrs"] }, "hiding a pinned one takes its pin off");
  const reset = slots.resetSlot("today.side");
  assert.deepEqual([reset.pinned, reset.hidden], [[], []]);
  assert.ok(reset.since);
});

test("a slot's notes reach the RSI layer: noted as uses (names only) — rsi.slot gives the order it learned; its actions: reading by itself, changing on a click", async () => {
  await import("@/plugins/contributions");
  const slots = await import("@/rsi/slots");
  for (let i = 0; i < 4; i++) {
    await slots.noteSlot("my.place", "good", "shown");
    await slots.noteSlot("my.place", "good", "used");
  }
  const v = await slots.slotView("my.place");
  assert.equal(v.learned.good, 2);
  assert.match(v.why.good[0], /↑ my\.place\/good: used 4 of 4 times/);
  const { flowActions } = await import("@/plugins/workspace/flows/actions");
  const by = Object.fromEntries(flowActions().filter((a) => a.name.startsWith("rsi.slot")).map((a) => [a.name, a.view]));
  assert.deepEqual(by, { "rsi.slot": "auto", "rsi.slot.pin": "click", "rsi.slot.hide": "click", "rsi.slot.reset": "click" });
});
