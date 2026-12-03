import assert from "node:assert/strict";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * What whoever writes a view or a flow is told (the AI first of all): an attribute a tag doesn't take is named with its line
 * instead of being dropped in silence; the references are made from the code, so no tag, no kind of step, no permission and no
 * event is left out of them; a package's own view check draws the view on its rows.
 */

test("an attribute a tag doesn't take is named with its line — and the view is drawn all the same", async () => {
  const { parseView, renderView } = await import("@/plugins/workspace/view-template");
  const src = ['<row justify=center gap=2>', '  <button label="Save" lok="grades" variant=huge run="x.save"/>', '  <grid cols=many><tile label="A" value="{{ 1 }}"/></grid>', "</row>"].join("\n");
  const p = parseView(src);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.warnings.map((w) => w.line), [2, 2, 3]);
  const [attr, value, int] = p.warnings.map((w) => w.message);
  assert.match(attr, /^<button> has no attribute “lok” — it is ignored\. Did you mean “lock”\? <button> takes: action, label, /);
  assert.match(value, /^<button variant="huge">: “variant” takes one of primary, plain, quiet, /);
  assert.match(int, /^<grid cols="many">: “cols” takes a whole number/);
  // (Drawn: the button is there with what it does take.)
  const r = renderView(src, { rows: [], props: [], titleName: "Name", state: {}, app: {}, data: {}, db: { id: 1, title: "T" } });
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.length, 3);
  const row = r.nodes.find((n) => typeof n !== "string" && n.t === "row") as { a: Record<string, string>; c: { t: string; a: Record<string, string> }[] };
  assert.equal(row.a.justify, "center");
  const button = row.c.find((n) => n.t === "button")!;
  assert.deepEqual([button.a.label, button.a.run, button.a.lok, button.a.variant], ["Save", "x.save", undefined, undefined]);
});

test("what is right is not named: a value worked out, an attribute of any tag, a tag that takes its own", async () => {
  const { parseView } = await import("@/plugins/workspace/view-template");
  const fine = [
    '<button label="Good" lock="grades" variant="{{ state.v }}" disabled="{{ not state.ok }}" phone=hide/>',
    '<grid cols="{{ state.n }}"><widget id="x.y" anything=1/><use block="a.b" whatever="rows"/></grid>',
    '<pill look=area tone=violet glyph=spark>Proposed</pill><badge tip="A tag" tint="#14b8a6">x</badge><img src="/api/x" alt="A chart"/>',
    '<list source="rows | where(\'Status\', \'Open\')" page=20><row><a href="/todos" tip="All">{{ title }}</a></row></list>',
  ].join("\n");
  const p = parseView(fine);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.warnings, []);
  // (A card's template is checked the same way, against the card's tags.)
  const { parseTemplate } = await import("@/plugins/workspace/card-template");
  assert.match(parseTemplate('<chip colour=red>x</chip>').warnings[0].message, /<chip> has no attribute “colour”.*Did you mean “color”\?/);
});

test("the view reference shows every tag, and the docs give a tag's attributes whole", async () => {
  const { VIEW_TAGS, viewReference } = await import("@/plugins/workspace/view-template");
  const { tagSignature, tagsReference, TAG_NOTES } = await import("@/plugins/workspace/view-reference");
  const ref = viewReference();
  const tags = Object.keys(VIEW_TAGS);
  assert.deepEqual(tags.filter((t) => !new RegExp(`<${t}[\\s>/]`).test(ref)), [], "a tag the reference never shows");
  assert.ok(ref.includes(`EVERY TAG there is (${tags.length}): `));
  // (A note is about tags that exist.)
  assert.deepEqual(TAG_NOTES.flatMap((g) => g.tags).filter((t) => !VIEW_TAGS[t]), []);
  // (How a tag is written is read off its definition: an attribute added there is in the reference.)
  assert.equal(tagSignature("fold", VIEW_TAGS.fold), "<fold label look=plain|group store open=true>");
  assert.equal(tagSignature("vrule", VIEW_TAGS.vrule), "<vrule/>");
  assert.match(tagSignature("checkrow", VIEW_TAGS.checkrow), / tip checktip …does>$/);
  assert.match(tagSignature("checkrow", VIEW_TAGS.checkrow, true), / action run with emit into state value href=address then confirm do done>$/);
  const some = tagsReference(VIEW_TAGS, ["button", "<segmented/>", "nope"]);
  assert.match(some, /^<button action label .* lock .*\/>\n<segmented bind options value label\/> — a segmented switch/);
  assert.match(some, /<nope>: there is no such tag\./);
});

test("the flow reference names every kind of step, every permission and every event", async () => {
  const { flowReference, NODE_NOTES, PERMISSION_NOTES } = await import("@/plugins/workspace/flows/reference");
  const { NODE_KINDS, EVENTS } = await import("@/plugins/workspace/flows/types");
  const ref = flowReference();
  for (const k of NODE_KINDS) assert.ok(ref.includes(`- { kind: ${k},`) || ref.includes(`- { kind: ${k} `), `the step “${k}”`);
  assert.deepEqual(Object.keys(NODE_NOTES).sort(), [...NODE_KINDS].sort());
  for (const p of Object.keys(PERMISSION_NOTES)) assert.ok(ref.includes(`- ${p}: `), `the permission “${p}”`);
  for (const e of EVENTS) assert.ok(ref.includes(e), `the event “${e}”`);
});

test("a flow's switch takes its expression bare or in braces", async () => {
  const s = await import("@/plugins/workspace/flows/store");
  const e = await import("@/plugins/workspace/flows/engine");
  const { checkFlow } = await import("@/plugins/workspace/flows/check");
  for (const [i, on] of ["input.what", "{{ input.what }}"].entries()) {
    const f = s.createFlow({ name: `ref.switch${i}`, inputs: [{ name: "what", type: "text" }], nodes: [{ id: "s", kind: "switch", on, cases: [{ value: "a", nodes: [{ id: "r", kind: "return", value: "A" }] }], default: [{ id: "d", kind: "return", value: "other" }] }] });
    assert.deepEqual(checkFlow(f), []);
    assert.equal((await e.runFlow(f.name, { what: "a" })).output, "A");
    assert.equal((await e.runFlow(f.name, { what: "z" })).output, "other");
  }
});

test("a package's view check draws the view on its rows: a property there is none of, an attribute its tag ignores", async () => {
  const life = await import("@/plugins/workspace/package-life");
  const view = (id: string, template: string) => ({ id, name: id, type: "app", app: "template", template, filter: { and: [] }, sorts: [], hidden: [] });
  const pkg = (id: string, template: string) => ({
    format: 1 as const,
    id,
    name: id,
    version: "1.0.0",
    items: [
      { id: "i1", kind: "page", title: id },
      { id: "i2", parent: "i1", kind: "database", title: `${id} things`, schema: { titleName: "Name", properties: [{ id: "st", name: "Status", type: "text" }], views: [view("main", template)] }, rows: [{ id: "r1", title: "One", values: { Status: "Open" } }] },
    ],
    tests: [{ name: "the view holds together", check: "view", db: "i2" }],
  });
  const good = await life.installTracked(pkg("ref-good", '<list source="rows"><row><b>{{ title }}</b><grow/>{{ Status | chip }}</row></list>') as never, null);
  assert.deepEqual(good.tests.map((t) => [t.ok, t.detail]), [[true, "1 view(s) drawn on 1 row(s): they hold together"]]);
  // (It parses — only drawing it on a row shows that there is no such property.)
  const noProp = await life.installTracked(pkg("ref-noprop", '<list source="rows"><row>{{ title }} {{ Stage | chip }}</row></list>') as never, null);
  assert.equal(noProp.tests[0].ok, false);
  assert.match(noProp.tests[0].detail, /main, line 1: .*“Stage”/);
  const ignored = await life.installTracked(pkg("ref-attr", '<toolbar>\n<button label="New" action="new" colour="red"/>\n</toolbar>') as never, null);
  assert.equal(ignored.tests[0].ok, false);
  assert.match(ignored.tests[0].detail, /main, line 2: <button> has no attribute “colour”/);
});
