import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import { getSqlite } from "@/db";
import { getPref, setPref } from "@/lib/prefs";

/**
 * Plugins that read new documents for their own purpose, after the document review (the briefing's run): Finances compares what a letter
 * says is owed with its debts, say. Each gets every document that is ready and new to it (once), and does what it does — a todo with an
 * action for you, never a change by itself. The Documents plugin knows none of them. Server only.
 */
export type ReviewDoc = { id: number; ref: string; name: string; text: string; createdAt: string };
export type DocReviewer = {
  /** Unique within its plugin ("claims"). */
  id: string;
  /** What its todos say they come from ("Forderungsabgleich") — they are a reading of their own: a document they cite is still gone through by the document review. */
  source: string;
  /** The documents new to it — what it made of them (todos), for the log. */
  review: (docs: ReviewDoc[]) => Promise<number>;
};

export const docReviewersPoint = extensionPoint<DocReviewer[]>("documents.reviewers");

/** The sources of the readers' todos (their todos don't take a document from the document review). */
export const readerSources = (): string[] => docReviewersPoint.list().flatMap(({ impl }) => impl.map((r) => r.source));

/** How far back a reviewer looks the first time (not every document ever kept). */
const FIRST_DAYS = 21;
const BATCH = 12;

/** Every reviewer over the documents new to it (ready, read) — returns how many todos they made. */
export async function runDocumentReviewers(): Promise<number> {
  let made = 0;
  for (const { plugin, impl } of docReviewersPoint.list())
    for (const r of impl) {
      const key = `documents:reviewed:${plugin}.${r.id}`;
      const mark = getPref<{ lastId: number } | null>(key, null);
      const since = new Date(Date.now() - FIRST_DAYS * 86400000).toISOString();
      let docs: { id: number; name: string; text: string | null; created_at: string }[] = [];
      try {
        docs = getSqlite()
          .prepare(`select id, name, text, created_at from documents where status = 'ready' and ${mark ? "id > ?" : "created_at >= ?"} order by id limit ${BATCH}`)
          .all(mark ? mark.lastId : since) as typeof docs;
      } catch {
        return made; // (no documents table: nothing to read)
      }
      if (!docs.length) continue;
      try {
        made += await r.review(docs.map((d) => ({ id: d.id, ref: `doc:${d.id}`, name: d.name, text: d.text ?? "", createdAt: d.created_at })));
        setPref(key, { lastId: Math.max(...docs.map((d) => d.id)) });
      } catch (e) {
        console.error(`[documents] reviewer ${plugin}.${r.id} failed`, e);
      }
    }
  return made;
}
