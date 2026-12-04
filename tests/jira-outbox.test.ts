import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

/**
 * Writes to Jira as Zeff operations: a comment with screenshots goes into Zeff's Jira mirror at once and waits in the outbox; the sync
 * sends it. Here Jira isn't reachable: it stays waiting with its error — tried again later, never lost.
 */
setupTempData();

test("a job's report: in the mirror at once, its files kept, waiting for the sync — a failed send stays waiting with its error", async () => {
  const outbox = await import("@/lib/jira/outbox");
  const { commentsOfTickets } = await import("@/lib/jira/comments");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-shot-"));
  const shot = path.join(dir, "01 Tabs (mobil).png");
  fs.writeFileSync(shot, "png");
  const e = outbox.queueJiraComment({ ticket: "bmg-567", body: "Umgesetzt.\n![](01-Tabs-mobil-.png)", files: [shot], to: "Testing", origin: "job:1", author: "Ich" });
  assert.equal(e.status, "waiting");
  assert.equal(e.ticket, "BMG-567");
  assert.equal(path.basename(e.files[0]), "01-Tabs-mobil-.png", "a plain name: Jira shows it inline only so");
  assert.ok(fs.existsSync(e.files[0]), "the file is kept with the write");
  const mirror = commentsOfTickets(["BMG-567"]).get("BMG-567") ?? [];
  assert.equal(mirror.at(-1)?.body, "Umgesetzt.\n![](01-Tabs-mobil-.png)", "the ticket's comments in Zeff show it at once");
  assert.equal(outbox.latestOutbox("job:1")?.id, e.id);

  await outbox.flushJiraOutbox();
  const after = outbox.latestOutbox("job:1")!;
  assert.equal(after.status, "waiting", "not lost: tried again at the next sync");
  assert.equal(after.tries, 1);
  assert.ok(after.error, "why it didn't go");
  assert.equal(outbox.doneLines(after).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the comment Zeff proposes: the merge request, what QA checked, each screenshot inline by its plain name with its caption", async () => {
  const { jiraReportDraft } = await import("@/plugins/workspace/job-shots");
  const text = jiraReportDraft({
    mr: { label: "!190", url: "https://git/x/-/merge_requests/190" },
    qaReport: "## Akzeptanzkriterien\n1. ✅ Tabs\n2. ✅ Akkordeon\n\n## Screenshots\n- 01-tabs.png — drei Tabs im Frontend\n\n## Urteil\nFREIGEGEBEN",
    shots: ["C:/x/01-tabs.png", "C:/x/02 mobil.png"],
  });
  assert.match(text, /\[MR !190\]\(https:\/\/git\/x\/-\/merge_requests\/190\) nach main gemergt/);
  assert.match(text, /1\. ✅ Tabs\n2\. ✅ Akkordeon/);
  assert.doesNotMatch(text, /FREIGEGEBEN/);
  assert.match(text, /drei Tabs im Frontend:\n!\[\]\(01-tabs\.png\)/);
  assert.match(text, /!\[\]\(02-mobil\.png\)/);
  // A screenshot left out of your own text: its picture and its caption gone, the rest as it was.
  const { withoutShot } = await import("@/plugins/workspace/job-shots");
  const mine = withoutShot(`Mein Text.\n\n${text}`, "01-tabs.png");
  assert.doesNotMatch(mine, /01-tabs|drei Tabs im Frontend/);
  assert.match(mine, /^Mein Text\./);
  assert.match(mine, /!\[\]\(02-mobil\.png\)/);
  assert.doesNotMatch(withoutShot(mine, "02 mobil.png"), /02 mobil|02-mobil/, "an uncaptioned one: its name line too");
});
