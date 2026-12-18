/**
 * The RSI layer (Recursive Self Improvement, docs/rsi.md): a superset of the OS — everything of @/os, and above it what makes Zeff
 * better by itself, for every app, plugin, flow, view and button that runs on it:
 *
 *   attempt / makeItWork   if (doesntWork) makeItWork(): tried again, the fallback, then a problem the repair takes up
 *   improve / offers / act what is going on with a part and what can be done about it, each within its safety
 *   compile / evaluate     the RSI language: "when flow:* fails 3 times => repair" — compiler and interpreter
 *   situations             what is going on: problems, uses, the trail (routines, back and forth, undone, retried)
 *   repairs, probes, offers, owners, tools to switch on, auto-fix — the self-improvement that was the OS's before
 *
 * The kernel and the OS never import it (tests/layers.test.ts); they only signal (src/kernel/signals.ts). It changes only what is
 * built in Zeff's language — never Zeff's own code, never undo, versions or safe mode — and never writes to the outside by itself.
 * Server only.
 */

export * from "@/os";

export { attempt, makeItWork, type AttemptOptions } from "./attempt";
export { act, improve, offers, startImprovement, viewOf, IMPROVE_INSTRUCTIONS, RSI_SOURCE, type OfferView } from "./engine";
export { compile, evaluate, holds, offGoals, subjectMatches, IMPROVE_BY, INTENTS, SAFETY, SITUATIONS, type Compiled, type CompileError, type Goal, type Intent, type IntentName, type Offer, type Rule, type Safety, type Situation, type SituationKind } from "./language";
export { DEFAULT_RULES, ownRules, rulesInForce, saveOwnRules } from "./rules";
export { fromProblems, fromTotals, fromTrail, situations } from "./situations";
export { patterns, sittings, TRAIL, type Patterns, type TrailEvent } from "./trail";
export { FIX_INSTRUCTIONS, lookFor, problemBlock, startProblemFix } from "./repair";
export { autoFixOn, autoFixRound, keepRepair, mayAutoFix, onTrial, repairsOnTrial, rollBackRepair, setAutoFix, AUTO_KINDS, KEEP_AFTER_DAYS, MAX_PER_DAY } from "./auto-fix";
export { allProbes, probeOverview, probeRef, probeStates, runDueProbes, runProbe, type Probe, type ProbeState } from "./probes";
export { ownerLine, ownerOf } from "./owners";
export { askToSwitchOn, toolsToSwitchOn } from "./tools-to-switch-on";
export { noteToolFailures, pluginToolUses } from "./tool-failures";
export { rsiAttention } from "./attention";
export { isStrict, lastReport, missingTests, partsFromFiles, testReport, reportText, type Report } from "./coverage";
export { adoptPluginTests, dependentParts, guardedChange, noteHeldUpdate, type ChangeKind, type ChangeResult } from "./change";
