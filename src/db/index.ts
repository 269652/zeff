/** Moved to the kernel (docs/kernel-and-os.md, phase 2): src/kernel/storage/db.ts — this path re-exports it, for the code that imports it here. */
// (The Workspace's tables, registered with the kernel's database by plugins/workspace/ddl.ts: whatever opens the database through this
// path has them, as before the move.)
import "@/plugins/workspace/ddl";
// By name, not `export *`: an ES module importing this through tsx (an integration with "type": "module", `node -e` with
// --input-type=module) sees only the names it can find in the compiled file — not a star re-export — and its
// `import { getDb } from "@/db"` failed ("does not provide an export named 'getDb'").
export {
  cachedStatement,
  cachedQuery,
  closeAccountDb,
  dataDir,
  emptyDatabase,
  exportDatabase,
  getDb,
  getSqlite,
  prepareSqlite,
  registerTables,
  schema,
  setAsideAccountDb,
} from "@/kernel/storage/db";
export type { Db } from "@/kernel/storage/db";
