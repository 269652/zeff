import "./sync-job"; // (its sync job: lib/plugin-kit/sync-jobs.ts)
import "./flow-actions"; // (the generic flow actions the Documents plugin (documents-ext) builds on: files.*, todos.*, knowledge.* …)
import { scheduledTasks } from "@/lib/plugin-kit/scheduled-tasks";

// The local document folders by the clock: read when a file is added or changed (watched), and every hour all of them; then the readers of new documents.
scheduledTasks.contribute("documents", [{ id: "document folders", run: async () => (await import("./watch")).keepFoldersRead() }]);
