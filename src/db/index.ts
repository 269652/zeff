/** Moved to the kernel (docs/kernel-and-os.md, phase 2): src/kernel/storage/db.ts — this path re-exports it, for the code that imports it here. */
// (The Workspace's tables, registered with the kernel's database by plugins/workspace/ddl.ts: whatever opens the database through this
// path has them, as before the move.)
import "@/plugins/workspace/ddl";
export * from "@/kernel/storage/db";
