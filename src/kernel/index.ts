/**
 * The kernel (docs/kernel-and-os.md): small, fast, and it knows no feature — storage, events, the clock, sandboxes, connections,
 * secrets, the problem sink and the computer it runs on. Since phase 2 its code lives here; the old paths (src/db, src/lib/prefs.ts,
 * src/lib/problems, …) re-export it for the code that imports it there. What is here imports nothing from src/os or a plugin
 * (tests/layers.test.ts), and mods don't hook it (scripts/mods/analyze.cjs). Server only.
 */

// Storage: the account's database (and the tables a layer above registers), the accounts, prefs.
export { dataDir, getDb, getSqlite, registerTables, type Db } from "./storage/db";
export { accountsInstalled, activeAccountId, currentAccountId, listAccounts, reloadAccounts, withAccount } from "./storage/accounts";
export { getPref, setPref } from "./storage/prefs";
// Events: one bus for what changed.
export { emitChange, onChange, type ChangeTopic } from "./events";
// Secrets: kept per account, sealed with a key beside the data; a view never gets one back.
export { deleteSecret, getSecret, setSecret } from "./secrets";
export { seal, unseal } from "./seal";
// The clock: work that comes again and again — the OS says when (os/scheduler.ts), the plugins what.
export { clockAccounts, every } from "./clock";
// Sandboxes: a script in QuickJS, with its limits.
export { runScript, type ScriptResult } from "./sandbox/quickjs";
// Connections: MCP over stdio, the automation Chrome, git, a program run to its end.
export { resultToPayload, runStdioSession, type McpStdioConfig } from "./connections/mcp-stdio";
export { automationCdp, automationEnv, automationUp, cdpUp } from "./connections/chrome";
export { gitAvailable, gitText } from "./connections/git";
export { runCapture, type Captured } from "./connections/exec";
// The problem sink: what went wrong, with whose it is; an outside answer in a new shape (drift), redacted.
export { noteDrift, partWentWell, recordProblem, redact, type ProblemInput, type ProblemKind, type ProblemOwner } from "./problems";
// Safe mode: what was built doesn't start by itself.
export { safeMode } from "./safe-mode";
// The computer: kept awake while communications mode is on.
export { commsMode, setCommsMode } from "./keep-awake";
