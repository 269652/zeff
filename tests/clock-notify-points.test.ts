import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

test("scheduled tasks and notification items: a plugin's contributions, gone while it is uninstalled", async () => {
  const { scheduledTasks } = await import("@/lib/plugin-kit/scheduled-tasks");
  const { notificationItems } = await import("@/lib/plugin-kit/notification-items");
  const { setInstalled } = await import("@/plugins/state");
  const ran: string[] = [];
  scheduledTasks.contribute("zeiterfassung", [
    { id: "test-clock", run: () => void ran.push("clock") },
    { id: "test-safe", safeModeOff: true, run: () => void ran.push("safe") },
  ]);
  notificationItems.contribute("zeiterfassung", () => [{ id: "test:n1", title: "One", body: "", href: "/", at: "2026-01-01T00:00:00.000Z" }]);
  try {
    setInstalled("zeiterfassung", true);
    const tasks = scheduledTasks.list().find((c) => c.plugin === "zeiterfassung")?.impl ?? [];
    assert.deepEqual(tasks.map((t) => t.id), ["test-clock", "test-safe"]);
    for (const task of tasks) await task.run();
    assert.deepEqual(ran, ["clock", "safe"]);
    const notes = notificationItems.list().find((c) => c.plugin === "zeiterfassung");
    assert.ok(notes);
    assert.deepEqual(await notes.impl(), [{ id: "test:n1", title: "One", body: "", href: "/", at: "2026-01-01T00:00:00.000Z" }]);
    // Uninstalled: its contributions are simply not there — the scheduler and the route never check a name.
    setInstalled("zeiterfassung", false);
    assert.equal(scheduledTasks.list().find((c) => c.plugin === "zeiterfassung"), undefined);
    assert.equal(notificationItems.list().find((c) => c.plugin === "zeiterfassung"), undefined);
  } finally {
    setInstalled("zeiterfassung", true);
  }
});
