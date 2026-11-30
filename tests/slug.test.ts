import assert from "node:assert/strict";
import test from "node:test";
import { slugify } from "@/lib/slug";

test("slugify: a name as an id part — accents folded, ß as ss, German umlauts when asked, never ending in -", () => {
  assert.equal(slugify("Müller & Söhne GmbH"), "muller-sohne-gmbh");
  assert.equal(slugify("Groß Café"), "gross-cafe");
  assert.equal(slugify("PLZ-Validierung im Formular", { umlauts: true }), "plz-validierung-im-formular");
  assert.equal(slugify("Quote-MD für Über", { umlauts: true }), "quote-md-fuer-ueber");
  assert.equal(slugify("  --Hello, World!--  "), "hello-world");
  assert.equal(slugify("abc def", { max: 4 }), "abc");
  assert.equal(slugify("!!!"), "");
});
