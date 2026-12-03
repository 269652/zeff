import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * What an action needs is asked in one place, before its code runs (flows/needs.ts, actions.ts runAction): an action that writes
 * names what it needs, a command — what changes something Zeff's apps keep — runs only for a flow that was granted it by its name
 * (permissions.commands) or holds `api`, the commands a flow's steps name are among what it asks for, and a flow that was there
 * before keeps what it could do.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  return {
    a: await import("@/plugins/workspace/flows/actions"),
    needs: await import("@/plugins/workspace/flows/needs"),
    asks: await import("@/plugins/workspace/flows/asks"),
    s: await import("@/plugins/workspace/flows/store"),
    e: await import("@/plugins/workspace/flows/engine"),
  };
}

let n = 0;
const name = (base: string) => `${base}.n${++n}`;
const signal = (id = "s") => ({ id, kind: "action", action: "signal.send", input: { name: "t.needs" } });

test("every action that writes says what it needs — and one that can't ask names what is asked for it", async () => {
  const { a, needs } = await world();
  // (every contribution, also of plugins that aren't switched on in this test)
  const seen = new Set<string>();
  const all = [...a.flowActions(), ...a.flowActionsPoint.all().flatMap((c) => c.impl)].filter((x) => (seen.has(x.name) ? false : (seen.add(x.name), true)));
  assert.ok(all.length > 250, `${all.length} actions`);
  const writes = all.filter((x) => x.writes);
  const silent = writes.filter((x) => !(x.needs?.length || x.mayNeed?.length)).map((x) => x.name);
  assert.deepEqual(silent, [], "an action that writes names a need (needs — always; mayNeed — for a part of what it does)");
  // An action whose code doesn't take the flow's context can't ask anything itself: what it needs must be of the kind asked for it.
  const asked = new Set<string>([...needs.FLAG_NEEDS, "api"]);
  const cantAsk = writes.filter((x) => x.run.length < 2 && !(x.needs ?? []).some((k) => asked.has(k))).map((x) => x.name);
  assert.deepEqual(cantAsk, [], "it takes no context, so a flag or `api` must stand in its needs");
  // What was open before is a command now — each by its own name.
  const commands = new Set(all.filter((x) => (x.needs ?? []).includes("api")).map((x) => x.name));
  assert.deepEqual(needs.OPEN_BEFORE.filter((x) => !commands.has(x)), [], "every name of OPEN_BEFORE is a command of the catalog");
  assert.ok(needs.OPEN_BEFORE.includes("time.entry-add") && needs.OPEN_BEFORE.includes("bank.save") && !needs.OPEN_BEFORE.includes("work.session-start"));
  // The catalog says how a command is granted.
  const line = needs.needsLine(all.find((x) => x.name === "time.entry-add")!);
  assert.match(line, /commands: \["time\.entry-add"\] \(a command — granted by its name, or with api\)/);
  assert.match(needs.needsLine(all.find((x) => x.name === "row.op")!), /For a part of what it does: send/);
});

test("a command runs for a flow that was granted it — by its name, by its family, or with every command", async () => {
  const { s, e } = await world();
  const flow = (permissions: Record<string, unknown>) => s.createFlow({ name: name("cmd"), permissions, nodes: [signal()], output: "{{ steps.s.sent }}" });
  const refused = await e.runFlow(flow({}), {});
  assert.equal(refused.status, "failed");
  assert.match(String(refused.error), /This flow may not run “signal\.send” — grant it under the flow's permissions \(commands: signal\.send — or api, for every command\)/);
  // (what other grants it holds doesn't matter: a command is its own)
  assert.equal((await e.runFlow(flow({ ai: true, send: true, write: "all", todos: true }), {})).status, "failed");
  assert.equal((await e.runFlow(flow({ commands: ["time.entry-add"] }), {})).status, "failed", "another command's name");
  for (const permissions of [{ commands: ["signal.send"] }, { commands: ["signal.*"] }, { api: true }]) {
    const r = await e.runFlow(flow(permissions), {});
    assert.deepEqual([r.status, r.output], ["done", true], JSON.stringify(permissions));
  }
  // A dry run asks nothing: it says what the command would do.
  const dry = await e.runFlow(flow({}), {}, { dry: true });
  assert.equal(dry.status, "done");
  // What is no grant is not kept as one.
  const odd = s.createFlow({ name: name("cmd"), permissions: { commands: ["signal.send", "*", "Time.X", "a b", "time.*", "signal.send"] }, nodes: [signal()] });
  assert.deepEqual(odd.permissions.commands, ["signal.send", "time.*"]);
});

test("what an action always needs is asked before its code runs; what it needs for a part, it asks itself", async () => {
  const { a, needs } = await world();
  const ran: string[] = [];
  const ctx = (perms: Record<string, unknown>) => ({
    flow: "t",
    runId: null,
    dryRun: false,
    perms,
    web: async () => new URL("https://x.invalid"),
    canWrite: () => undefined,
    may: (need: string) => {
      if (!perms[need]) throw new Error(`asked itself: ${need}`);
    },
    log: () => undefined,
  });
  const act = (over: Record<string, unknown>) =>
    ({ name: "x.act", group: "x", label: "X", summary: "", input: [], output: "", writes: true, run: () => (ran.push("ran"), "ok"), ...over }) as never;
  // A flag: asked first, in the words the engine always used.
  assert.throws(() => a.runAction(act({ needs: ["todos"] }), {}, ctx({}) as never), /This flow may not change todos — grant it under the flow's permissions \(todos\)\./);
  assert.throws(() => a.runAction(act({ needs: ["assistant", "ai"] }), {}, ctx({ ai: true }) as never), /may not hand requests to the assistant/);
  assert.throws(() => a.runAction(act({ needs: ["assistant", "ai"] }), {}, ctx({ assistant: true }) as never), /may not use the AI/);
  assert.deepEqual(ran, [], "its code never ran");
  assert.equal(a.runAction(act({ needs: ["todos", "money"] }), {}, ctx({ todos: true, money: true }) as never), "ok");
  // A need with a name of its own (a store, a web address) is the action's to ask: only it knows which.
  assert.equal(a.runAction(act({ needs: ["store", "web", "write"] }), {}, ctx({}) as never), "ok");
  // For a part of what it does: not asked for it.
  assert.equal(a.runAction(act({ mayNeed: ["send"] }), {}, ctx({}) as never), "ok");
  // A command granted by its name holds `api` for this one run: its own code, which asks for api as it always did, lets it through.
  const own = act({
    needs: ["api"],
    run: (_i: unknown, c: { perms: { api?: boolean }; may: (n: string) => void }) => {
      c.may("api");
      if (!c.perms.api) throw new Error("its own check");
      c.may("ai");
      return "through";
    },
  });
  assert.throws(() => a.runAction(own, {}, ctx({}) as never), /may not run “x\.act”/);
  assert.throws(() => a.runAction(own, {}, ctx({ commands: ["x.act"] }) as never), /asked itself: ai/, "only api stands for the command — the AI is still asked");
  assert.equal(a.runAction(own, {}, ctx({ commands: ["x.act"], ai: true }) as never), "through");
  assert.equal(a.runAction(own, {}, ctx({ commands: ["x.*"], ai: true }) as never), "through");
  assert.equal(a.runAction(own, {}, ctx({ api: true, ai: true }) as never), "through");
  assert.equal(needs.commandGranted(["time.*"], "time.entry-add"), true);
  assert.equal(needs.commandGranted(["time.*"], "timer.start"), false);
  assert.equal(needs.commandGranted(["time.entry"], "time.entry-add"), false);
  assert.equal(needs.commandGranted(["notify.*"], "notify"), false);
});

test("the commands a flow's steps name are among what it asks for; granting joins, and nothing granted is asked again", async () => {
  const { asks, needs, s } = await world();
  const nodes = [
    { id: "a", kind: "if", when: "input.x", then: [signal("s1")], else: [{ id: "f", kind: "foreach", items: "input.list", nodes: [{ id: "t", kind: "action", action: "time.entry-add", input: {} }] }] },
    { id: "b", kind: "try", nodes: [{ id: "q", kind: "action", action: "db.query", input: { database: 1 } }], catch: [{ id: "c", kind: "action", action: "bank.sync", input: {} }], finally: [] },
    { id: "p", kind: "parallel", branches: [[{ id: "h", kind: "action", action: "hint.put", input: {} }], [{ id: "w", kind: "switch", on: "input.k", cases: [{ value: "a", nodes: [{ id: "d", kind: "action", action: "time.day-book", input: {} }] }], default: [] }]] },
  ];
  assert.deepEqual(needs.namedActions(nodes), ["bank.sync", "db.query", "hint.put", "signal.send", "time.day-book", "time.entry-add"]);
  // (only the commands: a flag is the author's to ask for, a database's id nobody can read off the steps)
  assert.deepEqual(asks.askedCommands(nodes), ["bank.sync", "signal.send", "time.day-book", "time.entry-add"]);
  assert.deepEqual(asks.askedCommands(nodes, { commands: ["time.*"] }), ["bank.sync", "signal.send"]);
  assert.deepEqual(asks.askedCommands(nodes, { api: true }), []);
  const asking = asks.withAskedCommands({ name: name("ask"), nodes, permissions: {}, requested: { hints: true, commands: ["x.other"] } });
  assert.deepEqual(asking.requested, { hints: true, commands: ["bank.sync", "signal.send", "time.day-book", "time.entry-add", "x.other"] });
  assert.equal(asks.withAskedCommands({ nodes: [{ id: "q", kind: "action", action: "db.query", input: {} }], permissions: {} }).requested, undefined, "nothing to ask: nothing added");
  // Saved, its page says what is open; granted, lists are joined and what was held stays.
  const f = s.createFlow({ ...asking, permissions: { commands: ["notes.keep"], web: ["a.example.org"] }, requested: { ...asking.requested, web: ["b.example.org"] } });
  assert.deepEqual(needs.stillAsked(f.permissions, f.requested), { hints: true, commands: ["bank.sync", "signal.send", "time.day-book", "time.entry-add", "x.other"], web: ["b.example.org"] });
  const granted = needs.grantRequested(f.permissions, f.requested);
  assert.deepEqual(granted.commands, ["notes.keep", "bank.sync", "signal.send", "time.day-book", "time.entry-add", "x.other"]);
  assert.deepEqual(granted.web, ["a.example.org", "b.example.org"]);
  assert.equal(granted.hints, true);
  assert.deepEqual(needs.stillAsked(granted, f.requested), {});
  assert.deepEqual(needs.stillAsked({ commands: ["time.*"], api: false } as never, { commands: ["time.entry-add", "bank.sync"] }), { commands: ["bank.sync"] });
  assert.deepEqual(needs.stillAsked({ api: true }, { commands: ["bank.sync"] }), {});
  assert.deepEqual(needs.stillAsked({ write: "all" }, { write: [3, 4] }), {});
});

test("a package says the commands its flows name before it is installed; installed with “allow what it asks”, they are granted", async () => {
  await world();
  const life = await import("@/plugins/workspace/package-life");
  const { getFlow } = await import("@/plugins/workspace/flows/store");
  const e = await import("@/plugins/workspace/flows/engine");
  const pkg = (id: string, flow: string) => ({
    format: 1 as const,
    id,
    name: `Signals ${id}`,
    version: "1.0.0",
    items: [
      { id: "i1", kind: "page", title: "Signals" },
      // (the package asks for nothing in writing — its steps name the command)
      { id: "i2", kind: "page", title: "Send", parent: "i1", flow: { name: flow, title: "Send", nodes: [signal()], output: "{{ steps.s.sent }}" } },
    ],
  });
  const perms = life.packagePermissions(pkg("sig-a", "sig.a.send") as never);
  assert.deepEqual(perms.flows, ["Send: commands: signal.send"]);
  // Installed without allowing: the flow is there, asks, and may not run the command.
  const plain = await life.installTracked(pkg("sig-a", "sig.a.send") as never, null);
  const a = (await import("@/plugins/workspace/flows/store")).flowByName("sig.a.send")!;
  assert.deepEqual([a.permissions, a.requested], [{}, { commands: ["signal.send"] }]);
  assert.match(String((await e.runFlow(a, {})).error), /may not run “signal\.send”/);
  assert.ok(plain.rootId > 0);
  // Installed and allowed: granted, it runs.
  const allowed = await life.installTracked(pkg("sig-b", "sig.b.send") as never, null, { allow: true });
  assert.deepEqual(allowed.allowed, ["sig.b.send"]);
  const b = (await import("@/plugins/workspace/flows/store")).flowByName("sig.b.send")!;
  assert.deepEqual(getFlow(b.pageId)!.permissions, { commands: ["signal.send"] });
  assert.equal((await e.runFlow(b, {})).status, "done");
});

test("a flow that was there before keeps the commands its steps name of those every flow could run — once", async () => {
  const { needs, s } = await world();
  const { getSqlite } = await import("@/db");
  // (as the engine was: a booking of time, the bank and a signal asked nothing; a code session asked for api — and still does)
  const steps = [signal(), { id: "t", kind: "action", action: "time.entry-add", input: {} }, { id: "w", kind: "action", action: "work.session-start", input: {} }, { id: "q", kind: "action", action: "db.query", input: {} }];
  assert.deepEqual(needs.grandfathered({}, steps), { commands: ["signal.send", "time.entry-add"] });
  assert.deepEqual(needs.grandfathered({ commands: ["time.*"], ai: true }, steps), { commands: ["signal.send", "time.*"], ai: true });
  assert.equal(needs.grandfathered({ commands: ["signal.send", "time.entry-add"] }, steps), null, "it holds them already");
  assert.equal(needs.grandfathered({ api: true }, steps), null, "every command already");
  assert.equal(needs.grandfathered({}, [{ id: "q", kind: "action", action: "db.query", input: {} }]), null);

  const old = s.createFlow({ name: name("old"), permissions: { ai: true }, nodes: steps });
  const plain = s.createFlow({ name: name("old"), permissions: {}, nodes: [{ id: "q", kind: "action", action: "db.query", input: {} }] });
  const d = getSqlite();
  // (this database as it was before the step ran)
  d.prepare("delete from ws_flow_marks").run();
  // (the flows the tests above left without a grant count too: they were there)
  assert.ok(s.grandfatherFlows(d) >= 1);
  assert.deepEqual(s.getFlow(old.pageId)!.permissions, { ai: true, commands: ["signal.send", "time.entry-add"] });
  assert.deepEqual(s.getFlow(plain.pageId)!.permissions, {});
  // Once: a flow made afterwards asks like any other.
  const later = s.createFlow({ name: name("new"), permissions: {}, nodes: steps });
  assert.equal(s.grandfatherFlows(d), 0);
  assert.deepEqual(s.getFlow(later.pageId)!.permissions, {});
});
