import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

/** A ticket's focus view keeps your notes and ticked acceptance criteria with the ticket (by its key), in the account's database. */
setupTempData();

test("notes and ticks are kept by ticket key, a patch keeps what it doesn't name", async () => {
  const { getTicketFocus, saveTicketFocus } = await import("../src/plugins/workspace/ticket-focus");
  assert.deepEqual(getTicketFocus("BMG-1"), { notes: "", ticks: [], updatedAt: null });
  saveTicketFocus("bmg-1", { notes: "Test im Safari" });
  saveTicketFocus("BMG-1", { ticks: ["AC a", "AC b", "AC a"] });
  const f = getTicketFocus("BMG-1");
  assert.equal(f.notes, "Test im Safari");
  assert.deepEqual(f.ticks, ["AC a", "AC b"]);
  assert.ok(f.updatedAt);
  // (another ticket, and a row without a key, are their own)
  assert.equal(getTicketFocus("BMG-2").notes, "");
  saveTicketFocus("row:42", { notes: "x" });
  assert.equal(getTicketFocus("row:42").notes, "x");
  assert.throws(() => saveTicketFocus("  ", { notes: "y" }));
});
