import { getPref, setPref } from "@/lib/prefs";
import { getPlugin } from "@/lib/ext/registry";
import { runTest, testsOf, type ReproTest, type TestPart } from "./tests";

/**
 * Coverage and the one report (docs/rsi.md, "Everything above the RSI layer is tested"): every part above the RSI layer — a plugin's
 * functions, flows and blocks — has tests, and every test of it passes. The same mechanism serves the install (static: the plugin's files
 * and its tests file, before anything is written), the assistant (workspace_test_report) and the repository's own test (tests/plugin-coverage).
 *
 * What "covered" means here: a part has at least one test and all its tests are green (part coverage). For flows the report also says
 * how many of their steps the tests' dry runs reached (step coverage, reported, not required). A function's own lines aren't counted:
 * it runs in a sandbox process of its own.
 */

export const partRef = (p: TestPart): string => `${p.kind}:${p.name}`;
export type Files = Map<string, string | Buffer>;
const text = (v: string | Buffer | undefined): string => (v === undefined ? "" : typeof v === "string" ? v : v.toString("utf8"));
const json = <T>(v: string | Buffer | undefined, fallback: T): T => {
  try {
    return JSON.parse(text(v)) as T;
  } catch {
    return fallback;
  }
};

/** The plugins that must be tested through and through: those that offer or use building blocks, or bring tests. Everyone else is reported only. */
export const isStrict = (m: { exports?: unknown; uses?: Record<string, string>; tests?: string }): boolean => !!m.exports || Object.keys(m.uses ?? {}).length > 0 || !!m.tests;

/** The parts a plugin's files make (lambdas that aren't drivers, the blocks and flows of its packages) — from its files alone. */
export function partsFromFiles(files: Files): TestPart[] {
  const man = json<{ contributes?: { lambdas?: string; workspacePackages?: string[] } }>(files.get("zeff-plugin.json"), {});
  const out = new Map<string, TestPart>();
  const add = (kind: TestPart["kind"], name: unknown) => typeof name === "string" && name && out.set(`${kind}:${name}`, { kind, name });
  const dir = man.contributes?.lambdas;
  if (dir)
    for (const [file, body] of files) {
      const m = new RegExp(`^${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([^/]+)/lambda\\.json$`).exec(file);
      if (!m) continue;
      const l = json<{ name?: string; kind?: string }>(body, {});
      if (l.kind !== "driver") add("lambda", l.name ?? m[1]);
    }
  for (const f of man.contributes?.workspacePackages ?? []) {
    const pkg = json<{ items?: { flow?: { name?: string } }[]; blocks?: { def?: { name?: string }; flows?: { name?: string }[] }[] }>(files.get(f), {});
    for (const i of pkg.items ?? []) add("flow", i.flow?.name);
    for (const b of pkg.blocks ?? []) {
      add("block", b.def?.name);
      for (const fl of b.flows ?? []) add("flow", fl.name);
    }
  }
  return [...out.values()];
}

/** A plugin's tests file (its manifest's `tests`), as written: the parts it tests. */
export function testedByFiles(files: Files): { name: string; part: TestPart }[] {
  const man = json<{ tests?: string }>(files.get("zeff-plugin.json"), {});
  const list = man.tests ? json<unknown[]>(files.get(man.tests), []) : [];
  return (Array.isArray(list) ? list : []).flatMap((x) => {
    const t = x as { name?: unknown; part?: { kind?: unknown; name?: unknown } };
    return typeof t?.name === "string" && (t.part?.kind === "lambda" || t.part?.kind === "flow" || t.part?.kind === "block") && typeof t.part.name === "string" ? [{ name: t.name, part: t.part as TestPart }] : [];
  });
}

/** The parts of a plugin no test of its tests file is for. */
export function missingTests(files: Files): TestPart[] {
  const tested = new Set(testedByFiles(files).map((t) => partRef(t.part)));
  return partsFromFiles(files).filter((p) => !tested.has(partRef(p)));
}

export type PartReport = {
  part: string;
  tests: { name: string; ok: boolean; why?: string; by: string; ms: number }[];
  covered: boolean;
  /** A flow: the steps its tests' dry runs reached, of all its steps. */
  steps?: { reached: number; of: number };
};
export type Report = {
  at: string;
  scope: string;
  parts: PartReport[];
  totals: { parts: number; covered: number; percent: number; tests: number; green: number; red: number; uncovered: string[]; failing: string[] };
};

const countSteps = (nodes: unknown): number => (Array.isArray(nodes) ? nodes.reduce((n: number, x) => n + 1 + countSteps((x as { then?: unknown }).then) + countSteps((x as { else?: unknown }).else) + countSteps((x as { do?: unknown }).do), 0) : 0);

/** The parts a plugin has now: its files read from where it is. */
async function livePartsOf(plugin: string): Promise<TestPart[]> {
  const p = getPlugin(plugin);
  if (!p) return [];
  const fs = await import("node:fs");
  const path = await import("node:path");
  const files: Files = new Map();
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(p.dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (/\.json$/.test(e.name)) files.set(r, fs.readFileSync(path.join(p.dir, r), "utf8"));
    }
  };
  walk("");
  return partsFromFiles(files);
}

/** Every test of the given parts run now, and what it comes to — the report. `scope`: a plugin's id, or "all" (every part there is). */
export async function testReport(o: { plugin?: string; parts?: TestPart[]; keep?: boolean } = {}): Promise<Report> {
  let parts = o.parts;
  if (!parts && o.plugin) parts = await livePartsOf(o.plugin);
  if (!parts) {
    const { listLambdas } = await import("@/plugins/workspace/lambdas/store");
    const { listFlows } = await import("@/plugins/workspace/flows/store");
    const { listBlocks } = await import("@/plugins/workspace/block-store");
    parts = [
      ...listLambdas().filter((l) => l.manifest.kind !== "driver").map((l): TestPart => ({ kind: "lambda", name: l.manifest.name })),
      ...listFlows().map((f): TestPart => ({ kind: "flow", name: f.name })),
      ...listBlocks().map((b): TestPart => ({ kind: "block", name: b.name })),
    ];
  }
  const out: PartReport[] = [];
  for (const part of parts) {
    const tests: ReproTest[] = testsOf(part);
    const ran: PartReport["tests"] = [];
    const reached = new Set<string>();
    for (const t of tests) {
      const t0 = Date.now();
      const r = await runTest(part, t.spec);
      ran.push({ name: t.name, ok: r.ok, ...(r.why ? { why: r.why } : {}), by: t.by, ms: Date.now() - t0 });
      if (part.kind === "flow") {
        const { flowByName, flowRuns } = await import("@/plugins/workspace/flows/store");
        const f = flowByName(part.name);
        for (const l of (f ? flowRuns(f.pageId, 1)[0]?.log : undefined) ?? []) reached.add(l.node);
      }
    }
    let steps: PartReport["steps"];
    if (part.kind === "flow") {
      const { flowByName } = await import("@/plugins/workspace/flows/store");
      const total = countSteps(flowByName(part.name)?.nodes);
      if (total) steps = { reached: Math.min(reached.size, total), of: total };
    }
    out.push({ part: partRef(part), tests: ran, covered: ran.length > 0 && ran.every((t) => t.ok), ...(steps ? { steps } : {}) });
  }
  const all = out.flatMap((p) => p.tests);
  const covered = out.filter((p) => p.covered).length;
  const report: Report = {
    at: new Date().toISOString(),
    scope: o.plugin ?? (o.parts ? "parts" : "all"),
    parts: out,
    totals: {
      parts: out.length,
      covered,
      percent: out.length ? Math.round((covered / out.length) * 1000) / 10 : 100,
      tests: all.length,
      green: all.filter((t) => t.ok).length,
      red: all.filter((t) => !t.ok).length,
      uncovered: out.filter((p) => !p.tests.length).map((p) => p.part),
      failing: out.filter((p) => p.tests.some((t) => !t.ok)).map((p) => p.part),
    },
  };
  if (o.keep !== false) setPref(`rsi.testreport.${report.scope}`, report);
  return report;
}

/** The last report kept for a scope. */
export const lastReport = (scope: string): Report | null => getPref<Report | null>(`rsi.testreport.${scope}`, null);

/** The report in words, for the assistant and the install's answer. */
export function reportText(r: Report): string {
  const t = r.totals;
  return [
    `${r.scope}: ${t.covered}/${t.parts} parts covered (${t.percent}%), ${t.green} tests green, ${t.red} red`,
    ...r.parts.map((p) => `${p.covered ? "✓" : "✗"} ${p.part}${p.tests.length ? ` — ${p.tests.filter((x) => x.ok).length}/${p.tests.length} tests` : " — NO TEST"}${p.steps ? `, ${p.steps.reached}/${p.steps.of} steps reached` : ""}${p.tests.filter((x) => !x.ok).map((x) => `\n    ✗ ${x.name}: ${x.why ?? "red"}`).join("")}`),
  ].join("\n");
}
