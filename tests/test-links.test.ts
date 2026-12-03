import { test } from "node:test";
import assert from "node:assert/strict";
import { testLinks } from "@/plugins/workspace/test-links";

test("the how-to-test text's links, each once, with their line's note", () => {
  const links = testLinks("## Hier testen\n- [Story **Default**](http://127.0.0.1:6006/?path=/story/a--default) — drei Tabs\n- nochmal [x](http://127.0.0.1:6006/?path=/story/a--default)\n- [A](https://a.test/1) und [B](https://a.test/2)\n- [lokal](./datei.md)");
  assert.deepEqual(links, [
    { label: "Story Default", href: "http://127.0.0.1:6006/?path=/story/a--default", note: "drei Tabs" },
    { label: "A", href: "https://a.test/1", note: "" },
    { label: "B", href: "https://a.test/2", note: "" },
  ]);
});
