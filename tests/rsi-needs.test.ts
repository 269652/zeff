import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * What the agents lack (a run's `needs`): kept once per thing and project, counted when it comes again, asked in the 🔔 — a server Zeff
 * knows is set up (and signed in) on your click, anything else is built in the kit, saved switched off. Nothing happens by itself.
 */
setupTempData();

test("a run's needs: a known server for a link is offered to set up, a tool or an app to build — each once, counted, only on your click", async () => {
  const { normalizeResult } = await import("@/lib/work/outcome");
  const res = normalizeResult({
    outcome: "partial",
    summary: "x",
    needs: [
      { kind: "tool", what: "Seiten im CMS verbergen", why: "ich musste es Seite für Seite anklicken" },
      { kind: "mcp", what: "das Design lesen", why: "der Link ging nicht auf", link: "https://www.figma.com/design/AbC12/Shop?node-id=1-2" },
      { kind: "app", what: "eine Tabelle für die Testdaten", why: "" },
      { kind: "nonsense", what: "x", why: "" },
      { kind: "plugin", what: "   ", why: "" },
    ],
  })!;
  assert.deepEqual(res.needs!.map((n) => n.kind), ["tool", "mcp", "app"], "only the kinds Zeff knows, each with what it is");

  const n = await import("@/rsi/needs");
  const setUp: string[][] = [];
  const built: { situation: string; intent: string }[] = [];
  n.useNeedDeps({
    known: async (x) => (x.link && /figma\.com\/design\//.test(x.link) ? { name: "figma", label: "Figma (remote)" } : null),
    setUp: async (provider, repo, name) => (setUp.push([provider, repo, name]), `A browser opens to sign in to ${name}.`),
    build: async (o) => (built.push(o), { job: "job12345678" }),
  });
  try {
    const run = { id: 7, repo: "/code/shop", provider: "claude", ticket: "SHOP-1" };
    await n.noteNeeds(run, res.needs!);
    await n.noteNeeds({ ...run, id: 8 }, [res.needs![0]]);
    assert.deepEqual(n.listNeeds("open").map((x) => [x.kind, x.preset ?? null, x.n]).sort(), [["app", null, 1], ["mcp", "figma", 1], ["tool", null, 2]].sort());

    // In the 🔔: asked, with what it does — nothing done yet
    const items = await n.needAttention();
    const figma = items.find((a) => a.offer?.label === "Set up figma")!;
    assert.match(figma.title, /figma \(shop\) — set it up\?/);
    const tool = items.find((a) => /Seiten im CMS verbergen/.test(a.title))!;
    assert.equal(tool.offer?.label, "Build it");
    assert.match(tool.body, /2 times/);
    assert.deepEqual([setUp, built], [[], []]);

    // Set up: the program and project it came from, then signed in — and it is no longer asked
    assert.match(await n.takeNeed(figma.key), /sign in to figma/);
    assert.deepEqual(setUp, [["claude", "/code/shop", "figma"]]);
    // Build: the builder told what it lacked, how it noticed and what to build (its kind)
    assert.match(await n.takeNeed(tool.key), /building it/);
    assert.equal(built[0].intent, "build-tool (tool)");
    assert.match(built[0].situation, /Seiten im CMS verbergen[\s\S]*Seite für Seite anklicken[\s\S]*an MCP server/);
    await assert.rejects(n.takeNeed(tool.key), /isn't there any more/, "once");
    // Not now: away
    const app = (await n.needAttention()).find((a) => /Tabelle/.test(a.title))!;
    n.dismissNeed(app.key);
    assert.deepEqual(await n.needAttention(), []);
    // Lacking again after it was built: asked again; put away stays away
    await n.noteNeeds({ ...run, id: 9 }, [res.needs![0], res.needs![2]]);
    assert.deepEqual((await n.needAttention()).map((a) => a.offer?.label), ["Build it"]);
  } finally {
    n.useNeedDeps();
  }
});
