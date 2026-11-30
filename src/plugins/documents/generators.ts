import { getSqlite } from "@/db";
import { extensionPoint } from "@/lib/plugin-kit/extension-point";

/**
 * Documents a plugin can make on request — the debts overview as a PDF (Finances), say. A todo's guided steps (todos/workflow.ts) match what
 * it needs against them ("a list of my debts" → the debts overview) and make it with one click; what is made goes into the documents and
 * onto the todo. Each says what it contains, in words the AI can match. Server only.
 */
export type DocGenerator = {
  /** Unique within its plugin ("debts-overview"). */
  id: string;
  /** Its name, in the user's language ("Debts overview (PDF)"). */
  label: () => string;
  /** What it contains — for matching it to what is needed ("all debts with creditor, open amount, instalment …"). */
  describe: () => string;
  /** Whether it can be made now (its data there). */
  available?: () => boolean;
  /** The document — a file made now, or documents already kept that are it (the payslips a sync brought: `existing`, newest first). */
  generate: () => Promise<{ name: string; mime: string; data: Buffer } | { existing: number[] }>;
  /** What should be done before it is made (its data not up to date yet): lines to show — none: go ahead. */
  blockers?: () => string[];
};

export const docGeneratorsPoint = extensionPoint<DocGenerator[]>("documents.generators");

const keyOf = (plugin: string, id: string) => `${plugin}.${id}`;

/** The documents that can be made now: their ids ("finances.debts-overview"), names and what they contain. */
export function listGenerators(): { id: string; label: string; describe: string }[] {
  return docGeneratorsPoint.list().flatMap(({ plugin, impl }) =>
    impl.flatMap((g) => {
      try {
        return g.available && !g.available() ? [] : [{ id: keyOf(plugin, g.id), label: g.label(), describe: g.describe() }];
      } catch (e) {
        console.error(`[documents] generator ${keyOf(plugin, g.id)} failed`, e);
        return [];
      }
    }),
  );
}

/** The newest documents a source stored (a sync's documents.add — document_origins), newest first. */
export function docsFromSource(source: string, n: number): number[] {
  try {
    return (getSqlite().prepare("select o.doc_id id from document_origins o join documents d on d.id = o.doc_id where o.source = ? order by o.at desc, o.doc_id desc limit ?").all(source, n) as { id: number }[]).map((r) => r.id);
  } catch {
    return [];
  }
}

/** What a generator says should be done before it is made (none: go ahead). */
export function generatorBlockers(id: string): string[] {
  for (const { plugin, impl } of docGeneratorsPoint.list())
    for (const g of impl)
      if (keyOf(plugin, g.id) === id) {
        try {
          return g.blockers?.() ?? [];
        } catch {
          return [];
        }
      }
  return [];
}

/** One made: into the documents (the same file again: the same document) — the documents it is, with their names (the first: the main one). */
export async function runGenerator(id: string): Promise<{ docId: number; name: string }[]> {
  for (const { plugin, impl } of docGeneratorsPoint.list())
    for (const g of impl)
      if (keyOf(plugin, g.id) === id) {
        const out = await g.generate();
        const { addDocument, getDocument } = await import("./store");
        if ("existing" in out) {
          const docs = out.existing.flatMap((d) => {
            const v = getDocument(d);
            return v ? [{ docId: v.id, name: v.name }] : [];
          });
          if (!docs.length) throw new Error("Nothing there yet to take — the sync hasn't brought any.");
          return docs;
        }
        const { doc } = addDocument(out.name, out.data, out.mime);
        return [{ docId: doc.id, name: doc.name }];
      }
  throw new Error(`No document generator “${id}”.`);
}
