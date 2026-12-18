import { getPref, setPref } from "@/lib/prefs";
import { getProblem, listProblems, setProblemStatus, type Problem, type ProblemKind } from "@/lib/problems";
import { ownerOf } from "./owners";

/**
 * Repairs Zeff starts by itself, on trial (docs/kernel-and-os.md, decision 2): every few minutes in each account the clock looks at the
 * problems. A part written in Zeff's language that broke (an app's flow, function, view, widget, a probe that stopped holding, an answer
 * in a new shape) is handed to the assistant — one at a time, a few a day — and what it changes is held (its undo entry), not let go.
 * Then:
 * - the problem comes back, or the probe still doesn't hold: the change is rolled back, and the problem waits for you (no automatic
 *   try again);
 * - it stays quiet for a week: the change is kept;
 * - you can keep it or roll it back any time (the notifications, Today, the Problems page).
 * Zeff's own code (kernel, OS) is never changed here: those go to the developer, as before. Off: Settings' "problems.autoFix" pref
 * (the Problems page's switch). Server only.
 */

export const AUTO_FIX_PREF = "problems.autoFix";
/** The kinds of problem whose part is written in Zeff's language — the assistant can repair those. */
export const AUTO_KINDS: ReadonlySet<ProblemKind> = new Set<ProblemKind>(["flow", "lambda", "view", "widget", "probe", "drift"]);
/** At most this many automatic repairs started a day, in an account. */
export const MAX_PER_DAY = 3;
/** A change on trial that stayed quiet this long is kept. */
export const KEEP_AFTER_DAYS = 7;

export const autoFixOn = (): boolean => getPref<boolean>(AUTO_FIX_PREF, true) !== false;
export const setAutoFix = (on: boolean): void => setPref(AUTO_FIX_PREF, !!on);

const DAY = 864e5;

/** A change on trial: an automatic repair (or one started on trial) neither kept nor rolled back yet. */
export const onTrial = (p: Problem): boolean => !!p.fix?.trial && !p.fix.kept && !p.fix.rolledBack && !!p.fix.undo;

/** The repairs on trial now, newest first (Today's note, the notifications). */
export function repairsOnTrial(): Problem[] {
  try {
    return listProblems({ all: true, limit: 500 })
      .filter(onTrial)
      .sort((a, b) => (b.fix?.at ?? "").localeCompare(a.fix?.at ?? ""));
  } catch {
    return [];
  }
}

/** Whether Zeff may try to repair this one by itself: open, a part in Zeff's language of an app, not tried by itself and failed before. */
export async function mayAutoFix(p: Problem): Promise<boolean> {
  if (p.status !== "open" || !AUTO_KINDS.has(p.kind) || p.fix?.autoFailed) return false;
  // (one that changed nothing or failed today waits a day — and one that didn't hold never again by itself)
  if (p.fix?.auto && p.fix.at && Date.now() - Date.parse(p.fix.at) < DAY) return false;
  return (await ownerOf(p)).layer === "app";
}

/** A change on trial kept: its undo entry let go (it stays in the history as any other). */
export async function keepRepair(id: number): Promise<Problem> {
  const p = getProblem(id);
  if (!p) throw new Error(`There is no problem ${id}.`);
  if (!onTrial(p)) throw new Error("This repair isn't on trial.");
  const { releaseUndo } = await import("@/os/apps");
  // (kept as a patch — the Fixes tab switches it off and on: its entry stays held)
  if (!(await import("./patches")).patchOfUndo(p.fix!.undo!)) releaseUndo(p.fix!.undo!);
  setProblemStatus(id, p.status, { ...p.fix!, trial: false, kept: new Date().toISOString() });
  // (it held: what it did is remembered for the next problem like it — memory.ts)
  if (p.fix?.reply) (await import("./memory")).rememberRepair(p, p.fix.reply);
  (await import("./ledger")).followRepairs([getProblem(id)!]);
  return getProblem(id)!;
}

/**
 * A change on trial taken back (its undo entry undone): the problem waits for someone again, and Zeff doesn't try it by itself again.
 * `why`: what is noted (it came back, the probe still failed, you took it back).
 */
export async function rollBackRepair(id: number, why = "taken back"): Promise<Problem> {
  const p = getProblem(id);
  if (!p) throw new Error(`There is no problem ${id}.`);
  if (!onTrial(p)) throw new Error("This repair isn't on trial.");
  const { undo, undoEntries } = await import("@/os/apps");
  const entry = undoEntries(500).find((e) => e.id === p.fix!.undo);
  // (undone already elsewhere — the history's Undo: nothing more to take back)
  if (entry && !entry.undone) await undo(p.fix!.undo!);
  (await import("./patches")).forgetPatchOfUndo(p.fix!.undo!);
  const at = new Date().toISOString();
  setProblemStatus(id, p.status === "dismissed" ? "dismissed" : "open", { ...p.fix!, trial: false, rolledBack: at, autoFailed: at, error: why });
  (await import("./ledger")).followRepairs([getProblem(id)!]);
  return getProblem(id)!;
}

type Round = { kept: number[]; rolledBack: number[]; started: number | null; why?: string };

/**
 * One turn: the changes on trial looked at (come back → rolled back; a probe's repair: the probe asked again; quiet a week → kept), then
 * — when it is on — one new repair started (`ask`: a stand-in for the AI, in tests). Not in safe mode, not without the AI.
 */
export async function autoFixRound(o: { account: string; now?: number; ask?: Parameters<typeof import("@/rsi/repair").startProblemFix>[2] }): Promise<Round> {
  const now = o.now ?? Date.now();
  const out: Round = { kept: [], rolledBack: [], started: null };
  const all = (() => {
    try {
      return listProblems({ all: true, limit: 500 });
    } catch {
      return [];
    }
  })();
  // (the repairs' fates noted before their problems are deleted — the benchmark from real use: ledger.ts)
  try {
    (await import("./ledger")).followRepairs(all);
  } catch {
    // (next round)
  }
  for (const p of all.filter(onTrial)) {
    try {
      if (p.status === "fixing") continue;
      // A later success can mark a recurring failure gone between scheduler rounds.
      if (p.status === "open" || (p.status === "gone" && p.returned)) {
        await rollBackRepair(p.id, "It came back after the repair.");
        out.rolledBack.push(p.id);
        continue;
      }
      if (p.kind === "probe" && !p.fix?.kept) {
        const { allProbes, probeRef, runProbe, probeStates } = await import("./probes");
        const probe = (await allProbes()).find((x) => probeRef(x) === p.ref);
        const last = probeStates()[p.ref];
        // (asked again once after the repair: still failing → the problem is open again, rolled back the next turn)
        if (probe && (!last || Date.parse(last.at) < Date.parse(p.fix!.at))) {
          const s = await runProbe(probe);
          if (!s.ok) {
            await rollBackRepair(p.id, `The probe still doesn't hold: ${s.error ?? ""}`.slice(0, 500));
            out.rolledBack.push(p.id);
            continue;
          }
        }
      }
      // (one the guard named — it may hide the failure instead of repairing it — is never kept by itself: it waits for a person)
      if (now - Date.parse(p.fix!.at) >= KEEP_AFTER_DAYS * DAY && !p.fix?.guard?.length) {
        await keepRepair(p.id);
        out.kept.push(p.id);
      }
    } catch (e) {
      console.error(`[auto-fix] problem ${p.id}:`, e instanceof Error ? e.message : e);
    }
  }

  if (!autoFixOn()) return { ...out, why: "off" };
  if ((await import("@/lib/kernel/safe-mode")).safeMode()) return { ...out, why: "safe mode" };
  const { isInstalled } = await import("@/plugins/state");
  if (!isInstalled("workspace") || !isInstalled("llm")) return { ...out, why: "no AI" };
  if (all.some((p) => p.status === "fixing")) return { ...out, why: "one is being repaired" };
  const today = all.filter((p) => p.fix?.auto && p.fix.at && now - Date.parse(p.fix.at) < DAY).length;
  if (today >= MAX_PER_DAY) return { ...out, why: "enough for today" };
  for (const p of all) {
    if (!(await mayAutoFix(p))) continue;
    const { startProblemFix } = await import("@/rsi/repair");
    // (noted: whether its situation went away afterwards is what effects.ts makes of it)
    (await import("./effects")).noteIntervention({ rule: "auto-fix", intent: "repair", subject: `${p.kind}:${p.ref}`, situation: "fails" });
    await startProblemFix(p.id, o.account, o.ask, { auto: true, trial: true });
    out.started = p.id;
    break;
  }
  return out;
}
