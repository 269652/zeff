import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.KNOWLEDGE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-k-"));

test("compiling as data: an entity's attributes (searchable, on its page) and the page's accesses — found by an address's host without AI, never in the search or on the entity", async () => {
  const { db } = await import("../knowledge/lib/db");
  const d = db();
  const now = "2026-12-07T00:00:00.000Z";
  d.prepare("insert into pages (id, space, title, url, body, fetched_at, version) values ('d1', 'BMGSUPPORT', 'Digitas (INTERN)', 'https://wiki/d1', 'x', ?, 1), ('d2', 'BMGSUPPORT', 'Umgebungen', 'https://wiki/d2', 'y', ?, 1)").run(now, now);
  const { savePage } = await import("../knowledge/lib/compile");
  const { accessesFor, searchEntities } = await import("../knowledge/lib/search");
  const { entityDetail } = await import("../knowledge/lib/graph");
  const page = (id: string) => d.prepare("select id, title, space, body, version from pages where id = ?").get(id) as { id: string; title: string; space: string; body: string; version: number };
  savePage(page("d1"), {
    id: "d1",
    summary: "Zugänge der Digitas.",
    concepts: [],
    entities: [{ name: "BMG Test", type: "environment", attributes: [{ key: "url", value: "https://test.bmg.example.org/" }, { key: "env", value: "test" }, { key: "cms", value: "TYPO3" }, { key: "password", value: "nie" }] }],
    relations: [],
    accesses: [
      { system: "BMG Test", url: "https://test.bmg.example.org/typo3", kind: "basic-auth", user: "bmg", password: "a/b%c{d)", note: "htaccess" },
      { system: "BMG Test", url: "", kind: "cms", user: "redakteur", password: "r3d", note: "" },
      { system: "Anderes", url: "https://other.example.org", kind: "basic-auth", user: "x", password: "y" },
    ],
  });
  // by the host — the basic auth first; the CMS login without an address through its entity, whose address is on the host
  assert.deepEqual(accessesFor("https://test.bmg.example.org/").map((a) => [a.user, a.password, a.kind, a.title]), [["bmg", "a/b%c{d)", "basic-auth", "Digitas (INTERN)"], ["redakteur", "r3d", "cms", "Digitas (INTERN)"]]);
  assert.deepEqual(accessesFor("https://nowhere.example.org/"), []);
  // none for the address itself: those of the same environment beside it (the editors' host of the visitors' test system) — not of another one
  savePage(page("d2"), { id: "d2", summary: "s", concepts: [], entities: [], relations: [], accesses: [{ system: "TYPO3 Test", url: "https://test-red-shop-de.public.example.net/typo3", kind: "cms", user: "shop", password: "s1" }, { system: "Other", url: "https://live-www-blog-de.public.example.net", kind: "basic-auth", user: "blog", password: "b1" }] });
  assert.deepEqual(accessesFor("https://test-www-shop-de.public.example.net/").map((a) => a.user), ["shop"]);
  // the entity: its data on its page and in the search — a password never (not as an attribute, not from the accesses)
  const e = searchEntities("TYPO3", 5).find((x) => x.name === "BMG Test");
  assert.ok(e, "found by an attribute's value");
  const detail = entityDetail(e!.id)!;
  assert.deepEqual(detail.attributes.map((a) => [a.key, a.value]), [["cms", "TYPO3"], ["env", "test"], ["url", "https://test.bmg.example.org/"]]);
  assert.doesNotMatch(JSON.stringify(detail), /a\/b%c|r3d|"nie"/);
  // compiled again: the page's accesses replaced, not added to
  savePage(page("d1"), { id: "d1", summary: "s", concepts: [], entities: [], relations: [], accesses: [{ system: "", url: "test.bmg.example.org", kind: "basic-auth", user: "bmg2", password: "neu" }] });
  assert.deepEqual(accessesFor("https://test.bmg.example.org/").map((a) => a.user), ["bmg2"], "an address without https:// is one too");
  // a page gone: its accesses go
  d.prepare("delete from pages where id = 'd1'").run();
  assert.deepEqual(accessesFor("https://test.bmg.example.org/"), []);
});

test("a system's login sources: the pages that write its address out (found through the index), the project's pages with a login word — not a page that only names the address", async () => {
  const { db } = await import("../knowledge/lib/db");
  const { loginSources, pagesNaming } = await import("../knowledge/lib/search");
  const d = db();
  const page = (id: string, title: string, body: string) => {
    d.prepare("insert into pages (id, space, title, url, body, fetched_at, version) values (?, 'S', ?, ?, ?, '2026-12-18T00:00:00.000Z', 1)").run(id, title, `https://wiki/${id}`, body);
    d.prepare("insert into chunks_fts (title, heading, text, concepts, chunk_id, page_id) values (?, '', ?, '', ?, ?)").run(title, body, Number(id.replace(/\D/g, "")), id);
  };
  page("l1", "Testsysteme", "Das neue Testsystem:\nhttps://red-shop-new-de.public.example.net/\nBenutzer: shop / Passwort: geheim");
  page("l2", "Erwähnt", "Siehe red-shop-new-de.public.example.net für die Vorschau.");
  page("l3", "Shopprojekt Zugänge", "Zugang zum Shopprojekt Staging: user demo");
  page("l4", "Anderes", "Zugang zu etwas ganz anderem");
  assert.deepEqual(pagesNaming("red-shop-new-de.public.example.net").map((p) => p.id).sort(), ["l1", "l2"]);
  const got = loginSources("https://red-shop-new-de.public.example.net/typo3/", ["Shopprojekt"]);
  assert.deepEqual(got.map((p) => [p.id, p.host]), [["l1", true], ["l3", false]]);
  assert.ok(got[0].lines.some((l) => /Passwort/.test(l)));
});
