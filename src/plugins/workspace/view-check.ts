import { listBlocks } from "./block-store";
import type { DbSchema } from "./model";
import { getDatabase, rowsOf } from "./store";
import { renderView, type TplError } from "./view-template";

/**
 * A view's template drawn on its database's rows before it is kept, or as a package's own check — what is wrong with it (`errors`:
 * a tag that doesn't exist, a property or filter there is none of — it isn't saved) and what is drawn but not as written
 * (`warnings`: an attribute its tag doesn't take — saved, and said). What a <data> would load isn't there: a view must hold
 * together while its data loads anyway. `schema`: the database's as it is about to be (properties just added). Server only.
 */
export function checkViewTemplate(dbId: number, template: string, schema?: DbSchema): { errors: TplError[]; warnings: TplError[] } {
  const d = getDatabase(dbId);
  if (!d) return { errors: [{ line: 0, message: `There is no database ${dbId}.` }], warnings: [] };
  const s = schema ?? d.schema;
  const rows = rowsOf(dbId)?.rows ?? [];
  const r = renderView(template, { rows, props: s.properties, titleName: s.titleName, state: {}, app: {}, data: {}, db: { id: d.page.id, title: d.page.title } }, { blocks: listBlocks() });
  return { errors: r.errors, warnings: r.warnings };
}

/** Errors or warnings as one line each ("line 3: …"), the first `max`. */
export const troubleLines = (list: TplError[], max = 12): string[] => list.slice(0, max).map((e) => (e.line ? `line ${e.line}: ${e.message}` : e.message));
