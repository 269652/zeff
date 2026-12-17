import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * What an agent on the test system is told about the QA browser and its screenshots: Playwright scripts of its own and the screenshot
 * script — unless a plugin that is on gives the workers an MCP server for the QA browser ("browser"): then its tools, no scripts.
 */
setupTempData();

test("the QA browser and screenshots: scripts without a browser server; with one, its tools and no script", async () => {
  const { qaBrowserLines } = await import("@/plugins/workspace/qa-browser");
  const { shotsInstruction } = await import("@/plugins/workspace/job-shots");
  const cms = { url: "https://cms.example.org/typo3/", user: "redakteur", kind: "TYPO3" } as Parameters<typeof qaBrowserLines>[1];

  // no plugin: Playwright through ZEFF_BROWSER_CDP, with the hints that keep it quick
  const own = qaBrowserLines("http://127.0.0.1:9222", cms, undefined).join("\n");
  assert.match(own, /connectOverCDP\(process\.env\.ZEFF_BROWSER_CDP\)/);
  assert.match(own, /domcontentloaded/);
  assert.match(own, /nicht nach \/tmp/);
  assert.match(own, /Melde dich NICHT selbst an/);
  assert.match(shotsInstruction("C:\\shots\\1", undefined), /job-shot\.cjs/);

  // the Browser MCP plugin on: its tools, no script of its own
  const tools = qaBrowserLines("http://127.0.0.1:9222", cms, "ext-browser-mcp-browser").join("\n");
  assert.match(tools, /mit den Werkzeugen von ext-browser-mcp-browser/);
  assert.match(tools, /schreib KEINE eigenen Playwright- oder Browser-Skripte/);
  for (const t of ["browser_open", "browser_text", "browser_find", "browser_click", "browser_fill", "browser_select", "browser_options", "browser_screenshot"]) assert.match(tools, new RegExp(t));
  assert.doesNotMatch(tools, /connectOverCDP/);
  assert.match(tools, /`mcp__ext-browser-mcp-browser__browser_open`/, "the tools by their full names");
  assert.match(tools, /ToolSearch „select:mcp__ext-browser-mcp-browser__browser_open,/);
  assert.match(tools, /Melde dich NICHT selbst an/, "the sign-in rule stays");
  assert.match(tools, /als „redakteur“ angemeldet/);
  const shots = shotsInstruction("C:\\shots\\1", "ext-browser-mcp-browser");
  assert.match(shots, /`C:\\shots\\1`/);
  assert.match(shots, /browser_screenshot/);
  assert.doesNotMatch(shots, /job-shot\.cjs/);

  // by default: what the plugins that are on give (none in a fresh Zeff)
  assert.match(qaBrowserLines("x", null).join("\n"), /connectOverCDP/);
});
