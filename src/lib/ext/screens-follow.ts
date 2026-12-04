import fs from "node:fs";
import path from "node:path";
import { listAccounts, withAccount } from "@/db/accounts";
import { getSqlite } from "@/db";
import { parseManifest } from "./manifest";

/**
 * A plugin's screens (contributes.appViews) are copied into the database views made of them — so an update of the plugin has to bring
 * those copies along, else it never reaches a screen already there. After an update: a view that still is the screen as it was before,
 * becomes the new one. One changed since (by you or the assistant) stays as it is. In every account (the plugins are shared by them).
 * Server only.
 */

const same = (s: string) => s.replace(/\r\n?/g, "\n").trim();

/** The plugin's screens as its folder has them, by their id (no plugin there yet: none). */
export function screensIn(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const parsed = parseManifest(fs.readFileSync(path.join(/*turbopackIgnore: true*/ dir, "zeff-plugin.json"), "utf8"));
    if (!parsed.ok) return out;
    for (const a of parsed.manifest.contributes.appViews ?? []) {
      const file = path.resolve(/*turbopackIgnore: true*/ dir, a.template);
      if (file.startsWith(path.resolve(/*turbopackIgnore: true*/ dir) + path.sep) && fs.existsSync(file)) out.set(a.id, fs.readFileSync(file, "utf8"));
    }
  } catch {
    // no manifest: nothing installed before
  }
  return out;
}

/** The unchanged copies of the screens that differ now, made the new ones: how many views followed. */
export async function followScreens(before: Map<string, string>, after: Map<string, string>): Promise<number> {
  const next = new Map<string, string>();
  for (const [id, old] of before) {
    const now = after.get(id);
    if (now !== undefined && same(now) !== same(old)) next.set(same(old), now);
  }
  if (!next.size) return 0;
  const { getDatabase, updateSchema } = await import("@/plugins/workspace/store");
  let followed = 0;
  for (const account of listAccounts()) {
    withAccount(account.id, () => {
      try {
        const rows = getSqlite().prepare("select id from ws_pages where kind = 'database' and archived_at is null and schema like '%\"template\"%'").all() as { id: number }[];
        for (const { id } of rows) {
          const d = getDatabase(id);
          if (!d) continue;
          let changed = 0;
          const views = d.schema.views.map((v) => {
            const to = v.type === "app" && v.app === "template" && v.template ? next.get(same(v.template)) : undefined;
            if (to === undefined) return v;
            changed++;
            return { ...v, template: to };
          });
          if (!changed) continue;
          updateSchema(id, { ...d.schema, views });
          followed += changed;
        }
      } catch (e) {
        // (one account without a Workspace, or one database that can't be saved: the others still follow)
        console.error(`[plugins] screens didn't follow in account ${account.id}`, e);
      }
    });
  }
  return followed;
}
