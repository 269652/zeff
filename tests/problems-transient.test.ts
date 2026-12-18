import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * Not every error is a problem (kernel/transient-errors.ts): a tab of an older build talking to the new one, a load cut off, a dropped
 * connection — gone with the next load. Those aren't kept (they piled up as "broken pages" after each deploy and went to the developer);
 * the ones kept before are settled at the start; and a page drawn again without failing closes its problems.
 */
test("a tab of an older build, a load cut off, a dropped connection: no problem — a real error still is", async () => {
  const { isTransientError } = await import("@/kernel/transient-errors");
  for (const e of [
    "Error: The router state header was sent but could not be parsed.",
    "Error: The destination stream closed early.",
    'Error: Server Action "7f3a" was not found on the server.',
    "ChunkLoadError: Loading chunk 4821 failed.",
    "TypeError: Failed to fetch dynamically imported module: /x.js",
    "AbortError: The user aborted a request.",
    "Error: socket hang up",
    "Error: aborted",
  ])
    assert.equal(isTransientError(e), true, e);
  for (const e of ["TypeError: Cannot read properties of undefined (reading 'title')", "Error: There is no action “x.y”.", "Error: the request was aborted by the bank's rules for this transfer"]) assert.equal(isTransientError(e), false, e);

  const p = await import("@/lib/problems");
  assert.equal(p.recordProblem({ kind: "page", ref: "/jira/page", title: "The page /jira/page failed", error: "Error: The router state header was sent but could not be parsed." }), null);
  assert.ok(p.recordProblem({ kind: "page", ref: "/jira/page", title: "The page /jira/page failed", error: "TypeError: x is undefined" }));
});

test("the transient ones kept before are settled once; a page drawn again closes its problems — Next's route or the page's", async () => {
  const p = await import("@/lib/problems");
  const { getSqlite } = await import("@/db");
  // (kept before there was the check: written as they were)
  const old = p.recordProblem({ kind: "page", ref: "/todos/page", title: "The page /todos/page failed", error: "placeholder" })!;
  getSqlite().prepare("update problems set error = ? where id = ?").run("Error: The router state header was sent but could not be parsed.", old);
  const real = p.recordProblem({ kind: "page", ref: "/todos/page", title: "The page /todos/page failed", error: "TypeError: y is undefined" })!;
  assert.equal(p.settleTransientProblems(), 1);
  assert.equal(p.getProblem(old)!.status, "gone");
  assert.equal(p.getProblem(real)!.status, "open");

  const root = p.recordProblem({ kind: "page", ref: "/page", title: "The page /page failed", error: "TypeError: z" })!;
  const ws = p.recordProblem({ kind: "page", ref: "/workspace/[id]", title: "The page /workspace/[id] failed", error: "TypeError: w" })!;
  p.pageWentWell("/todos");
  p.pageWentWell("/");
  p.pageWentWell("/workspace/[id]");
  assert.deepEqual([real, root, ws].map((id) => p.getProblem(id)!.status), ["gone", "gone", "gone"]);
});
