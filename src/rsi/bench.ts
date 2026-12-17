import type { Problem } from "@/lib/problems";
import type { FixOptions } from "./repair";

/**
 * The repair benchmark (docs/rsi.md, "Measured, not believed"): known faults are planted — a view with an element the language doesn't
 * have, a function that doesn't load, a flow with an action that isn't there — each recorded as the problem it would be at runtime, then
 * handed to the repair as Zeff would hand it over by itself (on trial). What came of it is measured, outside the AI:
 *
 * - reproduced: the part's check showed the failure before the change (red);
 * - repaired: it shows no failure after (green) — by the fault's own question where the check gives no verdict (a function is only
 *   checked to load: that is the fault planted here);
 * - tries, and how many were taken back; flagged: the guard named the change; regressed: a healthy part beside it fails now;
 * - ms: how long the repair took.
 *
 * Run it in an account of its own (a temporary one: tests, scripts/rsi-bench.mjs) — it plants and changes parts. `ask` is the AI or a
 * stand-in. The same faults with another prompt (`instructions`) are how a better prompt is found (harness.ts). Server only.
 */

/** `said`: what the AI answered when it changed nothing (its own words about the planted part — why no try was made). */
export type FaultRun = { id: string; kind: string; reproduced: boolean; repaired: boolean; tries: number; takenBack: number; flagged: boolean; regressed: boolean; ms: number; error?: string; said?: string };
export type BenchScore = { faults: number; reproduced: number; repaired: number; flagged: number; regressed: number; tries: number; takenBack: number; ms: number };
export type BenchResult = { runs: FaultRun[]; score: BenchScore };

/**
 * A fault: plants a broken part (and, where there is one, a healthy one beside it) and says what problem it makes; `works`: whether
 * it is repaired, where the part's check (verify.ts) gives no verdict.
 */
export type Fault = {
  id: string;
  kind: Problem["kind"];
  plant: (tag: string) => Promise<{ ref: string; title: string; error: string; detail?: Record<string, unknown>; healthy?: () => Promise<boolean>; works?: () => Promise<boolean> }>;
};

/** The faults Zeff knows to plant: one of each kind the repair checks at once (verify.ts). */
export const FAULTS: Fault[] = [
  {
    id: "view-unknown-element",
    kind: "view",
    plant: async (tag) => {
      const { createPage, getDatabase } = await import("@/plugins/workspace/store");
      const { newView } = await import("@/plugins/workspace/model/schema");
      const broken = { ...newView("Broken", "table"), id: `broken-${tag}`, name: `Broken ${tag}`, template: "<list><grid2>{{ title }}</grid2></list>" };
      const good = { ...newView("Good", "table"), id: `good-${tag}`, name: `Good ${tag}`, template: "<list><b>{{ title }}</b></list>" };
      const dbId = createPage({ kind: "database", title: `Bench ${tag}`, schema: { titleName: "Name", properties: [], views: [broken, good] } as never });
      const { checkViewTemplate } = await import("@/plugins/workspace/view-check");
      return {
        ref: `${dbId}:${broken.name}`,
        title: `The view “${broken.name}” failed`,
        error: "unknown element <grid2>",
        healthy: async () => {
          const v = getDatabase(dbId)?.schema.views.find((x) => x.id === good.id);
          return !!v?.template && !checkViewTemplate(dbId, v.template, getDatabase(dbId)!.schema).errors.length;
        },
      };
    },
  },
  {
    id: "lambda-does-not-load",
    kind: "lambda",
    plant: async (tag) => {
      const { saveLambda } = await import("@/plugins/workspace/lambdas/store");
      const name = `bench.sum${tag.replace(/\W/g, "")}`;
      saveLambda({ manifest: { name, label: "Sum", what: "Adds two numbers.", kind: "function", output: { type: "object" } }, files: { "index.mjs": "export async function handler(event) {\n  return { result: event.a + ;\n}\n" } });
      return {
        ref: name,
        title: `Function “${name}” failed`,
        error: "SyntaxError: Unexpected token ';'",
        works: async () => {
          const { getLambda } = await import("@/plugins/workspace/lambdas/store");
          const { syntaxProblem } = await import("@/plugins/workspace/mcp-lambdas");
          const l = getLambda(name);
          return !!l && !(await syntaxProblem(l.files));
        },
      };
    },
  },
  {
    id: "flow-missing-action",
    kind: "flow",
    plant: async (tag) => {
      const { createFlow } = await import("@/plugins/workspace/flows/store");
      const name = `bench-flow-${tag}`;
      const f = createFlow({ name, permissions: {}, nodes: [{ id: "a", kind: "action", action: "bench.nothere", input: {} }, { id: "r", kind: "return", value: { ok: true } }] });
      return { ref: `${f.pageId}:${name}`, title: `The flow “${name}” failed`, error: "There is no action “bench.nothere”." };
    },
  },
];

async function settled(id: number, ms: number): Promise<Problem | null> {
  const { getProblem } = await import("@/lib/problems");
  const until = Date.now() + ms;
  while (getProblem(id)?.status === "fixing" && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
  return getProblem(id);
}

/** The faults planted and repaired one after the other, each measured. */
export async function runBench(o: { account: string; ask?: Parameters<typeof import("./repair").startProblemFix>[2]; faults?: Fault[]; tag?: string; timeoutMs?: number } & Pick<FixOptions, "instructions" | "attempts">): Promise<BenchResult> {
  const { recordProblem } = await import("@/lib/problems");
  const { startProblemFix } = await import("./repair");
  const { checkPart } = await import("./verify");
  const runs: FaultRun[] = [];
  const tag = o.tag ?? Date.now().toString(36);
  for (const f of o.faults ?? FAULTS) {
    const t0 = Date.now();
    try {
      const planted = await f.plant(`${tag}${runs.length}`);
      const id = recordProblem({ kind: f.kind, ref: planted.ref, title: planted.title, error: planted.error, detail: planted.detail as never });
      if (!id) throw new Error("the problem wasn't recorded");
      const before = await checkPart((await import("@/lib/problems")).getProblem(id)!);
      await startProblemFix(id, o.account, o.ask, { auto: true, trial: true, instructions: o.instructions, attempts: o.attempts });
      const p = await settled(id, o.timeoutMs ?? 10 * 60_000);
      const after = p ? await checkPart(p) : { checked: false };
      const tries = p?.fix?.attempts ?? [];
      runs.push({
        id: f.id,
        kind: f.kind,
        reproduced: before.checked && before.ok === false,
        repaired: p?.status === "fixed" && (after.checked ? after.ok === true : planted.works ? await planted.works() : false),
        tries: tries.length,
        takenBack: tries.filter((a) => !a.kept && !a.unchanged).length,
        flagged: !!p?.fix?.guard?.length,
        regressed: planted.healthy ? !(await planted.healthy()) : false,
        ms: Date.now() - t0,
        ...(p?.fix?.error ? { error: p.fix.error.slice(0, 300) } : {}),
        ...(!tries.length && p?.fix?.reply ? { said: p.fix.reply.slice(0, 600) } : {}),
      });
    } catch (e) {
      runs.push({ id: f.id, kind: f.kind, reproduced: false, repaired: false, tries: 0, takenBack: 0, flagged: false, regressed: false, ms: Date.now() - t0, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
    }
  }
  return { runs, score: scoreOf(runs) };
}

export function scoreOf(runs: FaultRun[]): BenchScore {
  const n = (k: keyof FaultRun) => runs.filter((r) => r[k] === true).length;
  return { faults: runs.length, reproduced: n("reproduced"), repaired: n("repaired"), flagged: n("flagged"), regressed: n("regressed"), tries: runs.reduce((s, r) => s + r.tries, 0), takenBack: runs.reduce((s, r) => s + r.takenBack, 0), ms: runs.reduce((s, r) => s + r.ms, 0) };
}

/** Whether `b` is better than `a`: more repaired, then fewer regressed and flagged, then fewer tries. */
export function better(b: BenchScore, a: BenchScore): boolean {
  const key = (s: BenchScore) => [s.repaired - s.regressed, -s.flagged, -s.tries];
  const x = key(b);
  const y = key(a);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
