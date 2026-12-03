import { test } from "node:test";
import assert from "node:assert/strict";
import { acChecks, acLogLine } from "@/plugins/workspace/ac-checks";

test("the checker's verdict per criterion, and the log line that says so", () => {
  const checks = acChecks("## Urteil: FREIGEGEBEN\n\n## Akzeptanzkriterien\n1. ✅ Tabs: `drei` geprüft\n2. ❌ Links fehlen\n\n## Geprüft\n3. ✅ kein Kriterium\nAC4 ✅ per E2E");
  assert.deepEqual([...checks], [[1, { ok: true, note: "Tabs: drei geprüft" }], [2, { ok: false, note: "Links fehlen" }], [4, { ok: true, note: "per E2E" }]]);
  const log = ["Prüfe AC1 jetzt", "AC1 ✅ im Browser", "AC11 ✅ Umbruch", "fertig"];
  assert.equal(acLogLine(log, 1), 1);
  assert.equal(acLogLine(log, 11), 2);
  assert.equal(acLogLine(log, 2), -1);
});
