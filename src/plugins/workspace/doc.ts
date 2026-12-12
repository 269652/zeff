/**
 * A page's content (the Workspace plugin): a ProseMirror document as the editor (Tiptap) keeps it, as
 * JSON. Here is what the server does with it without an editor: the plain text (search), Markdown both
 * ways (export, agents writing pages), the references in it (people, pages, todos, tickets — for
 * backlinks), and a whitelist that cleans what a client sends. Client-safe.
 */

import { legacyDataBlock, LEGACY_DATA_BLOCKS } from "./legacy-blocks";
import { normalizeSteps, stepsFromText, stepsToText } from "./table-pipe";
import { COLORS } from "./model";
import { MAX_STATE, wantsOf } from "@/lib/widgets/bridge";
import { MAX_WIDGET_HTML, WIDGET_LIBS } from "@/lib/widgets/sandbox";

export type Mark = { type: string; attrs?: Record<string, unknown> };
export type DocNode = { type: string; attrs?: Record<string, unknown>; content?: DocNode[]; marks?: Mark[]; text?: string };
export type Doc = { type: "doc"; content: DocNode[] };

export const emptyDoc = (): Doc => ({ type: "doc", content: [{ type: "paragraph" }] });

/** metric: a Kennzahl (its key) — shown with its value now. */
export type RefKind = "person" | "page" | "todo" | "ticket" | "metric" | "circle";
export type DocRef = { kind: RefKind; ref: string; label: string };

// ---------------------------------------------------------------------------
// Plain text and references
// ---------------------------------------------------------------------------

const BLOCKS = new Set(["paragraph", "heading", "listItem", "taskItem", "blockquote", "codeBlock", "tableRow", "detailsSummary", "callout", "horizontalRule"]);

/** The text of a document, a block per line — for search and for the AI. */
/** A document with an id on every to-do list and every item that has none (or shares one) - the ones that have one keep it. */
export function withTaskIds(doc: Doc, previous?: Doc | null): Doc {
  if (!JSON.stringify(doc).includes('"taskList"')) return doc;
  const seen = new Set<string>();
  // A document written anew (an AI's Markdown) keeps the ids of the lists it names and of the items whose text is the same.
  const before = new Map<string, { text: string; id: string; used: boolean }[]>();
  const collect = (n: DocNode) => {
    if (n.type === "taskList" && n.attrs?.listId) before.set(String(n.attrs.listId), (n.content ?? []).map((i) => ({ text: taskItemText(i), id: String(i.attrs?.itemId ?? ""), used: false })).filter((i) => i.id));
    for (const c of n.content ?? []) collect(c);
  };
  if (previous) collect(previous as DocNode);
  const claim = (listId: string, text: string): string => {
    const hit = before.get(listId)?.find((i) => !i.used && i.text === text);
    if (hit) hit.used = true;
    return hit?.id ?? "";
  };
  const listOf = new WeakMap<DocNode, string>();
  const fresh = (p: string) => `${p}${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;
  const fix = (n: DocNode): DocNode => {
    let attrs = n.attrs;
    const key = n.type === "taskList" ? "listId" : n.type === "taskItem" ? "itemId" : "";
    if (key) {
      let have = String(attrs?.[key] ?? "");
      if (key === "itemId" && !have) have = claim(listOf.get(n) ?? "", taskItemText(n));
      let id = have && !seen.has(have) ? have : fresh(key === "listId" ? "t" : "i");
      while (seen.has(id)) id = fresh(key === "listId" ? "t" : "i");
      seen.add(id);
      if (id !== String(attrs?.[key] ?? "")) attrs = { ...(attrs ?? {}), [key]: id };
    }
    if (n.type === "taskList") for (const i of n.content ?? []) listOf.set(i, String(attrs?.listId ?? ""));
    return { ...n, ...(attrs ? { attrs } : {}), ...(n.content ? { content: n.content.map(fix) } : {}) };
  };
  return fix(doc as DocNode) as Doc;
}

/**
 * A document whose to-do lists are Zeff todos unless one was switched off (a note of the Agenda: its checklist's items are todos —
 * in the Todos, with @, ticked from either side). Only lists not inside another list's item; `engine: false` stays.
 */
export function withEngineLists(doc: Doc): Doc {
  if (!JSON.stringify(doc).includes('"taskList"')) return doc;
  const fix = (n: DocNode, inItem: boolean): DocNode => {
    const on = n.type === "taskList" && !inItem && n.attrs?.engine !== false && n.attrs?.engine !== true;
    return { ...n, ...(on ? { attrs: { ...(n.attrs ?? {}), engine: true } } : {}), ...(n.content ? { content: n.content.map((c) => fix(c, inItem || n.type === "taskItem")) } : {}) };
  };
  return fix(doc as DocNode, false) as Doc;
}

/** What a to-do item says: its own text, not the items below it. */
const taskItemText = (item: DocNode): string =>
  (item.content ?? [])
    .filter((c) => c.type !== "taskList")
    .map((c) => docText(c))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

export function docText(doc: DocNode | null | undefined): string {
  const out: string[] = [];
  let line = "";
  const flush = () => {
    if (line.trim()) out.push(line.trim());
    line = "";
  };
  const walk = (n: DocNode) => {
    if (n.type === "text") line += n.text ?? "";
    else if (n.type === "hardBreak") line += " ";
    else if (n.type === "zeffRef") line += String(n.attrs?.label ?? "");
    else if (n.type === "tableCell" || n.type === "tableHeader") {
      (n.content ?? []).forEach(walk);
      line += " ";
    } else {
      if (BLOCKS.has(n.type)) flush();
      (n.content ?? []).forEach(walk);
      if (BLOCKS.has(n.type)) flush();
    }
  };
  if (doc) walk(doc);
  flush();
  return out.join("\n");
}

/** The people, pages, todos and tickets a document names — each once, in the order they come. */
export function docRefs(doc: DocNode | null | undefined): DocRef[] {
  const seen = new Map<string, DocRef>();
  const add = (kind: RefKind, ref: string, label: string) => {
    if (ref && !seen.has(`${kind}:${ref}`)) seen.set(`${kind}:${ref}`, { kind, ref, label });
  };
  const walk = (n: DocNode) => {
    if (n.type === "zeffRef") {
      const kind = String(n.attrs?.kind ?? "");
      if (kind === "person" || kind === "page" || kind === "todo" || kind === "ticket" || kind === "metric" || kind === "circle") add(kind, String(n.attrs?.ref ?? ""), String(n.attrs?.label ?? ""));
    }
    for (const m of n.marks ?? []) {
      const href = m.type === "link" ? String(m.attrs?.href ?? "") : "";
      const page = /^\/workspace\/(\d+)(?:[/?#]|$)/.exec(href);
      if (page) add("page", page[1], n.text ?? "");
    }
    (n.content ?? []).forEach(walk);
  };
  if (doc) walk(doc);
  return [...seen.values()];
}

// ---------------------------------------------------------------------------
// Markdown out
// ---------------------------------------------------------------------------

// (an underscore inside a word is no emphasis — markdownToDoc and CommonMark read it as text — so it isn't escaped: workspace_update_row stays as written)
const ESC = /([\\`*[\]<>]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}]))/gu;

function inline(nodes: DocNode[] | undefined): string {
  let out = "";
  for (const n of nodes ?? []) {
    if (n.type === "hardBreak") {
      out += "  \n";
      continue;
    }
    if (n.type === "zeffRef") {
      const label = String(n.attrs?.label ?? "");
      const kind = String(n.attrs?.kind ?? "");
      const ref = String(n.attrs?.ref ?? "");
      // A mention as the reference it is ([[page:12|Label]]), so writing the text back keeps it a mention.
      if ((kind === "page" || kind === "todo" || kind === "ticket" || kind === "person" || kind === "metric" || kind === "circle") && ref) out += `[[${kind}:${ref}${label ? `|${label.replace(/[\]|]/g, "")}` : ""}]]`;
      else out += label;
      continue;
    }
    if (n.type === "inlineFormula") {
      out += `{=${String(n.attrs?.src ?? "").replace(/[{}\n]/g, "")}}`;
      continue;
    }
    if (n.type === "image") {
      out += `![${String(n.attrs?.alt ?? "")}](${String(n.attrs?.src ?? "")})`;
      continue;
    }
    let t = n.text ?? "";
    const marks = n.marks ?? [];
    const code = marks.some((m) => m.type === "code");
    if (!code) t = t.replace(ESC, "\\$1");
    for (const m of marks) {
      if (m.type === "code") t = `\`${t}\``;
      else if (m.type === "bold") t = `**${t}**`;
      else if (m.type === "italic") t = `*${t}*`;
      else if (m.type === "strike") t = `~~${t}~~`;
      else if (m.type === "underline") t = `<u>${t}</u>`;
      else if (m.type === "highlight") t = `==${t}==`;
      else if (m.type === "link") t = `[${t}](${String(m.attrs?.href ?? "")})`;
    }
    out += t;
  }
  return out;
}

const indentLines = (s: string, pad: string) => s.split("\n").map((l) => (l ? pad + l : l)).join("\n");

function block(n: DocNode, ctx: { ordered?: number; nested?: boolean } = {}): string {
  const kids = n.content ?? [];
  const blocks = (list: DocNode[]) => list.map((c) => block(c)).filter((s) => s !== "").join("\n\n");
  switch (n.type) {
    case "paragraph":
      return inline(kids);
    case "heading":
      return `${"#".repeat(Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1))))} ${inline(kids)}`;
    case "bulletList":
      return kids.map((li) => block(li, {})).join("\n");
    case "orderedList":
      return kids.map((li, i) => block(li, { ordered: Number(n.attrs?.start ?? 1) + i })).join("\n");
    case "taskList": {
      const head: Record<string, unknown> = {};
      if (!ctx.nested) {
        if (n.attrs?.listId) head.id = n.attrs.listId;
        if (n.attrs?.title) head.title = n.attrs.title;
        if (n.attrs?.engine === true || n.attrs?.engine === false) head.engine = n.attrs.engine;
      }
      return `${Object.keys(head).length ? `:::list ${JSON.stringify(head)}\n` : ""}${kids.map((li) => block(li, {})).join("\n")}`;
    }
    case "listItem":
    case "taskItem": {
      const mark = n.type === "taskItem" ? (n.attrs?.checked ? "- [x] " : "- [ ] ") : ctx.ordered ? `${ctx.ordered}. ` : "- ";
      const parts = kids.map((c) => (c.type === "bulletList" || c.type === "orderedList" || c.type === "taskList" ? indentLines(block(c, { nested: true }), "  ") : block(c)));
      const [first0 = "", ...rest] = parts;
      // A to-do item's due day closes its first line: "@due(2026-11-02)".
      const first = n.type === "taskItem" && /^\d{4}-\d{2}-\d{2}$/.test(String(n.attrs?.due ?? "")) ? `${first0} @due(${String(n.attrs?.due)})` : first0;
      return `${mark}${first}${rest.length ? `\n${rest.map((r) => (/^\s*(-|\d+\.) /.test(r) ? r : indentLines(r, "  "))).join("\n")}` : ""}`;
    }
    case "blockquote":
      return blocks(kids).split("\n").map((l) => `> ${l}`.trimEnd()).join("\n");
    case "callout":
      return `:::callout ${String(n.attrs?.icon ?? "💡")} ${String(n.attrs?.tone ?? "gray")}\n${blocks(kids)}\n:::`;
    case "codeCell":
      // A code cell: its language, its run number and its code (the outputs stay with the page, not in Markdown).
      return `:::code ${JSON.stringify({ language: String(n.attrs?.language ?? "python"), ...(Number(n.attrs?.count) > 0 ? { count: Number(n.attrs?.count) } : {}), ...(String(n.attrs?.name ?? "").trim() ? { name: String(n.attrs?.name).trim() } : {}), ...(codeInputs(n.attrs?.inputs).length ? { inputs: codeInputs(n.attrs?.inputs) } : {}) })}
${String(n.attrs?.source ?? "").replace(/^:::$/gm, " :::")}
:::`;
    case "panel":
      return `:::panel ${JSON.stringify({ title: String(n.attrs?.title ?? ""), ...(n.attrs?.desc ? { desc: String(n.attrs.desc) } : {}), ...(n.attrs?.collapsed ? { collapsed: true } : {}) })}
${blocks(kids)}
:::`;
    case "codeBlock":
      return `\`\`\`${String(n.attrs?.language ?? "")}\n${kids.map((c) => c.text ?? "").join("")}\n\`\`\``;
    case "horizontalRule":
      return "---";
    case "image":
      return `![${String(n.attrs?.alt ?? "")}](${String(n.attrs?.src ?? "")})`;
    case "details": {
      const summary = kids.find((c) => c.type === "detailsSummary");
      const body = kids.find((c) => c.type === "detailsContent");
      return `:::toggle ${inline(summary?.content)}\n${blocks(body?.content ?? [])}\n:::`;
    }
    case "table": {
      const rows = kids.map((r) => (r.content ?? []).map((c) => blocks(c.content ?? []).replace(/\n+/g, " ").replace(/\|/g, "\\|")));
      if (!rows.length) return "";
      const width = Math.max(...rows.map((r) => r.length));
      const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
      return [line(rows[0]), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...rows.slice(1).map(line)].join("\n");
    }
    case "aiBlock":
      return `:::ai ${n.attrs?.auto ? "auto " : ""}${String(n.attrs?.prompt ?? "").replace(/\n/g, " ")}\n${String(n.attrs?.text ?? "")}\n:::`;
    case "assistCard":
      return ""; // "✨ Think along" is the editor's: an agent's Markdown neither shows nor makes one
    case "zeffModule":
      return `:::zeff ${String(n.attrs?.module ?? "")}${n.attrs?.key ? ` ${String(n.attrs.key)}` : ""}`;
    case "rowView":
      return ":::rowview";
    case "zeffActivity":
      return `:::block activity {"limit":${Number(n.attrs?.limit) || 12}}`;
    case "zeffBelongs":
      return ":::block belongs";
    case "zeffForm":
      // A form page shown in the page by its id (none yet: `:::form`).
      return Number(n.attrs?.formId) > 0 ? `:::form ${Number(n.attrs!.formId)}` : ":::form";
    case "calendarEmbed":
      return `:::calendar ${Number(n.attrs?.calendarId) || 0} ${["day", "week", "month"].includes(String(n.attrs?.view)) ? String(n.attrs?.view) : "week"}${/^\d{4}-\d{2}-\d{2}$/.test(String(n.attrs?.day ?? "")) ? ` @${String(n.attrs?.day)}` : ""}${/^\d+(,\d+)*$/.test(String(n.attrs?.also ?? "")) ? ` +${String(n.attrs?.also)}` : ""}`;
    case "tablePipe":
      // A transform of a page's table: its name, what it reads, its steps (JSON, one line).
      return `:::pipe ${JSON.stringify({ name: String(n.attrs?.name ?? ""), from: String(n.attrs?.from ?? ""), steps: stepsFromText(n.attrs?.steps), ...(n.attrs?.desc ? { desc: String(n.attrs.desc) } : {}), ...(n.attrs?.collapsed ? { collapsed: true } : {}) })}`;
    case "pipeResult":
      return `:::result ${JSON.stringify({ of: String(n.attrs?.of ?? ""), title: String(n.attrs?.title ?? "") })}`;
    case "zeffTimeline":
      return `:::block timeline ${JSON.stringify({ ...(n.attrs?.ref ? { ref: String(n.attrs.ref) } : {}), limit: Number(n.attrs?.limit) || 20 })}`;
    case "zeffTabs":
      return `:::tabs\n${kids.map((c) => block(c)).join("\n")}\n:::`;
    case "zeffTab":
      return `:::tab ${String(n.attrs?.title ?? "Tab")}\n${blocks(kids)}\n:::`;
    case "zeffApp":
      return appMarkdown(n.attrs ?? {});
    case "zeffWidget": {
      // A widget as one line: which, its settings, its own title and header (lossless - written back it is the same block).
      let config: unknown = {};
      try {
        config = JSON.parse(String(n.attrs?.config ?? "{}"));
      } catch {
        // no settings
      }
      const a = { ...(config && typeof config === "object" && Object.keys(config).length ? { config } : {}), ...(n.attrs?.title ? { title: String(n.attrs.title) } : {}), ...(n.attrs?.header ? { header: String(n.attrs.header) } : {}) };
      return `:::widget ${String(n.attrs?.widget ?? "")}${Object.keys(a).length ? ` ${JSON.stringify(a)}` : ""}`;
    }
    case "zeffBlock":
      return `:::use ${String(n.attrs?.block ?? "")}${n.attrs?.params && n.attrs.params !== "{}" ? ` ${String(n.attrs.params)}` : ""}`;
    case "databaseView":
      return `:::database ${String(n.attrs?.dbId ?? "")}${/^[\w~-]+$/.test(String(n.attrs?.viewId ?? "")) ? ` @${String(n.attrs!.viewId)}` : ""}${n.attrs?.title ? ` ${String(n.attrs.title)}` : ""}`;
    case "todoListEmbed":
      return `:::todolist ${String(n.attrs?.pageId ?? "")} ${String(n.attrs?.listId ?? "")}`;
    case "pageEmbed":
      return `:::page ${String(n.attrs?.pageId ?? "")}${n.attrs?.title ? ` ${String(n.attrs.title)}` : ""}`;
    case "doc":
      return blocks(kids);
    default:
      return kids.length ? blocks(kids) : inline([n]);
  }
}

/** What Markdown keeps through docToMarkdown → markdownToDoc (tested): blocks and marks a round trip doesn't lose. */
const MD_NODES = new Set(["doc", "paragraph", "heading", "text", "hardBreak", "bulletList", "orderedList", "listItem", "taskList", "taskItem", "blockquote", "codeBlock", "horizontalRule", "table", "tableRow", "tableHeader", "tableCell", "image"]);
const MD_MARKS = new Set(["bold", "italic", "code", "strike", "link"]);

/**
 * Whether a document can be edited as Markdown without losing anything (the phone's offline editor): only the blocks and
 * marks Markdown keeps — a callout, a toggle, an embedded database, a mention or a colour would be lost on the way back.
 */
export function markdownEditable(doc: unknown): boolean {
  if (!doc || typeof doc !== "object") return true;
  const ok = (n: unknown): boolean => {
    if (!n || typeof n !== "object") return true;
    const node = n as { type?: unknown; marks?: { type?: unknown }[]; content?: unknown[] };
    if (typeof node.type !== "string" || !MD_NODES.has(node.type)) return false;
    if ((node.marks ?? []).some((m) => typeof m?.type !== "string" || !MD_MARKS.has(m.type))) return false;
    return (node.content ?? []).every(ok);
  };
  return ok(doc);
}

/** A document as Markdown. */
export function docToMarkdown(doc: DocNode | null | undefined): string {
  return doc ? `${block(doc).trim()}\n` : "";
}

// ---------------------------------------------------------------------------
// Markdown in (for what an agent writes — the editor itself parses pasted Markdown)
// ---------------------------------------------------------------------------

function parseInline(src: string): DocNode[] {
  const out: DocNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(==[^=]+==)|(\*[^*\s][^*]*\*)|((?<![\p{L}\p{N}])_[^_\s][^_]*_(?![\p{L}\p{N}]))|(\[\[(?:page|todo|ticket|person|metric|circle):[^\]|]+(?:\|[^\]]*)?\]\])|(\{=[^{}\n]*\})|(!?\[[^\]]*\]\([^)\s]+\))/gu;
  let at = 0;
  const text = (t: string, marks: Mark[] = []) => {
    if (t) out.push(marks.length ? { type: "text", text: t.replace(/\\([\\`*_[\]<>])/g, "$1"), marks } : { type: "text", text: t.replace(/\\([\\`*_[\]<>])/g, "$1") });
  };
  for (const m of src.matchAll(re)) {
    const i = m.index ?? 0;
    text(src.slice(at, i));
    const s = m[0];
    if (s.startsWith("`")) text(s.slice(1, -1), [{ type: "code" }]);
    else if (s.startsWith("**")) text(s.slice(2, -2), [{ type: "bold" }]);
    else if (s.startsWith("~~")) text(s.slice(2, -2), [{ type: "strike" }]);
    else if (s.startsWith("==")) text(s.slice(2, -2), [{ type: "highlight" }]);
    else if (s.startsWith("*") || s.startsWith("_")) text(s.slice(1, -1), [{ type: "italic" }]);
    else if (s.startsWith("{=")) out.push({ type: "inlineFormula", attrs: { src: s.slice(2, -1).trim() } });
    else if (s.startsWith("[[")) {
      const r = /^\[\[(page|todo|ticket|person|metric|circle):([^\]|]+)(?:\|([^\]]*))?\]\]$/.exec(s)!;
      const ref = r[2].trim();
      out.push({ type: "zeffRef", attrs: { kind: r[1], ref, label: (r[3] ?? "").trim() || (r[1] === "todo" ? `T-${ref}` : ref), href: r[1] === "page" ? `/workspace/${ref}` : r[1] === "metric" ? `/workspace/metrics#${ref}` : "" } });
    } else {
      const l = /^(!?)\[([^\]]*)\]\(([^)\s]+)\)$/.exec(s)!;
      if (l[1]) out.push({ type: "image", attrs: { src: l[3], alt: l[2] } });
      else text(l[2], [{ type: "link", attrs: { href: l[3] } }]);
    }
    at = i + s.length;
  }
  text(src.slice(at));
  return out;
}

const para = (s: string): DocNode => ({ type: "paragraph", content: parseInline(s) });

/** Markdown as a document: headings, lists (nested), task lists, quotes, code fences, rules, tables, paragraphs, inline marks. */
export function markdownToDoc(md: string): Doc {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;

  // The head of a to-do list (":::list {...}") waits here for the list that follows.
  let pendingList: Record<string, unknown> | null = null;
  const parseBlocks = (stop: (l: string) => boolean = () => false): DocNode[] => {
    const out: DocNode[] = [];
    while (i < lines.length && !stop(lines[i])) {
      const l = lines[i];
      if (!l.trim()) {
        i++;
        continue;
      }
      const fence = /^```(\S*)\s*$/.exec(l);
      if (fence) {
        const code: string[] = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++]);
        i++;
        out.push({ type: "codeBlock", attrs: { language: fence[1] || null }, content: code.length ? [{ type: "text", text: code.join("\n") }] : undefined });
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(l);
      if (h) {
        out.push({ type: "heading", attrs: { level: Math.min(3, h[1].length) }, content: parseInline(h[2].trim()) });
        i++;
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) {
        out.push({ type: "horizontalRule" });
        i++;
        continue;
      }
      // :::ai [auto] instruction / its text / :::  - an AI block: what the AI wrote by the instruction, from the page
      const ai = /^:::ai\s+(auto\s+)?(.*)$/.exec(l);
      if (ai) {
        const text: string[] = [];
        i++;
        while (i < lines.length && lines[i].trim() !== ":::") text.push(lines[i++]);
        i++;
        out.push({ type: "aiBlock", attrs: { prompt: ai[2].trim(), text: text.join("\n").trim(), at: "", auto: !!ai[1] } });
        continue;
      }
      // :::rowview  - the custom view a plugin brings for the rows of this database (a person's page)
      if (/^:::rowview\s*$/.test(l)) {
        out.push({ type: "rowView" });
        i++;
        continue;
      }
      // :::zeff briefing [KEY]  - what Zeff knows about a ticket (its row's, or the key's), as a block
      const zm = /^:::zeff\s+([a-z]+)\s*([A-Za-z][A-Za-z0-9]*-\d+)?\s*$/.exec(l);
      if (zm && (BLOCK_MODULES as readonly string[]).includes(zm[1])) {
        out.push({ type: "zeffModule", attrs: { module: zm[1], key: (zm[2] ?? "").toUpperCase() } });
        i++;
        continue;
      }
      // :::list {"id":"t1","title":"…","engine":true}  - the head of the to-do list that follows (its id, its title, whether it feeds the Todo engine)
      const lm = /^:::list\s+(\{.*\})\s*$/.exec(l);
      if (lm) {
        try {
          pendingList = JSON.parse(lm[1]) as Record<string, unknown>;
        } catch {
          pendingList = null;
        }
        i++;
        continue;
      }
      // :::todolist 12 t3k9  - the to-do list t3k9 of page 12, shown here
      const tl = /^:::todolist\s+(\d+)\s+([\w-]+)\s*$/.exec(l);
      if (tl) {
        out.push({ type: "todoListEmbed", attrs: { pageId: Number(tl[1]), listId: tl[2] } });
        i++;
        continue;
      }
      // :::page 12 [title]  - another page shown in this one (an inline page)
      const pg = /^:::page\s+(\d+)\s*(.*)$/.exec(l);
      if (pg) {
        out.push({ type: "pageEmbed", attrs: { pageId: Number(pg[1]), title: pg[2].trim() } });
        i++;
        continue;
      }
      // :::calendar 7 month @2026-11-01 +3,5  - a calendar shown in the page (a day, a week, a month of it — the one it stands on), other calendars beside it
      const cal = /^:::calendar\s+(\d+)(?:\s+(day|week|month))?(?:\s+@(\d{4}-\d{2}-\d{2}))?(?:\s+\+(\d+(?:,\d+)*))?\s*$/.exec(l);
      if (cal) {
        out.push({ type: "calendarEmbed", attrs: { calendarId: Number(cal[1]), view: cal[2] ?? "week", day: cal[3] ?? "", also: cal[4] ?? "" } });
        i++;
        continue;
      }
      // :::form 12  - the form page 12 filled in right in the page (:::form alone: one to be made)
      const fm = /^:::form(?:\s+(\d+))?\s*$/.exec(l);
      if (fm) {
        out.push({ type: "zeffForm", attrs: { formId: fm[1] ? Number(fm[1]) : null } });
        i++;
        continue;
      }
      // :::use name [{"param":"value"}]  - a block of your own (the view language) right in the page
      const use = /^:::use\s+([a-z][a-z0-9_.-]*)\s*(\{.*\})?\s*$/.exec(l);
      if (use) {
        out.push({ type: "zeffBlock", attrs: { block: use[1], params: blockParams(use[2] ?? "{}") } });
        i++;
        continue;
      }
      // :::database 12 [@view] [title]  - a database shown in the page (by one of its views)
      const db = /^:::database\s+(\d+)(?:\s+@([\w~-]+))?\s*(.*)$/.exec(l);
      if (db) {
        out.push({ type: "databaseView", attrs: { dbId: Number(db[1]), viewId: db[2] ?? "", title: db[3].trim() } });
        i++;
        continue;
      }
      // :::code {"language":"python"} / its code / :::  - a code cell that runs (the Notebook plugin)
      const cc = /^:::code(?:\s+(\{.*\}))?\s*$/.exec(l);
      if (cc) {
        let a: Record<string, unknown> = {};
        try {
          a = cc[1] ? (JSON.parse(cc[1]) as Record<string, unknown>) : {};
        } catch {
          a = {};
        }
        const code: string[] = [];
        i++;
        while (i < lines.length && lines[i].trimEnd() !== ":::") code.push(lines[i++]);
        i++;
        out.push({ type: "codeCell", attrs: codeCellAttrs({ language: a.language, count: a.count, name: a.name, inputs: Array.isArray(a.inputs) ? JSON.stringify(a.inputs) : "", source: code.join("\n").replace(/^ :::$/gm, ":::") }) });
        continue;
      }
      // :::app {"title":"…","libs":["chart"],"writes":[12]} / its HTML / :::  - a widget an AI wrote (a form, a table, a small app)
      const ap = /^:::app(?:\s+(\{.*\}))?\s*$/.exec(l);
      if (ap) {
        const code: string[] = [];
        i++;
        // (Its end: a line that is ":::" from its start — one of its code's own was written with a space before it.)
        while (i < lines.length && lines[i].trimEnd() !== ":::") code.push(lines[i++]);
        i++;
        const made = appNode(ap[1] ?? "", code.join("\n"));
        if (made) out.push(made);
        continue;
      }
      // :::widget calendar.agenda {"config":{"days":3},"title":"Next"}  - a plugin's widget
      const wg = /^:::widget\s+([\w.-]+)\s*(\{.*\})?\s*$/.exec(l);
      if (wg) {
        let a: Record<string, unknown> = {};
        try {
          a = wg[2] ? (JSON.parse(wg[2]) as Record<string, unknown>) : {};
        } catch {
          a = {};
        }
        const config = a.config && typeof a.config === "object" && !Array.isArray(a.config) ? a.config : {};
        out.push({ type: "zeffWidget", attrs: { widget: wg[1], config: JSON.stringify(config), title: typeof a.title === "string" ? a.title : "", header: a.header === "show" || a.header === "hide" ? a.header : "" } });
        i++;
        continue;
      }
      // :::pipe {"name":"Ergebnis","from":"Ausgaben","steps":[…]}  - a page's table transformed;  :::result {"of":"Ergebnis"}  - a table showing its output
      const pp = /^:::(pipe|result)\s*(\{.*\})?\s*$/.exec(l);
      if (pp) {
        let a: Record<string, unknown> = {};
        try {
          a = pp[2] ? (JSON.parse(pp[2]) as Record<string, unknown>) : {};
        } catch {
          a = {};
        }
        const t = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
        out.push(
          pp[1] === "pipe"
            ? { type: "tablePipe", attrs: { name: t(a.name, 80), from: t(a.from, 120), steps: stepsToText(normalizeSteps(a.steps)), desc: t(a.desc, 400), collapsed: a.collapsed === true } }
            : { type: "pipeResult", attrs: { of: t(a.of, 120), title: t(a.title, 120) } },
        );
        i++;
        continue;
      }
      // :::block activity {"limit":12}, belongs, timeline  - the entry's own blocks
      const blk = /^:::block\s+(activity|belongs|timeline)\s*(\{.*\})?\s*$/.exec(l);
      if (blk) {
        let attrs: Record<string, unknown> = {};
        try {
          attrs = blk[2] ? (JSON.parse(blk[2]) as Record<string, unknown>) : {};
        } catch {
          attrs = {};
        }
        if (blk[1] === "timeline") {
          out.push({ type: "zeffTimeline", attrs: { ref: typeof attrs.ref === "string" ? attrs.ref : "", limit: typeof attrs.limit === "number" ? attrs.limit : 20 } });
          i++;
          continue;
        }
        out.push({ type: blk[1] === "activity" ? "zeffActivity" : "zeffBelongs", attrs: blk[1] === "activity" && typeof attrs.limit === "number" ? { limit: attrs.limit } : {} });
        i++;
        continue;
      }
      // :::callout 💡 blue ... :::   and   :::toggle Summary ... :::   (nested blocks inside; they may nest)
      const dir = /^:::(callout|toggle|tabs|tab|panel)\s*(.*)$/.exec(l);
      if (dir) {
        const inner: string[] = [];
        let depth = 1;
        i++;
        while (i < lines.length) {
          if (/^:::(callout|toggle|tabs|tab|panel)\b/.test(lines[i])) depth++;
          else if (/^:::\s*$/.test(lines[i]) && --depth === 0) break;
          inner.push(lines[i++]);
        }
        i++;
        const kids = markdownToDoc(inner.join("\n")).content;
        if (dir[1] === "callout") {
          const parts = dir[2].trim().split(/\s+/).filter(Boolean);
          const tone = parts.find((x) => (COLORS as readonly string[]).includes(x));
          const icon = parts.find((x) => x !== tone) ?? "💡";
          out.push({ type: "callout", attrs: { icon, tone: tone ?? "gray" }, content: kids });
        } else if (dir[1] === "panel") {
          let a: Record<string, unknown> = {};
          try {
            a = dir[2].trim() ? (JSON.parse(dir[2].trim()) as Record<string, unknown>) : {};
          } catch {
            a = {};
          }
          const tx = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
          out.push({ type: "panel", attrs: { title: tx(a.title, 120), desc: tx(a.desc, 400), collapsed: a.collapsed === true }, content: kids.length ? kids : [{ type: "paragraph" }] });
        } else if (dir[1] === "tabs") {
          const tabs = kids.filter((k) => k.type === "zeffTab");
          if (tabs.length) out.push({ type: "zeffTabs", attrs: { active: 0 }, content: tabs });
        } else if (dir[1] === "tab") out.push({ type: "zeffTab", attrs: { title: dir[2].trim().slice(0, 60) || "Tab" }, content: kids.length ? kids : [{ type: "paragraph" }] });
        else out.push({ type: "details", attrs: { open: false }, content: [{ type: "detailsSummary", content: parseInline(dir[2].trim() || "Details") }, { type: "detailsContent", content: kids }] });
        continue;
      }
      if (/^>\s?/.test(l)) {
        const q: string[] = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ""));
        const inner = markdownToDoc(q.join("\n")).content;
        out.push({ type: "blockquote", content: inner });
        continue;
      }
      if (/^\s*([-*+]|\d+\.)\s+/.test(l)) {
        const list = parseList(l.match(/^\s*/)![0].length);
        if (pendingList && list.type === "taskList") {
          const { id, title, engine } = pendingList;
          list.attrs = { ...(typeof id === "string" ? { listId: id } : {}), ...(typeof title === "string" ? { title } : {}), ...(typeof engine === "boolean" ? { engine } : {}) };
        }
        pendingList = null;
        out.push(list);
        continue;
      }
      if (/^\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        const cells = (s: string) => s.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
        const rows = [cells(l)];
        i += 2;
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push({
          type: "table",
          content: rows.map((r, ri) => ({ type: "tableRow", content: r.map((c) => ({ type: ri === 0 ? "tableHeader" : "tableCell", content: [para(c)] })) })),
        });
        continue;
      }
      // A paragraph: lines up to a blank line or the start of another block.
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|:::|>\s?|\s*([-*+]|\d+\.)\s+|-{3,}\s*$)/.test(lines[i])) buf.push(lines[i++].trim());
      if (!buf.length) buf.push(lines[i++]);
      out.push(para(buf.join(" ")));
    }
    return out;
  };

  const parseList = (indent: number): DocNode => {
    const first = /^\s*(?:([-*+])|(\d+)\.)\s+/.exec(lines[i])!;
    const ordered = !!first[2];
    const items: DocNode[] = [];
    // A list is all tasks or none: a task item after plain ones (or the other way) starts another list.
    const isTask = (text: string) => /^\[( |x|X)\]\s+/.test(text);
    const tasks = isTask(lines[i].replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""));
    while (i < lines.length) {
      const m = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/.exec(lines[i]);
      if (!m || m[1].length !== indent || !!m[3] !== ordered || isTask(m[4]) !== tasks) break;
      i++;
      let text = m[4];
      const task = /^\[( |x|X)\]\s+(.*)$/.exec(text);
      let due = "";
      if (task) {
        text = task[2];
        const d = /\s@due\((\d{4}-\d{2}-\d{2})\)\s*$/.exec(text);
        if (d) {
          due = d[1];
          text = text.slice(0, d.index);
        }
      }
      const kids: DocNode[] = [para(text)];
      // Nested lists and continuation lines belong to the item.
      while (i < lines.length) {
        const nm = /^(\s*)(?:[-*+]|\d+\.)\s+/.exec(lines[i]);
        if (nm && nm[1].length > indent) kids.push(parseList(nm[1].length));
        else break;
      }
      items.push(task ? { type: "taskItem", attrs: { checked: task[1] !== " ", ...(due ? { due } : {}) }, content: kids } : { type: "listItem", content: kids });
    }
    return tasks ? { type: "taskList", content: items } : ordered ? { type: "orderedList", attrs: { start: Number(first[2]) || 1 }, content: items } : { type: "bulletList", content: items };
  };

  const content = parseBlocks();
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

// ---------------------------------------------------------------------------
// Cleaning what a client sends
// ---------------------------------------------------------------------------

const NODE_ATTRS: Record<string, string[]> = {
  doc: [],
  paragraph: [],
  heading: ["level"],
  bulletList: [],
  orderedList: ["start", "type"],
  listItem: [],
  taskList: ["listId", "title", "engine"],
  taskItem: ["checked", "itemId", "due"],
  blockquote: [],
  codeBlock: ["language"],
  horizontalRule: [],
  hardBreak: [],
  text: [],
  image: ["src", "alt", "title", "width"],
  table: ["name", "locked"],
  tableRow: [],
  tableHeader: ["colspan", "rowspan", "colwidth"],
  tableCell: ["colspan", "rowspan", "colwidth"],
  details: ["open"],
  detailsSummary: [],
  detailsContent: [],
  callout: ["icon", "tone"],
  panel: ["title", "desc", "collapsed"],
  codeCell: ["language", "source", "outputs", "count", "name", "inputs", "result"],
  flexBox: ["dir", "gap", "wrap", "span"],
  zeffRoutine: [],
  zeffWidget: ["widget", "config", "title", "header"],
  zeffForm: ["formId"],
  zeffIf: ["field", "op", "value"],
  zeffField: ["prop", "label"],
  zeffRelated: ["dbId", "prop"],
  zeffButton: ["label", "action", "prop", "value"],
  zeffActivity: ["limit"],
  zeffBelongs: [],
  zeffTimeline: ["ref", "limit"],
  tablePipe: ["name", "from", "steps", "desc", "collapsed"],
  pipeResult: ["of", "title"],
  calendarEmbed: ["calendarId", "view", "day", "also", "proposals"],
  zeffTabs: ["active"],
  zeffTab: ["title"],
  zeffRef: ["kind", "ref", "label", "href"],
  inlineFormula: ["src"],
  databaseView: ["dbId", "viewId", "title"],
  // A block of your own (the view language) right in the page: its name, its parameters (a JSON object of texts).
  zeffBlock: ["block", "params"],
  pageEmbed: ["pageId", "title"],
  todoListEmbed: ["pageId", "listId"],
  zeffModule: ["module", "key"],
  rowView: [],
  aiBlock: ["prompt", "text", "at", "auto"],
  assistCard: ["id", "state"],
  zeffApp: ["title", "prompt", "html", "libs", "writes", "ai", "state", "meta"],
};

/** At most this much of a "✨ Think along" card's state (its questions, answers, proposal) is kept. */
const ASSIST_STATE_MAX = 20000;

/**
 * A widget block's attributes as they may be kept: its code whole (as long as the sandbox allows — longer than other
 * attributes), only libraries Zeff has, what it asks to write to as ids, its state as JSON. null: no widget.
 */
/** What a code cell takes in: a list of names (a JSON text, or the list itself); at most 20, each up to 120 characters. */
export function codeInputs(raw: unknown): string[] {
  let v: unknown = raw;
  if (typeof v === "string") {
    try {
      v = v.trim() ? (JSON.parse(v) as unknown) : [];
    } catch {
      v = [];
    }
  }
  return (Array.isArray(v) ? v : []).map((x) => (typeof x === "string" ? x.trim().slice(0, 120) : "")).filter(Boolean).slice(0, 20);
}

/** A code cell's attributes as they may be kept: a language name, its code whole, its outputs as JSON (not past the size a page can carry), its run number. */
export function codeCellAttrs(raw: Record<string, unknown>): Record<string, unknown> {
  const language = /^[a-z][\w-]{0,19}$/i.test(String(raw.language ?? "")) ? String(raw.language).toLowerCase() : "python";
  const source = typeof raw.source === "string" ? raw.source.slice(0, 400_000) : "";
  let outputs = typeof raw.outputs === "string" ? raw.outputs : "";
  try {
    if (outputs && (outputs.length > 1_500_000 || !Array.isArray(JSON.parse(outputs)))) outputs = "";
  } catch {
    outputs = "";
  }
  // Its output (named: other blocks read it by that name), what it takes in (names of tables, results, other cells), its last return value.
  const name = typeof raw.name === "string" ? raw.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  let result = typeof raw.result === "string" ? raw.result : "";
  try {
    if (result && (result.length > 1_500_000 || JSON.parse(result) === undefined)) result = "";
  } catch {
    result = "";
  }
  return { language, source, outputs, count: Math.max(0, Math.min(1_000_000, Math.floor(Number(raw.count)) || 0)), name, inputs: JSON.stringify(codeInputs(raw.inputs)), result };
}

function appAttrs(raw: Record<string, unknown>): Record<string, unknown> | null {
  const html = typeof raw.html === "string" ? raw.html : "";
  if (html.length > MAX_WIDGET_HTML) return null;
  let state = typeof raw.state === "string" ? raw.state : "";
  try {
    if (state && JSON.stringify(JSON.parse(state)).length > MAX_STATE) state = "";
  } catch {
    state = "";
  }
  const libs = String(raw.libs ?? "").split(",").map((s) => s.trim()).filter((l) => Object.prototype.hasOwnProperty.call(WIDGET_LIBS, l));
  const w = wantsOf(raw.writes, raw.ai, raw.flows, raw.meta);
  // (wid: the block's own id — its versions are kept by it, widget-versions.ts.)
  const wid = typeof raw.wid === "string" && /^[a-z0-9]{8,24}$/.test(raw.wid) ? raw.wid : "";
  return { title: String(raw.title ?? "").trim().slice(0, 80), prompt: String(raw.prompt ?? "").slice(0, 4000), html, libs: [...new Set(libs)].join(","), writes: w.writes.join(","), ai: !!w.ai, flows: (w.flows ?? []).join(","), meta: (w.meta ?? []).join(","), wid, state };
}

/** A widget block from its Markdown: the head's JSON (title, prompt, libs, writes, ai) and its code. */
function appNode(head: string, code: string): DocNode | null {
  let a: Record<string, unknown> = {};
  try {
    a = head ? (JSON.parse(head) as Record<string, unknown>) : {};
  } catch {
    a = {};
  }
  if (!a || typeof a !== "object" || Array.isArray(a)) a = {};
  const attrs = appAttrs({ ...a, libs: Array.isArray(a.libs) ? a.libs.join(",") : a.libs, html: code.replace(/^ :::$/gm, ":::"), state: a.state === undefined ? "" : JSON.stringify(a.state) });
  return attrs ? { type: "zeffApp", attrs } : null;
}

/** A widget block as Markdown: `:::app {…}`, its code, `:::` (a line of its code that is just ":::" gets a space). */
function appMarkdown(attrs: Record<string, unknown>): string {
  const libs = String(attrs.libs ?? "").split(",").filter(Boolean);
  const w = wantsOf(attrs.writes, attrs.ai, attrs.flows);
  let state: unknown;
  try {
    state = attrs.state ? JSON.parse(String(attrs.state)) : undefined;
  } catch {
    state = undefined;
  }
  const head = { ...(attrs.title ? { title: String(attrs.title) } : {}), ...(attrs.prompt ? { prompt: String(attrs.prompt).replace(/\n/g, " ") } : {}), ...(libs.length ? { libs } : {}), ...(w.writes.length ? { writes: w.writes } : {}), ...(w.ai ? { ai: true } : {}), ...(w.flows?.length ? { flows: w.flows } : {}), ...(attrs.wid ? { wid: String(attrs.wid) } : {}), ...(state !== undefined && state !== null ? { state } : {}) };
  return `:::app ${JSON.stringify(head)}\n${String(attrs.html ?? "").replace(/^:::$/gm, " :::")}\n:::`;
}

/** The modules a page can hold as a block (what Zeff knows about a ticket — of its row, or the key given). */
export const BLOCK_MODULES = ["briefing", "todos", "questions", "actions", "flags", "context", "chat", "properties", "subtasks", "suggested", "page", "timeline", "know"] as const;
/** The blocks about a row itself (its properties, subtasks, suggested actions, its own page) — in its detail view, or on its page. */
export const ROW_MODULES = ["properties", "source", "subtasks", "suggested", "page", "timeline", "know"] as const;
const MARKS: Record<string, string[]> = { bold: [], italic: [], strike: [], underline: [], code: [], highlight: ["color"], link: ["href", "target"] };
const MAX_NODES = 40000;
const MAX_DEPTH = 40;

/** A link a page may hold: web, mail, phone, or inside Zeff — never javascript: or data:. */
export const safeHref = (h: unknown): string | null => {
  const s = String(h ?? "").trim();
  return /^(https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i.test(s) ? s : null;
};
/** A picture a page may show: uploaded to the workspace, or on the web. */
export const safeImageSrc = (h: unknown): string | null => {
  const s = String(h ?? "").trim();
  return /^(https?:\/\/|\/api\/workspace\/files\/)/i.test(s) ? s : null;
};

/** The document with only what the editor can make: known blocks, marks and attributes, safe links and pictures, bounded in size. */
export function sanitizeDoc(input: unknown): Doc {
  let count = 0;
  const clean = (n: unknown, depth: number): DocNode | null => {
    if (!n || typeof n !== "object" || depth > MAX_DEPTH || ++count > MAX_NODES) return null;
    const o = n as DocNode;
    // An old data block (a page from before, a version): the widget or database view that replaced it (legacy-blocks.ts).
    if (LEGACY_DATA_BLOCKS.has(o.type)) {
      const made = legacyDataBlock(o.type, o.attrs ?? {});
      return made ? clean(made, depth) : null;
    }
    const allowed = NODE_ATTRS[o.type];
    if (!allowed) return null;
    const out: DocNode = { type: o.type };
    if (allowed.length && o.attrs && typeof o.attrs === "object") {
      const attrs: Record<string, unknown> = {};
      for (const k of allowed) {
        const v = (o.attrs as Record<string, unknown>)[k];
        if (v === undefined) continue;
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null || (Array.isArray(v) && v.every((x) => typeof x === "number"))) attrs[k] = typeof v === "string" ? v.slice(0, 2000) : v;
      }
      if (o.type === "image") {
        const src = safeImageSrc(attrs.src);
        if (!src) return null;
        attrs.src = src;
      }
      if (o.type === "zeffRef") {
        const href = attrs.href === undefined ? "" : safeHref(attrs.href);
        if (href === null) delete attrs.href;
      }
      if (o.type === "zeffBlock") {
        const name = String(attrs.block ?? "").trim().toLowerCase();
        attrs.block = /^[a-z][a-z0-9_-]{0,39}(\.[a-z0-9_-]{1,40}){0,3}$/.test(name) ? name : "";
        attrs.params = blockParams(attrs.params);
      }
      if (o.type === "zeffModule") {
        if (!(BLOCK_MODULES as readonly unknown[]).includes(attrs.module)) return null;
        attrs.key = String(attrs.key ?? "").trim().toUpperCase().slice(0, 40);
      }
      if (o.type === "codeCell") {
        out.attrs = codeCellAttrs((o.attrs ?? {}) as Record<string, unknown>);
        return out;
      }
      if (o.type === "zeffApp") {
        // Its code and state whole (longer than other attributes): from the node as given, checked in appAttrs.
        const made = appAttrs(o.attrs as Record<string, unknown>);
        if (!made) return null;
        out.attrs = made;
        return out;
      }
      if (o.type === "zeffForm") {
        // A form page it shows (`formId`); else none yet (the block offers to make one).
        const formId = Math.floor(Number(attrs.formId));
        out.attrs = formId > 0 ? { formId } : { formId: null };
        return out;
      }
      if (o.type === "zeffIf") {
        if (!["contains", "not_contains", "is", "is_not", "empty", "not_empty"].includes(String(attrs.op))) attrs.op = "is";
        attrs.field = String(attrs.field ?? "").slice(0, 120);
        attrs.value = String(attrs.value ?? "").slice(0, 200);
      }
      if (o.type === "zeffWidget") {
        const widget = String(attrs.widget ?? "").trim().slice(0, 80);
        if (!widget) return null;
        attrs.widget = widget;
        let config = "{}";
        try {
          const parsed = JSON.parse(String(attrs.config ?? "{}")) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) config = JSON.stringify(parsed).slice(0, 1000);
        } catch {
          // not JSON: no settings
        }
        attrs.config = config;
        attrs.title = String(attrs.title ?? "").trim().slice(0, 80);
      }
      if (o.type === "assistCard") {
        // Its state whole (longer than other attributes), as long as it is a JSON object; else the card is dropped.
        const raw = String((o.attrs as Record<string, unknown>).state ?? "");
        try {
          const v = JSON.parse(raw) as unknown;
          if (raw.length > ASSIST_STATE_MAX || !v || typeof v !== "object" || Array.isArray(v)) return null;
        } catch {
          return null;
        }
        attrs.state = raw;
        attrs.id = /^[\w-]{1,24}$/.test(String(attrs.id ?? "")) ? String(attrs.id) : "";
      }
      if (o.type === "zeffRelated") {
        const id = Math.floor(Number(attrs.dbId));
        if (!(id > 0)) return null;
        attrs.dbId = id;
      }
      if (o.type === "zeffTabs") attrs.active = Math.max(0, Math.min(40, Math.floor(Number(attrs.active)) || 0));
      if (o.type === "zeffTab") attrs.title = String(attrs.title ?? "").trim().slice(0, 60) || "Tab";
      if (o.type === "tablePipe") {
        // Its steps whole (longer than other attributes), only known steps kept.
        attrs.steps = stepsToText(stepsFromText((o.attrs as Record<string, unknown>).steps));
        attrs.name = String(attrs.name ?? "").trim().slice(0, 80);
        attrs.from = String(attrs.from ?? "").trim().slice(0, 120);
        attrs.desc = String(attrs.desc ?? "").trim().slice(0, 400);
        attrs.collapsed = attrs.collapsed === true;
      }
      if (o.type === "pipeResult") {
        attrs.of = String(attrs.of ?? "").trim().slice(0, 120);
        attrs.title = String(attrs.title ?? "").trim().slice(0, 120);
      }
      if (o.type === "zeffTimeline") {
        attrs.limit = Math.max(1, Math.min(100, Math.floor(Number(attrs.limit)) || 20));
        attrs.ref = String(attrs.ref ?? "").trim().slice(0, 200);
      }
      if (o.type === "zeffActivity") attrs.limit = Math.max(1, Math.min(100, Math.floor(Number(attrs.limit)) || 12));
      if (o.type === "zeffButton") {
        if (!["set", "trash", "refresh"].includes(String(attrs.action))) attrs.action = "set";
        attrs.label = String(attrs.label ?? "").slice(0, 80);
      }
      if (o.type === "flexBox") {
        attrs.dir = attrs.dir === "col" ? "col" : "row";
        attrs.gap = attrs.gap === "sm" || attrs.gap === "lg" ? attrs.gap : "md";
        if (attrs.wrap !== true) delete attrs.wrap;
        const span = Math.round(Number(attrs.span));
        if (Number.isFinite(span) && span > 0) attrs.span = Math.min(4, span);
        else delete attrs.span;
      }
      if (o.type === "heading") attrs.level = Math.min(3, Math.max(1, Number(attrs.level) || 1));
      if (o.type === "taskList") {
        const id = String(attrs.listId ?? "");
        if (/^[\w-]{1,24}$/.test(id)) attrs.listId = id;
        else delete attrs.listId;
        const title = String(attrs.title ?? "").trim().slice(0, 120);
        if (title) attrs.title = title;
        else delete attrs.title;
        // (true: its items are todos; false: switched off — kept, a note of the Agenda would have them on; else: as the page says.)
        if (attrs.engine !== true && attrs.engine !== false) delete attrs.engine;
      }
      if (o.type === "taskItem") {
        const id = String(attrs.itemId ?? "");
        if (/^[\w-]{1,24}$/.test(id)) attrs.itemId = id;
        else delete attrs.itemId;
        attrs.checked = attrs.checked === true;
        const due = String(attrs.due ?? "");
        if (/^\d{4}-\d{2}-\d{2}$/.test(due)) attrs.due = due;
        else delete attrs.due;
      }
      if (o.type === "todoListEmbed") {
        const id = Math.floor(Number(attrs.pageId));
        const list = String(attrs.listId ?? "");
        if (!(id > 0) || !/^[\w-]{1,24}$/.test(list)) return null;
        attrs.pageId = id;
        attrs.listId = list;
      }
      if (o.type === "pageEmbed") {
        const id = Math.floor(Number(attrs.pageId));
        if (!(id > 0)) return null;
        attrs.pageId = id;
        attrs.title = String(attrs.title ?? "").slice(0, 300);
      }
      if (Object.keys(attrs).length) out.attrs = attrs;
    }
    if (o.type === "text") {
      if (typeof o.text !== "string" || !o.text) return null;
      out.text = o.text.slice(0, 100000);
      const marks: Mark[] = [];
      for (const m of Array.isArray(o.marks) ? o.marks : []) {
        const keys = MARKS[m?.type];
        if (!keys) continue;
        const mark: Mark = { type: m.type };
        if (m.type === "link") {
          const href = safeHref(m.attrs?.href);
          if (!href) continue;
          mark.attrs = { href };
        } else if (keys.length && m.attrs) {
          const a: Record<string, unknown> = {};
          for (const k of keys) if (typeof m.attrs[k] === "string") a[k] = String(m.attrs[k]).slice(0, 100);
          if (Object.keys(a).length) mark.attrs = a;
        }
        marks.push(mark);
      }
      if (marks.length) out.marks = marks;
      return out;
    }
    if (Array.isArray(o.content)) {
      const kids = o.content.map((c) => clean(c, depth + 1)).filter((c): c is DocNode => !!c);
      if (kids.length) out.content = kids;
    }
    return out;
  };
  const d = clean(input, 0);
  if (!d || d.type !== "doc" || !d.content?.length) return emptyDoc();
  return d as Doc;
}

/** A line of a card's preview (a note in the gallery): a line of text, or a checklist item with its place among them. */
export type PreviewLine = { kind: "text"; text: string } | { kind: "task"; text: string; checked: boolean; index: number };

/** A page as a card shows it, as Keep does a note: its lines of text and its checklist items (to tick in place) — at most `max`. */
export function previewLines(doc: DocNode | null | undefined, max = 12): PreviewLine[] {
  const out: PreviewLine[] = [];
  let task = 0;
  const walk = (nodes: DocNode[]) => {
    for (const n of nodes) {
      if (out.length >= max) return;
      if (n.type === "taskList") {
        for (const item of n.content ?? []) {
          const text = docText(item).trim();
          if (out.length < max) out.push({ kind: "task", text, checked: !!item.attrs?.checked, index: task });
          task++;
        }
      } else if (n.type === "bulletList" || n.type === "orderedList") {
        for (const item of n.content ?? []) if (out.length < max) out.push({ kind: "text", text: `• ${docText(item).trim()}` });
      } else if (n.type === "aiBlock" || n.type === "zeffApp" || n.type === "zeffModule" || n.type === "rowView" || n.type === "databaseView" || n.type === "pageEmbed" || n.type === "todoListEmbed" || n.type === "image") {
        continue;
      } else if (n.type === "details" || n.type === "blockquote" || n.type === "callout") {
        walk(n.content ?? []);
      } else {
        const text = docText(n).trim();
        if (text) out.push({ kind: "text", text });
      }
    }
  };
  walk(doc?.content ?? []);
  return out;
}

/** The page with its `index`-th checklist item ticked or not (no such item: as it was). */
export function toggleTask(doc: Doc, index: number, checked: boolean): Doc {
  let task = 0;
  const walk = (n: DocNode): DocNode => {
    if (n.type === "taskItem") return task++ === index ? { ...n, attrs: { ...n.attrs, checked } } : n;
    return n.content ? { ...n, content: n.content.map(walk) } : n;
  };
  return walk(doc) as Doc;
}

/** A page block's parameters as they are kept: a JSON object of texts (at most 30, each up to 1000 characters); anything else: {}. */
export function blockParams(raw: unknown): string {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return "{}";
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return "{}";
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 30)) if (/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(k) && (typeof x === "string" || typeof x === "number" || typeof x === "boolean")) out[k] = String(x).slice(0, 1000);
  return JSON.stringify(out);
}
