import assert from "node:assert/strict";
import test from "node:test";

/**
 * A list of live output (an agent's steps in the ticket's "Working …" box, a session's conversation) follows its end like a tailed log:
 * at its newest when it appears, kept there as lines come — not while you scrolled up to read, and again once you are back at the end.
 */
test("a live list follows its end as lines come, not while you read further up, and again once you are back at the end", async () => {
  const { atEnd, followEnd } = await import("@/lib/use-follow-end");
  // (a list 100 px high in the page; what the browser's MutationObserver would tell: the list's lines changed)
  let changed: (() => void) | null = null;
  let disconnected = false;
  const was = globalThis.MutationObserver;
  globalThis.MutationObserver = class {
    constructor(cb: () => void) {
      changed = cb;
    }
    observe() {}
    disconnect() {
      disconnected = true;
    }
    takeRecords() {
      return [];
    }
  } as unknown as typeof MutationObserver;
  try {
    const el = { scrollTop: 0, scrollHeight: 300, clientHeight: 100 } as HTMLElement;
    const stick = { current: true };
    const stop = followEnd(el, stick);
    assert.equal(el.scrollTop, 300, "at its newest when it appears");

    const line = () => ((el.scrollHeight += 20), changed!());
    line();
    assert.equal(el.scrollTop, 320, "a new line: still at the end");

    el.scrollTop = 50;
    stick.current = atEnd(el);
    assert.equal(stick.current, false);
    line();
    assert.equal(el.scrollTop, 50, "you read further up: it stays there");

    el.scrollTop = el.scrollHeight - el.clientHeight;
    stick.current = atEnd(el);
    line();
    assert.equal(el.scrollTop, el.scrollHeight, "back at the end: it follows again");

    stop();
    assert.ok(disconnected);
  } finally {
    globalThis.MutationObserver = was;
  }
});
