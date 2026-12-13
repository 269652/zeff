import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * A todo's links (lib/mail/links.ts): found in what it comes from, unwrapped from the redirects mail services wrap them in, shown to the AI
 * short (never a query or a token), and opened by a link-open only when it is one of the todo's own links — taken by its number.
 */

test("links are unwrapped, the mail's furniture left out, each once", async () => {
  const { linksInText, realLink } = await import("@/lib/mail/links");
  const course = "https://learning.example.com/app/learner#/course/4401715/overview?lp_id=&cert_id=";
  const safe = `https://eur02.safelinks.protection.outlook.com/?url=${encodeURIComponent(course)}&data=05%7C02%7Cabc&reserved=0`;
  assert.equal(realLink(safe), course, "Outlook's safe link unwrapped");
  assert.equal(realLink(`https://www.google.com/url?q=${encodeURIComponent("https://example.org/a")}&sa=D`), "https://example.org/a", "Google's redirect unwrapped");
  const found = linksInText(`Start here: ${safe}. Again: ${course}\nUnsubscribe: https://mail.example.com/unsubscribe?u=1 · https://www.linkedin.com/company/x · logo https://cdn.example.com/logo.png`);
  assert.deepEqual(found.map((l) => l.url), [course], "the course once — unsubscribe, a social profile and a picture left out");
});

test("a link shown short: host, path and #route — no query, no token", async () => {
  const { shownLink } = await import("@/lib/mail/links");
  assert.equal(shownLink("https://learning.example.com/app/learner#/course/4401715/overview?lp_id=&cert_id="), "learning.example.com/app/learner#/course/4401715/overview");
  assert.equal(shownLink("https://www.example.com/classes/course/course:123?token=s3cr3t"), "example.com/classes/course/course:123");
  assert.equal(shownLink("https://t.example.com/T/v60000019a2b3c4d5e6f7a8b9c0d/abc"), "t.example.com/T/…/abc", "a token-like part of the path is not shown");
  assert.equal(shownLink("not a link"), "");
});

test("link-open opens one of the todo's links, by its number — never an address the AI wrote", async () => {
  const { cleanOps } = await import("@/lib/todos/shared");
  const { actionHref } = await import("@/plugins/actions/catalog");
  const links = { L1: "https://learning.example.com/app/learner#/course/4401715/overview?lp_id=", L2: "https://help.example.com/guide" };
  const [op] = cleanOps([{ type: "link-open", link: "l1", label: "Kurs öffnen" }], "", links);
  assert.deepEqual(op, { type: "link-open", url: links.L1, label: "Kurs öffnen" }, "by its number (any case), the whole address");
  assert.equal(actionHref(op), links.L1, "the button opens it in the browser");
  assert.deepEqual(cleanOps([{ type: "link-open", url: links.L2, label: "Hilfe" }], "", links).map((o) => (o as { url: string }).url), [links.L2], "an address only when it is one of them");
  assert.deepEqual(cleanOps([{ type: "link-open", url: "https://evil.example.com/x", label: "x" }], "", links), [], "an invented address is dropped");
  assert.deepEqual(cleanOps([{ type: "link-open", link: "L1" }], ""), [], "without the todo's links nothing is opened");
});
