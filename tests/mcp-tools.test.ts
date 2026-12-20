import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * The MCP servers of a project's workers: each program's list read without its secrets, the servers a project needs, and what a worker
 * is told — the links on its ticket each server reads (Jochen's Figma design in a comment), whatever program it runs with.
 */
setupTempData();

test("Claude's and Copilot's lists: names, kinds, how each stands — never a command line or a key", async () => {
  const { parseClaudeList } = await import("@/plugins/claude-cli/mcp");
  const { parseCopilotList } = await import("@/plugins/copilot-cli/mcp");
  const claude = parseClaudeList(
    [
      "Checking MCP server health…",
      "",
      "claude.ai Atlassian MCP: https://mcp.atlassian.com/v1/mcp - ! Needs authentication",
      "figma: https://mcp.figma.com/mcp (HTTP) - ✔ Connected",
      "secret: npx -y thing --token abc123 - ✗ Failed to connect",
    ].join("\n"),
  );
  assert.deepEqual(
    claude.map((s) => [s.name, s.kind, s.status]),
    [
      ["claude.ai Atlassian MCP", "connector", "needs-auth"],
      ["figma", "http", "connected"],
      ["secret", "stdio", "failed"],
    ],
  );
  assert.ok(!JSON.stringify(claude).includes("abc123"), "the command line stays out");
  const copilot = parseCopilotList(JSON.stringify({ mcpServers: { figma: { type: "http", url: "https://x", source: "user", enabled: true }, gh: { type: "http", source: "builtin", enabled: false, headers: { Authorization: "Bearer s3cret" } } } }));
  assert.deepEqual(
    copilot.map((s) => [s.name, s.scope, s.status, !!s.can.remove]),
    [
      ["figma", "user", "unchecked", true],
      ["gh", "builtin", "disabled", false],
    ],
  );
  assert.ok(!JSON.stringify(copilot).includes("s3cret"));

  // Copilot's sessions logged that Figma wants a sign-in: shown so, with a sign-in (a window of Copilot's own) — not after you signed in.
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { copilotNeedsAuth, copilotMcpStates } = await import("@/plugins/copilot-cli/mcp");
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), "copilot-logs-"));
  const t0 = Date.now() - 60000;
  fs.writeFileSync(
    path.join(logs, "process-1.log"),
    `${new Date(t0).toISOString()} [WARNING] [rust:mcp_client::session_authorizer] MCP OAuth authorization failed; reporting the server as needing auth {"server":"figma","error":"Browser-based OAuth required"}\n`,
  );
  const needs = copilotNeedsAuth(logs);
  assert.deepEqual([...needs], ["figma"]);
  const flagged = parseCopilotList(JSON.stringify({ mcpServers: { figma: { type: "http", source: "user", enabled: true } } }), copilotMcpStates(logs));
  assert.equal(flagged[0].status, "needs-auth");
  assert.ok(flagged[0].can.login);
  // Signed in (Copilot's window): its log says so — connected, the older "wants a sign-in" no longer counts.
  fs.writeFileSync(path.join(logs, "process-2.log"), `${new Date(t0 + 30000).toISOString()} [ERROR] Successfully authenticated with figma\n`);
  const after = parseCopilotList(JSON.stringify({ mcpServers: { figma: { type: "http", source: "user", enabled: true } } }), copilotMcpStates(logs));
  assert.equal(after[0].status, "connected");
  assert.equal(copilotNeedsAuth(logs).size, 0);
  const { setPref } = await import("@/lib/prefs");
  fs.rmSync(path.join(logs, "process-2.log"));
  setPref("copilot-mcp-signin:figma", new Date(Date.now() + 1000).toISOString());
  assert.equal(copilotNeedsAuth(logs).size, 0, "a sign-in started since: old news");
  // A worker's session reached the server (it named itself in Copilot's log): working — "figma", not "figma-desktop".
  fs.writeFileSync(path.join(logs, "process-3.log"), `${new Date(t0 + 50000).toISOString()} [WARNING] [rust:mcp_transport_engine::client] MCP server advertises list-change capabilities but refused subscriptions/listen; continuing without list-change subscriptions {"server":"Some(Implementation { name: \\"Figma MCP Server\\", title: None, version: \\"1.0.0\\" })"}\n`);
  const used = parseCopilotList(JSON.stringify({ mcpServers: { figma: { type: "http", source: "user", enabled: true }, "figma-desktop": { type: "http", source: "user", enabled: true } } }), copilotMcpStates(logs));
  assert.deepEqual(used.map((s) => s.status), ["connected", "unchecked"]);
});

test("a worker is told the servers its project needs and the links on its ticket each reads — for any program, any tracker", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-mcp-repo-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const { saveRepo } = await import("@/lib/repos");
  const repo = saveRepo({ name: "bmg", path: dir, gitlabProject: null, boards: [], tickets: ["BMG-567"], instructions: "", delivery: "mr" });
  await import("@/plugins/contributions");
  const { mcpHostsPoint, ticketTextsPoint } = await import("@/plugins/work/mcp-point");
  // A tracker of its own (not Jira) and a program of its own: what they contribute is all it takes.
  ticketTextsPoint.contribute("core:test-tracker", (key) =>
    key === "BMG-567"
      ? [
          { what: "Beschreibung", text: "Tabs wie besprochen." },
          { what: "Kommentar", by: "Jochen Zeitler", at: "2026-12-04T10:37:39Z", text: "Design: [https://www.figma.com/design/MaS00/BMG?node-id=4918-51697|https://www.figma.com/design/MaS00/BMG?node-id=4918-51697] und nochmal https://www.figma.com/design/MaS00/BMG?node-id=4918-51697." },
        ]
      : [],
  );
  let has = [{ name: "figma", kind: "http", scope: "user", status: "unchecked" as const, can: {} }];
  mcpHostsPoint.contribute("core:test-program", { id: "testprog", name: "Test", available: () => true, list: async () => has });
  const { projectToolsNote, setMcpNeed, mcpNeeds } = await import("@/plugins/work/mcp-tools");

  // Not needed, but the program has it and the presets know its links: told, with the link once and who wrote it.
  let note = await projectToolsNote({ repo: repo.path, ticket: "BMG-567", provider: "testprog" });
  assert.match(note, /### Werkzeuge \(MCP\)/);
  assert.match(note, /\*\*figma\*\* — Figma-Links/);
  assert.equal(note.match(/node-id=4918-51697/g)?.length, 1, "each link once");
  assert.match(note, /Kommentar von Jochen Zeitler \(4\.12\.2026\): https:\/\/www\.figma\.com\/design\/MaS00\/BMG\?node-id=4918-51697$/m);

  // Needed by the project (a server of your own, with your instruction) but the program doesn't have it: said so.
  setMcpNeed(repo.id, "storybook", { hint: "Prüf jede Komponente in Storybook.", links: null });
  assert.deepEqual(mcpNeeds(repo.id).map((n) => n.name), ["storybook"]);
  note = await projectToolsNote({ repo: repo.path, ticket: "BMG-567", provider: "testprog" });
  assert.match(note, /\*\*storybook\*\* — ⚠ bei dir nicht eingerichtet — Prüf jede Komponente/);

  // Nothing on the ticket for it and not needed: not a word of it — but the ticket's Figma link, which nothing it has reads, is said (not set up)
  has = [{ name: "sentry", kind: "http", scope: "user", status: "unchecked", can: {} }];
  setMcpNeed(repo.id, "storybook", null);
  note = await projectToolsNote({ repo: repo.path, ticket: "BMG-567", provider: "testprog" });
  assert.doesNotMatch(note, /sentry/);
  assert.match(note, /\*\*figma\*\* — ⚠ bei dir nicht eingerichtet/);
  // A link pattern that isn't one: refused when it is set, not when a worker starts.
  assert.throws(() => setMcpNeed(repo.id, "x", { hint: "", links: "figma(" }));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a ticket links to something a known server reads that the program doesn't have: red, with Set up — added for the project's folder, then the sign-in", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-mcp-setup-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const { saveRepo } = await import("@/lib/repos");
  const repo = saveRepo({ name: "shop", path: dir, gitlabProject: null, boards: [], tickets: ["SHOP-1"], instructions: "", delivery: "mr" });
  await import("@/plugins/contributions");
  const { mcpHostsPoint, ticketTextsPoint } = await import("@/plugins/work/mcp-point");
  ticketTextsPoint.contribute("core:test-tracker-2", (key) => (key === "SHOP-1" ? [{ what: "Beschreibung", text: "Bitte so: https://www.figma.com/design/AbC12/Shop?node-id=1-2" }] : []));
  let has: { name: string; kind: string; scope: string; status: "unchecked" | "needs-auth" | "connected"; can: object }[] = [];
  const added: unknown[] = [];
  const signedIn: string[] = [];
  mcpHostsPoint.contribute("core:test-program-2", {
    id: "testprog2",
    name: "Test 2",
    available: () => true,
    list: async () => has,
    add: async (spec, folder) => {
      added.push({ ...spec, folder });
      has = [{ name: spec.name, kind: "http", scope: "local", status: "needs-auth", can: {} }];
    },
    login: async (name) => {
      signedIn.push(name);
      return `A browser opens to sign in to ${name}.`;
    },
  });
  const { toolLights, projectToolsNote, setUpTool, mcpNeeds } = await import("@/plugins/work/mcp-tools");

  // Not set up: the worker hears so (and that it is offered), the card shows it red — with what sets it up
  assert.match(await projectToolsNote({ repo: dir, ticket: "SHOP-1", provider: "testprog2" }), /\*\*figma\*\* — ⚠ bei dir nicht eingerichtet/);
  let lights = await toolLights({ repo: dir, ticket: "SHOP-1", provider: "testprog2" });
  assert.deepEqual(lights.map((l) => [l.name, l.light, l.fix]), [["figma", "red", "set-up"]]);

  // Set up: added for this project's folder only (local — nothing written into the repository), needed by the project from now on, signing in
  const said = await setUpTool("testprog2", dir, "figma");
  assert.deepEqual(added, [{ name: "figma", transport: "http", url: "https://mcp.figma.com/mcp", scope: "local", folder: dir }]);
  assert.deepEqual(mcpNeeds(repo.id).map((n) => n.name), ["figma"]);
  assert.deepEqual(signedIn, ["figma"]);
  assert.match(said, /sign in to figma/);
  lights = await toolLights({ repo: dir, ticket: "SHOP-1", provider: "testprog2" });
  assert.deepEqual(lights.map((l) => [l.name, l.light, l.fix]), [["figma", "red", "sign-in"]], "added, not signed in yet: Sign in");
  assert.match(await setUpTool("testprog2", dir, "figma"), /sign in to figma/, "Sign in again");
  assert.equal(added.length, 1, "not added twice");

  // The desktop app's server reads the same links: one of them is enough, none offered
  has = [{ name: "figma-desktop", kind: "http", scope: "user", status: "connected", can: {} }];
  (await import("@/plugins/work/mcp-tools")).setMcpNeed(repo.id, "figma", null);
  lights = await toolLights({ repo: dir, ticket: "SHOP-1", provider: "testprog2" });
  assert.deepEqual(lights.map((l) => [l.name, l.light, l.fix ?? null]), [["figma-desktop", "green", null]]);
  await assert.rejects(setUpTool("testprog2", dir, "nothing-known"), /no server Zeff knows/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a worker in a worktree gets the servers Claude keeps for its project's folder: under any spelling of the path, the approved ones of its .mcp.json, not those turned off", async () => {
  // (a home of the test's own: never your Claude settings)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-claude-home-"));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-mcp-project-"));
  const design = { type: "http", url: "https://mcp.design.example/mcp" };
  const shared = { command: "npx", args: ["-y", "shared-mcp"] };
  fs.writeFileSync(
    path.join(home, ".claude.json"),
    JSON.stringify({
      mcpServers: { yours: { type: "stdio", command: "yours-mcp" } },
      projects: {
        // (Claude writes a folder's key as it was spelled: forward slashes, another case)
        [folder.replace(/\\/g, "/").toUpperCase()]: { mcpServers: { design, off: { type: "http", url: "https://off.example/mcp" } }, disabledMcpServers: ["off"], enabledMcpjsonServers: ["shared"] },
        [path.join(folder, "sub")]: { mcpServers: { elsewhere: { type: "http", url: "https://elsewhere.example/mcp" } } },
      },
    }),
  );
  fs.writeFileSync(path.join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { shared, unasked: { command: "npx", args: ["-y", "unasked"] }, design: { type: "http", url: "https://not-this.example/mcp" } } }));
  const { claudeFolderServers } = await import("@/plugins/claude-cli/mcp");
  // The project's own (its local one wins over its .mcp.json's of the same name), the approved shared one — not yours (Claude gives those
  // anywhere), not a subfolder's, not one turned off, not one nobody approved.
  assert.deepEqual(claudeFolderServers(folder, home), { design, shared });
  assert.deepEqual(claudeFolderServers(path.join(os.tmpdir(), "zeff-nowhere"), home), {});

  // As the runner asks: through the program's host (its provider id) — a program that keeps none by folder gives none.
  const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const { isInstalled, setInstalled } = await import("@/plugins/state");
  const had = isInstalled("claude-cli");
  try {
    await import("@/plugins/contributions");
    setInstalled("claude-cli", true);
    const { projectServersFor } = await import("@/plugins/work/mcp-tools");
    assert.deepEqual(await projectServersFor("claude", folder), { design, shared });
    assert.deepEqual(await projectServersFor("copilot", folder), {});
    assert.deepEqual(await projectServersFor("nobody", folder), {});
  } finally {
    if (!had) setInstalled("claude-cli", false);
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
