import type { BenchResult, Fault } from "./bench";

/**
 * The repairer improving itself (docs/rsi.md, "The improver improves itself"): its prompt ("problem-fix") and a variant of it repair the
 * same planted faults (bench.ts); the scores are compared outside the AI. A variant that does better becomes a proposal to change the
 * prompt — applied only by a person under Review, undoable like any proposal. Nothing is changed here. Run it in an account of its own:
 * the faults are planted there. Server only.
 */

export type Comparison = { current: BenchResult; variant: BenchResult; better: boolean; proposal?: number };

export async function compareRepairPrompts(o: { account: string; variant: string; why?: string; ask?: Parameters<typeof import("./repair").startProblemFix>[2]; faults?: Fault[]; propose?: boolean }): Promise<Comparison> {
  const { runBench, better } = await import("./bench");
  const { promptText } = await import("@/lib/prompts");
  const { FIX_INSTRUCTIONS } = await import("./repair");
  // (the current prompt as it is in force — yours if you changed it — its placeholders left for the repair to fill)
  const currentText = promptText("problem-fix", FIX_INSTRUCTIONS);
  const tag = Date.now().toString(36);
  const current = await runBench({ account: o.account, ask: o.ask, faults: o.faults, instructions: currentText, tag: `${tag}c` });
  const variant = await runBench({ account: o.account, ask: o.ask, faults: o.faults, instructions: o.variant, tag: `${tag}v` });
  const won = better(variant.score, current.score);
  if (!won || o.propose === false) return { current, variant, better: won };
  const { proposePromptChange } = await import("@/plugins/workspace/change-proposals");
  const s = (b: BenchResult) => `${b.score.repaired}/${b.score.faults} repaired, ${b.score.regressed} regressed, ${b.score.flagged} flagged, ${b.score.tries} tries`;
  const r = await proposePromptChange("problem-fix", o.variant, `${o.why ? `${o.why} — ` : ""}on the repair benchmark the variant did better: ${s(variant)} (now: ${s(current)}).`);
  return { current, variant, better: true, proposal: r.id };
}
