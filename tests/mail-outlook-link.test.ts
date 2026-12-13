import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";
import { outlookLink } from "../src/lib/mail/shared";

setupTempData();

test("an Outlook mail opens its own message in Outlook on the web (by its item id, in any folder); chats, Gmail and a mail without its id don't link", () => {
  assert.equal(outlookLink({ convId: "AAQkAD/x+y=", folder: "Notifications", ref: "AAMkAG/i+d=" }), "https://outlook.office.com/mail/deeplink/read/AAMkAG%2Fi%2Bd%3D");
  // (Its conversation's id is no message's: Outlook answers it with the inbox — so no link until the next sync gives the id.)
  assert.equal(outlookLink({ convId: "AAQkAD/x+y=", folder: "Posteingang" }), null);
  assert.equal(outlookLink({ convId: "wa:123", folder: "WhatsApp", ref: "x" }), null);
  assert.equal(outlookLink({ convId: "sg:abc", folder: "Signal" }), null);
  assert.equal(outlookLink({ convId: "gmail:18c", folder: "Inbox", ref: "msg-f:1" }), null);
  assert.equal(outlookLink({ convId: "", folder: "Posteingang", ref: "x" }), null);
});

test("every Outlook mail keeps its message's id — with or without attachments, also when a later read gives it — and its view has it", async () => {
  const { saveMails, listMails } = await import("@/lib/mail/store");
  const { sourceLink } = await import("@/lib/mail/shared");
  const base = { convId: "AAQkConv1", folder: "Notifications", from: "Marcel", fromEmail: "noreply@example.com", subject: "Reminder: Course Pending", preview: "You have not yet completed …", receivedAt: "2026-12-10T08:00:00.000Z", unread: true };
  saveMails([{ ...base, hasAttachments: false, attachRef: "AAMkItem1" }]);
  const [m] = listMails({ folder: "Notifications" });
  assert.equal(m.ref, "AAMkItem1");
  assert.equal(sourceLink(m)?.href, "https://outlook.office.com/mail/deeplink/read/AAMkItem1");
  // Read before Zeff kept the id: the next list read gives it.
  saveMails([{ ...base, convId: "AAQkConv2", subject: "Other", preview: "other", hasAttachments: false }]);
  assert.equal(listMails({ folder: "Notifications" }).find((x) => x.convId === "AAQkConv2")?.ref ?? null, null);
  saveMails([{ ...base, convId: "AAQkConv2", subject: "Other", preview: "other", hasAttachments: false, attachRef: "AAMkItem2" }]);
  assert.equal(listMails({ folder: "Notifications" }).find((x) => x.convId === "AAQkConv2")?.ref, "AAMkItem2");
});
