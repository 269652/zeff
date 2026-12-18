/**
 * The part of the view language's reference that is made from the tags themselves (view-template.ts VIEW_TAGS): how each tag is
 * written — every attribute it takes — and the list of all of them. So a tag added to the language is in what the AI and the
 * editor's help read from that moment on, and an attribute can't be in the reference without being in the language or the other
 * way round. The notes in words (viewReference's paragraphs, TAG_NOTES here) say what a tag is for. Client-safe.
 */
import { ANY_TAG_ATTRS, type AttrKind, type TagDef } from "./card-template";

/** What a button does, as a tag's attributes — tags that act (a pill, a row with a tick box, an option) take them all. */
const DOES = ["action", "run", "do", "with", "into", "then", "confirm", "done", "emit", "state", "value", "href"];

const isSwitch = (k: AttrKind) => typeof k === "object" && k.oneOf.length <= 2 && k.oneOf.every((v) => v === "true" || v === "false");

function attrSignature(name: string, kind: AttrKind): string {
  if (kind === "text") return name;
  if (kind === "int" || kind === "num") return `${name}=N`;
  if (kind === "url") return `${name}=address`;
  if (kind === "color") return `${name}=colour`;
  if (kind === "paint") return `${name}=colour|#hex`;
  if (kind === "list") return `${name}=source`;
  if (kind === "code") return `${name}=long`;
  return isSwitch(kind) ? `${name}=true` : `${name}=${kind.oneOf.join("|")}`;
}

/** Whether the tag takes any attribute (a part, a widget, a block's use: their own). */
const takesAny = (def: TagDef) => Object.keys(def.attrs).length === 0 && "anything" in def.attrs;

/**
 * A tag as it is written: `<pill label tone=run|plain|… mono=true …does>` — every attribute it takes. A name alone is a text,
 * =N a number, =true a switch, =source rows or a list, =a|b one of these; `…does`: what a button does (TAG_LEGEND).
 * `whole`: the acting attributes written out too.
 */
export function tagSignature(name: string, def: TagDef, whole = false): string {
  if (takesAny(def)) return `<${name} …${def.void ? "/" : ""}>`;
  const names = Object.keys(def.attrs);
  const acts = !whole && name !== "button" && name !== "on" && DOES.filter((k) => names.includes(k)).length >= 7;
  const attrs = names.filter((k) => !(acts && DOES.includes(k))).map((k) => attrSignature(k, def.attrs[k]));
  return `<${[name, ...attrs, ...(acts ? ["…does"] : [])].join(" ")}${def.void ? "/" : ""}>`;
}

export const TAG_LEGEND = `an attribute's name alone: a text; =N a number; =true a switch (true or false); =source rows or a list (rows | where(…), data.x.items); =a|b one of these; =long a long text (code, a template); …does: what a button does (${DOES.join(" ")}); a tag ending in /> has nothing inside. On any tag: ${Object.entries(ANY_TAG_ATTRS).map(([k, v]) => attrSignature(k, v)).join(" ")}.`;

/**
 * Notes on tags the paragraphs of the reference don't tell: what the tags of a group are for, together (the first is the one the
 * others belong to). A tag in neither is listed with how it is written alone.
 */
export const TAG_NOTES: { tags: string[]; note: string }[] = [
  { tags: ["item"], note: "a row of a list you pick from: a dot for how it stands (tone), its label cut to one line, a small note (sub), the time at its end (meta); state= value= is what picking it sets; what is inside is its ⋯ menu, shown on hover" },
  { tags: ["bubble"], note: "a message of yours in a conversation: right-aligned in a rounded grey bubble, a long one cut with “Show all”" },
  {
    tags: ["sheet", "shead", "sbody", "sfoot", "srow", "scell"],
    note: "a table written out cell by cell (a report, a calendar's week): sheet > shead / sbody / sfoot > srow > scell. A cell: head=true (a column's head), row=true (a row's head), num=true (figures, right-aligned), tone (tinted), span=N. A row: drag=\"value\" (it can be picked up), drop=\"name\" emit=\"event\" (dropped on: the value into state.name, then the event)",
  },
  { tags: ["media"], note: "a file the browser plays or shows: a PDF, audio or video, from an address of Zeff's own (src=\"/api/…\") or the web; h: its height in px" },
  { tags: ["hover", "hovercard"], note: "<hover>what is always shown<hovercard>the card that floats beside it on hover or keyboard focus</hovercard></hover>" },
  { tags: ["use", "slot", "fill"], note: "a block of your own: <use block=\"name\" param=…>what goes where its <slot/> is</use>; <fill slot=\"x\"> for a named slot" },
  { tags: ["part"], note: "a building block of the app this view belongs to (PARTS above)" },
  { tags: ["sidebarframe", "sidebar"], note: "<sidebarframe store=\"key\"><sidebar>…</sidebar>the page</sidebarframe>: a page with a sidebar on its left that folds away (kept in this browser under store)" },
  { tags: ["card"], note: "a framed card (gap=2: tighter; flush=phone: no frame on a phone)" },
  { tags: ["segmented"], note: "a segmented switch with counts: options='[[\"open\",\"Yours\",\"3\"],[\"all\",\"All\"]]' (value, label, count), the one picked in state.<bind>" },
  { tags: ["checklist", "checkrow", "hoverbar", "vrule"], note: "a list of things to do: <checklist><checkrow id label checked=… …does>content<hoverbar>buttons shown on hover in its corner (<vrule/>: a thin line between them)</hoverbar></checkrow></checklist> — the tick box does what the row's acting attributes say" },
  { tags: ["iconbtn"], note: "a button that is an icon: glyph=flag|flag-on|top|bottom|clock|calendar|close|note|spark|clip|time|bell|attach|reply|qr|book|x, label (its name, read aloud), on=true (lit), reveal=true (only while its row is hovered); grace=5 undo=\"Undo\": the click counts after that many seconds unless taken back" },
  { tags: ["ink"], note: "words inline in a tone (bad warn good accent link mono code faint muted strong medium chip tag label flag sign lead — several, parted by spaces); with acting attributes they are a button, hover=\"…\" what they read while their row is hovered" },
  { tags: ["line"], note: "a line of text in a look: h1 h2 lead struck aside meta note ask error caption heading small faint chips bar tools between body bullets bullet" },
  { tags: ["splitbutton"], note: "a main button with a chevron beside it that opens what is inside (menutip: the chevron's tooltip)" },
  { tags: ["rows", "listrow"], note: "<rows><listrow tone=new>…</listrow>…</rows>: a list parted by thin lines" },
  { tags: ["actioncard", "cardtools", "cardaction"], note: "an action as a card: <actioncard icon title detail tone=…>…<cardtools>small buttons, shown on hover</cardtools><cardaction>the button that runs it</cardaction></actioncard>" },
  { tags: ["datepick"], note: "a calendar button that opens the browser's date picker; the day picked goes into state.<bind> (max: the last day that can be picked)" },
  { tags: ["fold"], note: "a fold-out with a small label (look=group: a list's group heading), open or closed as you left it in this browser (store)" },
  { tags: ["caption"], note: "a small heading of a group, with a dot (dot=\"#hex\") and a count (n)" },
  { tags: ["copytext"], note: "a text copied by a click on it" },
  { tags: ["download"], note: "a text saved as a file by a click: <download text name=\"report.json\" type=json|csv|txt|md label/> — in the browser, nothing sent" },
  { tags: ["inset"], note: "a framed panel under a row (what unfolds there)" },
  { tags: ["searchfield", "token", "popover", "optgroup", "option"], note: "a search field with chips and suggestions: <searchfield bind placeholder enter=\"event\" back=\"event\"><token label remove=\"event\"/>…<popover><optgroup label=\"…\"/><option label sub meta …does/>…</popover></searchfield> — the tokens stand before the text, the popover shows while you type" },
  { tags: ["suggested"], note: "a row's suggested actions (the AI's: a reply, a follow-up) — row: its id" },
  { tags: ["know"], note: "what you should know about a row (its people, what is open with them) — nothing while no plugin tells" },
  { tags: ["sources"], note: "mails, letters and appointments by their refs (refs=\"mail:<key>, doc:<id>, event:…\") as cards; todo=\"12\": that todo's whole context behind its toggle" },
  { tags: ["rowtimeline"], note: "what happened with a row, by day — nothing while no plugin tells" },
  { tags: ["workflow"], note: "a todo worked through in guided steps (todo: its id; summary: how far it is)" },
  { tags: ["pipeline"], note: "a merged merge request's pipeline, live: waited for until it is created, then its stages and jobs to the end (project, iid; host: gitlab or github)" },
  { tags: ["girocode"], note: "a transfer as a GiroCode (the EPC QR code a banking app scans), its fields beside it" },
  { tags: ["changes"], note: 'the change card: what an action that can be undone changed — each page, view, flow and function it made or changed with what it was and what it is, the code among it that is still switched off (with its switch), and Undo. undo= the action\'s number: data.<into>.undo of a <button action="assistant" into=…>, or the `undo` a flow\'s assistant.run gives; nothing is drawn while it is empty. undone="event": sent once it was taken back. label="Roll back": what its button says (Undo all of it)' },
];

/**
 * The reference's last part, made from the tags: every tag by name, and — for the tags the paragraphs before it (`told`) don't
 * show — how each is written and what it is for.
 */
export function tagsSection(tags: Record<string, TagDef>, told: string): string {
  const names = Object.keys(tags);
  const shown = (t: string) => new RegExp(`<${t}[\\s>/]`).test(told);
  const noted = new Set(TAG_NOTES.flatMap((g) => g.tags));
  const groups = TAG_NOTES.map((g) => ({ ...g, tags: g.tags.filter((t) => tags[t]) })).filter((g) => g.tags.length && g.tags.some((t) => !shown(t) || g.tags.length === 1));
  const bare = names.filter((t) => !noted.has(t) && !shown(t));
  return [
    `EVERY TAG there is (${names.length}): ${[...names].sort().join(" ")}.`,
    `HOW A TAG IS WRITTEN — ${TAG_LEGEND} An attribute a tag doesn't take is ignored and named when the view is saved.`,
    `MORE TAGS (not told above): ${[...groups.map((g) => `${g.tags.map((t) => tagSignature(t, tags[t])).join(" ")} — ${g.note}`), ...bare.map((t) => tagSignature(t, tags[t]))].join("; ")}.`,
  ].join("\n");
}

/** Some tags as they are written, whole (every attribute), with their note — what the docs tool gives for the tags it is asked about. */
export function tagsReference(tags: Record<string, TagDef>, names: string[]): string {
  const lines = names.map((raw) => {
    const t = raw.trim().toLowerCase().replace(/^<|\/?>$/g, "");
    if (!tags[t]) return `<${t}>: there is no such tag.`;
    const note = TAG_NOTES.find((g) => g.tags.includes(t))?.note;
    return `${tagSignature(t, tags[t], true)}${note ? ` — ${note}` : ""}`;
  });
  return `${lines.join("\n")}\n\n(${TAG_LEGEND})`;
}
