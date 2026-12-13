/**
 * The OS (docs/kernel-and-os.md): policy and flexibility above the kernel — rights, the app runtime, AI, and the repair shell. What is
 * new lives here (whose a problem is, the plugins' probes, repairs on trial, flows waiting for permissions, what the 🔔 shows, what runs
 * by the clock); the rest is re-exported from where it still is (src/plugins/workspace) and moves here later. It uses the kernel and the
 * Workspace's runtime (@/plugins/workspace/…), no other plugin (tests/layers.test.ts). Server only.
 */

export { ownerLine, ownerOf } from "./owners";
export { allProbes, probeOverview, probeRef, probeStates, runDueProbes, runProbe, type Probe, type ProbeState } from "./probes";
export { autoFixOn, autoFixRound, keepRepair, mayAutoFix, onTrial, repairsOnTrial, rollBackRepair, setAutoFix, AUTO_KINDS, KEEP_AFTER_DAYS, MAX_PER_DAY } from "./auto-fix";
export { flowsAwaitingPermissions, grantAllAsked, type FlowAsking } from "./flow-permissions";
export { osAttention } from "./notifications";
export { startSyncScheduler } from "./scheduler";
// The one rights gate: who may do an action (each action says whether a view may).
export { may, viewActions, viewMay, whyNot, type Caller } from "./rights";
// (The app runtime in one place — plugins, packages, versions and undo, lambdas, flows, blocks, widgets, the manifest's slots — is
// ./apps: loaded when needed, it pulls in the whole runtime.)
// Rights a flow holds and asks for, undo and trial — still the Workspace's.
export { grantRequested, stillAsked } from "@/plugins/workspace/flows/needs";
export { releaseUndo, undo, undoable } from "@/plugins/workspace/undo";
