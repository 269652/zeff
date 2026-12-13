/**
 * The kernel (docs/kernel-and-os.md): small, fast, and it knows no feature — storage, events, the clock, secrets, the problem sink and
 * the computer it runs on. Phase 0: a surface of re-exports; the code still lives where it was (src/db, src/lib) and moves here in phase 2,
 * the old paths re-exporting it then. What is here imports nothing from src/os or a plugin (tests/layers.test.ts). Server only.
 */

// Storage: the account's database, the accounts, prefs.
export { getDb, getSqlite } from "@/db";
export { currentAccountId, listAccounts, withAccount } from "@/db/accounts";
export { getPref, setPref } from "@/lib/prefs";
// Events: one bus for what changed.
export { emitChange, onChange, type ChangeTopic } from "@/lib/events";
// Secrets: kept per account; a view never gets one back.
export { deleteSecret, getSecret, setSecret } from "@/lib/secrets/store";
// The clock: the plugins' tasks, once a minute in every account — a failing one is a problem of its plugin.
export { runScheduledTasks, scheduledTasks, type ScheduledTask } from "@/lib/plugin-kit/scheduled-tasks";
// The problem sink: what went wrong, with whose it is; an outside answer in a new shape (drift), redacted.
export { noteDrift, partWentWell, recordProblem, redact, type ProblemInput, type ProblemKind, type ProblemOwner } from "@/lib/problems";
// Safe mode: what was built doesn't start by itself.
export { safeMode } from "@/lib/kernel/safe-mode";
// The computer: kept awake while communications mode is on.
export { commsMode, setCommsMode } from "@/lib/keep-awake";
