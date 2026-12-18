/**
 * The app runtime in one place (docs/kernel-and-os.md, phase 4): what runs the plugins — the apps composed from the kit. One door for the
 * OS (and for what moves here later) instead of a dozen paths: the code still lives where it grew (src/lib/ext, src/plugins/workspace,
 * src/lib/setup, src/lib/today) and is re-exported here, as the kernel's old paths re-export the kernel. Loaded when it is needed
 * (`await import("@/os/apps")`): it pulls in the whole runtime. Server only.
 */

// Plugins and their manifests: which are there, on, and what they contribute.
export { allPlugins, describePlugin, enabledPlugins, getPlugin, grantedPermissions, isEnabled, scanPlugins, setEnabled } from "@/lib/ext/registry";
export { manifestSchema, parseManifest } from "@/lib/ext/manifest";

// Packages: installed, updated, rolled back; save points and their history.
export { exportPackage, installPackage, listPackages } from "@/plugins/workspace/packages";
export { appHistory, installTracked, packageStatus, restoreSavePoint, rollbackTracked, savePointAsNew, snapshotPackage, updateTracked } from "@/plugins/workspace/package-life";

// Versions, undo and trial: a part's versions (blocks, flows, lambdas), the undo journal.
export { keepPartVersion, partVersion, partVersions } from "@/plugins/workspace/part-versions";
export { holdUndo, releaseUndo, undo, undoable, undoEntries, undoOpen, undoPreview } from "@/plugins/workspace/undo";

// Lambdas: stored and built in, run in the sandbox.
export { builtinLambdas, getLambda, listLambdas, saveLambda } from "@/plugins/workspace/lambdas/store";
export { invokeLambda, runLambda } from "@/plugins/workspace/lambdas/run";

// Flows: their actions (each says who may call it — src/os/rights.ts) and runs.
export { flowAction, flowActions, runAction } from "@/plugins/workspace/flows/actions";
export { fireFlowEvent, runFlow } from "@/plugins/workspace/flows/engine";
export { checkHolds, doViewAction, holds, valueAt } from "@/plugins/workspace/flows/view-actions";

// Blocks and widgets: views in the view language.
export { getBlock, listBlocks, saveBlock } from "@/plugins/workspace/block-store";
export { widgetAct, widgetById, widgetCatalog, widgetData } from "@/plugins/workspace/widgets";

// The manifest's slots the OS runs: setup steps, Today cards (probes: ./probes).
export { allSetupSteps, guidedSteps, startSteps, stepDone, stepNext } from "@/lib/setup/steps";
export { shownTodayCards } from "@/lib/today/cards";
