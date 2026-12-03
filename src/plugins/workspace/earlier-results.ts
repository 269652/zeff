import type { Doc, DocNode } from "./doc";

/**
 * What earlier rounds of a job wrote in "Ergebnis", kept on the job's page — packed: one folded block ("Frühere Ergebnisse"),
 * in it one folded block per round ("Früheres Ergebnis (W-12)"), oldest first. Pages from before have them as loose headings and
 * lists one after the other; those are packed too. Pure: a page in, a page out.
 */

export type EarlierResult = { label: string; blocks: DocNode[] };

const ONE = /^Früheres Ergebnis \((.+)\)$/;
const ALL = /^Frühere Ergebnisse( \(\d+\))?$/;

const textOf = (n: DocNode): string => (n.text ?? "") + (n.content ?? []).map(textOf).join("");
const summaryOf = (n: DocNode) => (n.type === "details" ? textOf(n.content?.find((c) => c.type === "detailsSummary") ?? { type: "text" }).trim() : "");
const bodyOf = (n: DocNode) => n.content?.find((c) => c.type === "detailsContent")?.content ?? [];
const isEmpty = (n: DocNode) => n.type === "paragraph" && !textOf(n).trim() && !(n.content ?? []).some((c) => c.type !== "text");
const looseLabel = (n: DocNode) => (n.type === "heading" && n.attrs?.level === 2 ? (ONE.exec(textOf(n).trim())?.[1] ?? null) : null);

const folded = (summary: string, content: DocNode[]): DocNode => ({
  type: "details",
  attrs: { open: false },
  content: [
    { type: "detailsSummary", content: [{ type: "text", text: summary }] },
    { type: "detailsContent", content: content.length ? content : [{ type: "paragraph" }] },
  ],
});

/** A page taken apart: its own blocks, the earlier results on it (packed or loose), and where among its blocks they stood. */
function split(doc: Doc | null | undefined): { rest: DocNode[]; results: EarlierResult[]; at: number; loose: boolean } {
  const rest: DocNode[] = [];
  const results: EarlierResult[] = [];
  let at = -1;
  let loose = false;
  let open: EarlierResult | null = null;
  const close = () => {
    while (open?.blocks.length && isEmpty(open.blocks[open.blocks.length - 1])) open.blocks.pop();
    open = null;
  };
  const found = () => {
    if (at < 0) at = rest.length;
  };
  for (const block of doc?.content ?? []) {
    if (ALL.test(summaryOf(block))) {
      close();
      found();
      for (const inner of bodyOf(block)) {
        const label = ONE.exec(summaryOf(inner))?.[1];
        if (label) results.push({ label, blocks: bodyOf(inner) });
        // (something written into the folded block by hand stays — with the result before it)
        else if (!isEmpty(inner)) (results[results.length - 1]?.blocks ?? rest).push(inner);
      }
      continue;
    }
    const label = looseLabel(block);
    if (label) {
      close();
      found();
      loose = true;
      open = { label, blocks: [] };
      results.push(open);
      continue;
    }
    // (a loose result runs to the next one: its own headings are of the same level)
    (open ? (open as EarlierResult).blocks : rest).push(block);
  }
  close();
  return { rest, results, at, loose };
}

function join(rest: DocNode[], results: EarlierResult[], at: number): Doc {
  const pack = folded(`Frühere Ergebnisse (${results.length})`, results.map((r) => folded(`Früheres Ergebnis (${r.label})`, r.blocks)));
  const where = at < 0 ? rest.length : at;
  return { type: "doc", content: [...rest.slice(0, where), pack, ...rest.slice(where)] };
}

/** The earlier results on a page, oldest first. */
export const earlierResults = (doc: Doc | null | undefined): EarlierResult[] => split(doc).results;

/** The page with its loose earlier results packed — null when there is nothing to pack. */
export function packEarlierResults(doc: Doc | null | undefined): Doc | null {
  const s = split(doc);
  return s.loose ? join(s.rest, s.results, s.at) : null;
}

/** The page with one more earlier result (loose ones from before packed along). */
export function addEarlierResult(doc: Doc | null | undefined, label: string, blocks: DocNode[]): Doc {
  const s = split(doc);
  return join(s.rest, [...s.results, { label, blocks }], s.at);
}
