import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * A Ticket-Lage run with nothing new to brief on — the same prompt as the last run's, the line about that run aside, and the same AI —
 * keeps the last run's Lage without asking the AI again (it was read 13–25 times a day at ~240 KB, mostly the same).
 */
test("the briefing's fingerprint: the run before's line doesn't count; a ticket's change or another AI does", async () => {
  const { lageFingerprint } = await import("@/lib/runs/run");
  const prompt = (last: string, body: string) => ["Anweisungen", "", "Heute ist Samstag, 12. Dezember 2026.", last, "", "# Tickets (1)", body].join("\n");
  const a = lageFingerprint(prompt("Letzter Lauf: 2026-12-12 08:00 UTC. Damalige Lage: alles ruhig", "PROJ-1 In Arbeit"), "copilot:");
  assert.equal(a, lageFingerprint(prompt("Letzter Lauf: 2026-12-12 08:15 UTC. Damalige Lage: weiter ruhig", "PROJ-1 In Arbeit"), "copilot:"), "only the run before differs");
  assert.equal(a, lageFingerprint(prompt("Es gab noch keinen Lauf.", "PROJ-1 In Arbeit"), "copilot:"));
  assert.notEqual(a, lageFingerprint(prompt("Letzter Lauf: 2026-12-12 08:15 UTC.", "PROJ-1 Review"), "copilot:"), "a ticket changed");
  assert.notEqual(a, lageFingerprint(prompt("Letzter Lauf: 2026-12-12 08:15 UTC.", "PROJ-1 In Arbeit"), "claude:opus"), "another AI");
});
