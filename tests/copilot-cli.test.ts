import assert from "node:assert/strict";
import test from "node:test";

/** The Copilot CLI's failures: your plan's monthly quota used up, or asked too often, said in plain words (Copilot's own after). */
test("a Copilot failure: the quota used up and the rate limit said plainly, anything else as Copilot said it", async () => {
  const { copilotFailed } = await import("@/plugins/copilot-cli/cli");
  const quota = copilotFailed(1, "You have exceeded your monthly quota (Request ID: 1:2:3)");
  assert.match(quota, /monthly quota is used up/);
  assert.match(quota, /Copilot said: You have exceeded your monthly quota/);
  assert.match(copilotFailed(1, "429 Too Many Requests"), /asked too often/);
  assert.equal(copilotFailed(2, "something else"), "The Copilot CLI failed (exit 2): something else");
});
