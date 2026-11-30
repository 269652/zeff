import fs from "node:fs";
import { currentAccountId, withAccount } from "@/db/accounts";
import { emitChange } from "@/lib/events";
import { listFolders, scanFolders } from "./folders";

/**
 * The local folders kept up to date by themselves (the scheduler's minute, per account): a file added or changed in one is read in a moment
 * later (a watcher on the folder, its bursts gathered); and every hour all of them again — a drive that doesn't tell of changes (Google Drive's)
 * is read all the same. Then the readers of new documents (documents/reviewers.ts — Finances' claim check) every few minutes. Server only.
 */

const QUIET_MS = 30_000;
const EVERY_MS = 60 * 60_000;
const READERS_MS = 5 * 60_000;

type Kept = { watchers: Map<string, fs.FSWatcher>; timer: ReturnType<typeof setTimeout> | null; scanning: boolean; readersAt: number };
const kept: Map<string, Kept> = ((globalThis as { __zeffFolderWatch?: Map<string, Kept> }).__zeffFolderWatch ??= new Map());

async function scan(account: string, why: string): Promise<void> {
  const k = kept.get(account);
  if (!k || k.scanning) return;
  k.scanning = true;
  try {
    const r = await withAccount(account, () => scanFolders());
    if (r.added || r.updated || r.missing) {
      console.log(`[documents] ${account}: folders read (${why}) — ${r.added} new, ${r.updated} changed, ${r.missing} gone`);
      withAccount(account, () => emitChange("workspace"));
    }
  } catch (e) {
    console.error(`[documents] ${account}: reading the folders failed`, e);
  } finally {
    k.scanning = false;
  }
}

/** The account's folders watched (and its hourly read done when due) — called each minute in the account's scope. */
export async function keepFoldersRead(): Promise<void> {
  const account = currentAccountId();
  const k = kept.get(account) ?? { watchers: new Map(), timer: null, scanning: false, readersAt: 0 };
  kept.set(account, k);
  const folders = listFolders();
  const paths = new Set(folders.map((f) => f.path));
  // (a folder taken out: its watcher goes)
  for (const [p, w] of k.watchers)
    if (!paths.has(p)) {
      w.close();
      k.watchers.delete(p);
    }
  for (const f of folders) {
    if (k.watchers.has(f.path) || !fs.existsSync(/*turbopackIgnore: true*/ f.path)) continue;
    try {
      const w = fs.watch(/*turbopackIgnore: true*/ f.path, { recursive: true, persistent: false }, () => {
        // (a burst of changes — a copy of many files — is one read, once it has gone quiet)
        if (k.timer) clearTimeout(k.timer);
        k.timer = setTimeout(() => {
          k.timer = null;
          void scan(account, "a file changed");
        }, QUIET_MS);
      });
      w.on("error", () => {
        w.close();
        k.watchers.delete(f.path);
      });
      k.watchers.set(f.path, w);
    } catch {
      // (a folder that can't be watched — a network drive: the hourly read keeps it)
    }
  }
  // Every hour, all of them — whatever the watcher saw or didn't.
  const oldest = folders.reduce((m, f) => Math.min(m, f.lastScanAt ? Date.parse(f.lastScanAt) : 0), Infinity);
  if (folders.length && Date.now() - oldest >= EVERY_MS) await scan(account, "hourly");
  // The readers of new documents (the claim check …): the ones read since, every few minutes — not only with the briefing.
  if (Date.now() - k.readersAt >= READERS_MS) {
    k.readersAt = Date.now();
    try {
      await (await import("./reviewers")).runDocumentReviewers();
    } catch (e) {
      console.error(`[documents] ${account}: the document readers failed`, e);
    }
  }
}
