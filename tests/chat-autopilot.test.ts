import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { before } from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * A plugin's chat that goes on by itself (lib/work/chat-autopilot.ts): a run's tokens from its log, the last hour's against a budget, the
 * next message when the agent's turn is over — never over a question, past the budget or twice for nothing; a chat that has only its own
 * tools (`only`) gets nothing else, and only its own plugin's functions. No session is started here: the rounds get stand-ins.
 */
const PLUGINS = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-autopilot-"));
process.env.ZEFF_PLUGINS_DIR = PLUGINS;

const manifest = {
  id: "lab-ext",
  name: "Lab",
  apiVersion: 1,
  contributes: {
    functions: [{ name: "ctx", runtime: "node", file: "ctx.js" }],
    chats: [
      { id: "lab", rules: "rules.md", tools: ["web_search", "web_fetch", "workspace_call_function"], only: true, autopilot: { message: "(Autopilot) Weiter." } },
      { id: "talk", rules: "rules.md", tools: ["workspace_call_function"] },
    ],
  },
};

before(async () => {
  const dir = path.join(PLUGINS, "lab-ext");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "zeff-plugin.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, "rules.md"), "Du forschst zu {{key}}.");
  fs.writeFileSync(path.join(dir, "ctx.js"), "return {};");
  await import("@/plugins/contributions");
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "work"]) setInstalled(id as never, true);
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("lab-ext", true);
});

const assistant = (id: string, usage: Record<string, number>, text = "…") => JSON.stringify({ type: "assistant", message: { id, content: [{ type: "text", text }], usage } });

test("a run's tokens: each answer of the model once (its blocks come as several events), read on from where it was read", async () => {
  const { runTokens, countedTokens } = await import("@/lib/work/run-tokens");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zeff-log-")), "1.jsonl");
  fs.writeFileSync(
    file,
    [
      JSON.stringify({ type: "system", subtype: "init", model: "x" }),
      assistant("m1", { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 }),
      assistant("m1", { input_tokens: 10, output_tokens: 40, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 }),
      JSON.stringify({ type: "result", usage: { input_tokens: 999999 } }),
      "",
    ].join("\n"),
  );
  assert.deepEqual(runTokens(1, file), { input: 10, output: 40, cacheRead: 1000, cacheWrite: 200 }, "the message's last word, once; not the result's sum");
  fs.appendFileSync(file, `${assistant("m2", { input_tokens: 3, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })}\n${assistant("m3", { input_tokens: 1 })}`);
  assert.equal(countedTokens(runTokens(1, file)), 10 + 40 + 200 + 3 + 7, "a line still being written isn't read yet; cache reads don't count");
  fs.appendFileSync(file, "\n");
  assert.equal(countedTokens(runTokens(1, file)), 261);
  assert.equal(countedTokens(runTokens(99, path.join(os.tmpdir(), "none-here.jsonl"))), 0);
});

test("the last hour: now's total less the total an hour ago; the budget frees once the tokens that fill it are an hour old", async () => {
  const { usedInHour, freeAt, sampled } = await import("@/lib/work/chat-autopilot");
  const H = 3600_000;
  const now = 10 * H;
  const samples: [number, number][] = [
    [now - 2.5 * H, 0],
    [now - 1.5 * H, 1000],
    [now - 0.5 * H, 5000],
    [now - 0.2 * H, 9000],
  ];
  assert.equal(usedInHour(samples, now, 12000), 11000, "since the newest sample an hour old (1000)");
  assert.equal(usedInHour([[now - 0.1 * H, 500]], now, 800), 300, "switched on within the hour: since then");
  assert.equal(freeAt(samples, now, 12000, 10000), now - 0.5 * H + H, "below 10 000 once the 5000 sample is an hour old");
  const kept = sampled(samples, now, 12000);
  assert.deepEqual(kept.map((s) => s[1]), [0, 1000, 5000, 9000, 12000], "now added; older than two hours: only the newest of them stays");
  assert.deepEqual(sampled([[now - 3 * H, 0], ...kept], now, 12000).map((s) => s[1]), [0, 1000, 5000, 9000, 12000], "an older one goes");
  assert.equal(sampled(kept, now + 1000, 12000).length, kept.length, "unchanged within minutes: no new sample");
});

test("the manifest: a chat's only and autopilot — an autopilot's function must be the plugin's", async () => {
  const { checkPluginFolder } = await import("@/lib/ext/check");
  assert.deepEqual(checkPluginFolder(path.join(PLUGINS, "lab-ext")).errors, []);
  const { manifestSchema } = await import("@/lib/ext/manifest");
  const bad = manifestSchema.safeParse({ ...manifest, contributes: { ...manifest.contributes, chats: [{ id: "x", rules: "rules.md", autopilot: { function: "nope" } }] } });
  assert.equal(bad.success, false);
  assert.match(JSON.stringify(bad.error?.issues), /no function \\"nope\\"/);
});

test("a chat with only its own tools: allowed only those, the chat's usual and your sources' tools refused; Zeff refuses the rest and other plugins' functions", async () => {
  const { ensureChatTodo, extChat, extProfile, toolRefusal } = await import("@/lib/work/ext-chat");
  const lab = extChat("lab-ext.lab")!;
  const talk = extChat("lab-ext.talk")!;
  const labTodo = ensureChatTodo(lab, "riemann", "Riemann");
  const talkTodo = ensureChatTodo(talk, "hello", "Hello");
  const p = await extProfile({ id: labTodo }, lab.kind, "");
  assert.deepEqual(p.allowedTools, ["mcp__zeff__web_search", "mcp__zeff__web_fetch", "mcp__zeff__workspace_call_function"]);
  for (const t of ["mcp__zeff__gmail_find", "mcp__zeff__add_todo", "mcp__zeff__search_knowledge", "Bash", "WebFetch"]) assert.ok(p.disallowedTools.includes(t), t);
  assert.ok(!p.disallowedTools.includes("mcp__zeff__web_fetch"));
  assert.match(p.rules, /Du forschst zu riemann/);
  const usual = await extProfile({ id: talkTodo }, talk.kind, "");
  assert.ok(usual.allowedTools.includes("mcp__zeff__add_todo"), "without only: the chat's own tools too");

  const { createRun } = await import("@/lib/work/store");
  const run = (todoId: number) => createRun({ ticket: "", todoId, mode: "instruct", provider: "claude", model: null, permissionMode: null, repo: null, prompt: "x" }).id;
  const labRun = run(labTodo);
  const talkRun = run(talkTodo);
  assert.match(String(toolRefusal(labRun, "gmail_find", {})), /only its own tools/);
  assert.match(String(toolRefusal(labRun, "workspace_call_function", { plugin: "finances-ext", name: "debts" })), /only the functions of its own plugin/);
  assert.equal(toolRefusal(labRun, "workspace_call_function", { plugin: "lab-ext", name: "ctx" }), null);
  assert.equal(toolRefusal(labRun, "web_fetch", { url: "https://arxiv.org" }), null);
  assert.equal(toolRefusal(talkRun, "gmail_find", {}), null, "a chat without only: as before");
  assert.equal(toolRefusal(424242, "gmail_find", {}), null, "not a chat's run");
});

test("the autopilot: begins, goes on when a turn is over — not over a question, not twice for nothing, not past the budget; interrupts a turn far past it", async () => {
  const ap = await import("@/lib/work/chat-autopilot");
  const { flowActions } = await import("@/plugins/workspace/flows/actions");
  assert.ok(flowActions().some((a) => a.name === "chat.autopilot" && a.view === "auto"));
  assert.ok(flowActions().some((a) => a.name === "chat.autopilot-set" && a.view === "click" && a.writes));
  await assert.rejects(ap.setAutopilot("lab-ext.talk", "x", { on: true }), /can't go on by itself/, "a chat without an autopilot");
  await assert.rejects(ap.setAutopilot("lab-ext.lab", "zeta", { tokensPerHour: 5 }), /tokens per hour/);

  const calls: string[] = [];
  let live: { busy: boolean | null; asking?: boolean } = { busy: false };
  const io: import("@/lib/work/chat-autopilot").AutopilotIo = {
    liveState: async () => live,
    send: async (runId, text) => void calls.push(`send ${runId} ${text}`),
    begin: async (chat, key, text) => void calls.push(`begin ${chat} ${key} ${text}`),
    interrupt: async (runId) => void calls.push(`interrupt ${runId}`),
  };
  const H = 3600_000;
  let now = Date.parse("2026-12-15T10:00:00Z");
  const on = await ap.setAutopilot("lab-ext.lab", "zeta", { on: true, tokensPerHour: 10_000 });
  assert.equal(on.on, true);
  assert.equal(on.state, "starting");
  await ap.runAutopilots(now, io);
  assert.deepEqual(calls, ["begin lab-ext.lab zeta (Autopilot) Weiter."], "never begun: it begins");

  // Its session: a run of the conversation's todo, its log with the tokens.
  const { ensureChatTodo, extChat } = await import("@/lib/work/ext-chat");
  const todoId = ensureChatTodo(extChat("lab-ext.lab")!, "zeta", "zeta");
  const { createRun, updateRun } = await import("@/lib/work/store");
  const runId = createRun({ ticket: "", todoId, mode: "instruct", provider: "claude", model: null, permissionMode: null, repo: null, prompt: "x" }).id;
  updateRun(runId, { status: "running" });
  const { logPath } = await import("@/lib/work/log");
  fs.mkdirSync(path.dirname(logPath(runId)), { recursive: true });
  const log = (n: number, tokens: number) => fs.appendFileSync(logPath(runId), `${assistant(`a${n}`, { input_tokens: tokens, output_tokens: 0 })}\n`);
  log(1, 3000);
  calls.length = 0;

  live = { busy: true };
  now += 60_000;
  await ap.runAutopilots(now, io);
  assert.deepEqual(calls, [], "working: nothing sent");
  assert.equal((await ap.autopilotOf("lab-ext.lab", "zeta", now)).state, "working");

  live = { busy: false, asking: true };
  now += 60_000;
  await ap.runAutopilots(now, io);
  assert.deepEqual(calls, [], "a question waits for you");
  assert.equal((await ap.autopilotOf("lab-ext.lab", "zeta", now)).state, "asking");

  live = { busy: false };
  now += 60_000;
  await ap.runAutopilots(now, io);
  assert.deepEqual(calls, [`send ${runId} (Autopilot) Weiter.`], "its turn over: it goes on");
  now += 30_000;
  await ap.runAutopilots(now, io);
  assert.equal(calls.length, 1, "the agent did nothing since: not again");

  log(2, 8000);
  now += 60_000;
  await ap.runAutopilots(now, io);
  const spent = await ap.autopilotOf("lab-ext.lab", "zeta", now);
  assert.equal(calls.length, 1, "the hour's budget is spent: nothing sent");
  assert.equal(spent.state, "budget");
  assert.equal(spent.usedLastHour, 11000);
  assert.ok(spent.nextAt && Date.parse(spent.nextAt) > now, "again later");

  live = { busy: true };
  log(3, 2000);
  now += 60_000;
  await ap.runAutopilots(now, io);
  assert.deepEqual(calls.slice(1), [`interrupt ${runId}`], "a turn far past the budget is interrupted");

  live = { busy: false };
  now += H + 5 * 60_000;
  await ap.runAutopilots(now, io);
  assert.equal(calls.at(-1), `send ${runId} (Autopilot) Weiter.`, "an hour on: it goes on again");

  const off = await ap.setAutopilot("lab-ext.lab", "zeta", { on: false });
  assert.equal(off.state, "off");
  const before = calls.length;
  now += 5 * 60_000;
  await ap.runAutopilots(now, io);
  assert.equal(calls.length, before, "off: nothing");

  // Three failed runs in a row: switched off.
  await ap.setAutopilot("lab-ext.lab", "zeta", { on: true });
  updateRun(runId, { status: "failed" });
  for (let i = 0; i < 3; i++) {
    log(10 + i, 1);
    now += 2 * 60_000;
    await ap.runAutopilots(now, io);
  }
  const failed = await ap.autopilotOf("lab-ext.lab", "zeta", now);
  assert.equal(failed.on, false);
  assert.match(failed.note, /failed/);
});
