/**
 * The speed harness (docs/kernel-and-os.md, phase 3): what the hot paths cost, measured in a fresh temporary account — so every change
 * for speed is measured before and after. Nothing of your data is read; `--live` also asks the running Zeff for two pages.
 *
 *   npx tsx scripts/bench.mts            a table
 *   npx tsx scripts/bench.mts --json     the same as JSON (to keep and compare)
 *   npx tsx scripts/bench.mts --live     also /todos and /heute from the Zeff running on this computer (port 9333)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-bench-"));
process.env.DATABASE_PATH = path.join(dir, "zeff.db");
process.env.ZEFF_TEAMS_SYNC = "off";
process.env.ZEFF_JIRA_OFF = "1";
process.env.ZEFF_ENV_DIR = dir;
process.env.ZEFF_CALENDAR_INBOX = path.join(dir, "calendar-inbox.json");
process.on("exit", () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // (the database may still be open)
  }
});

type Result = { what: string; n: number; ms: number; each: string };
const results: Result[] = [];
const fmt = (ms: number) => (ms >= 1 ? `${ms.toFixed(2)} ms` : `${(ms * 1000).toFixed(1)} µs`);

/** `fn` n times (after a few to warm up): the total and the time of one. */
async function time(what: string, n: number, fn: (i: number) => unknown, warm = Math.min(5, n)): Promise<void> {
  for (let i = 0; i < warm; i++) await fn(i);
  const t0 = performance.now();
  for (let i = 0; i < n; i++) await fn(i);
  const ms = performance.now() - t0;
  results.push({ what, n, ms: Math.round(ms * 100) / 100, each: fmt(ms / n) });
}

const { setInstalled } = await import("@/plugins/state");
for (const id of ["workspace", "todos", "llm", "studio"]) setInstalled(id, true);
await import("@/plugins/contributions");

// Prefs: one read is one query today.
const { getPref, setPref } = await import("@/lib/prefs");
setPref("bench.value", { a: 1, list: [1, 2, 3] });
await time("getPref (set)", 5000, () => getPref("bench.value", null));
await time("getPref (not set)", 5000, () => getPref("bench.none", null));
await time("setPref", 500, (i) => setPref("bench.value", { a: i }));

// Formulas and expressions: parsed again on every call today.
const { evalFormula } = await import("@/plugins/workspace/formula");
const props: Record<string, unknown> = { Amount: 12, Name: "Dune", Done: false };
const FORMULA = 'if(prop("Amount") > 10, prop("Amount") * 2, 0) + length(prop("Name"))';
const ctx = { prop: (k: string) => props[k] ?? null } as never;
{
  const r = evalFormula(FORMULA, ctx);
  if ("error" in r) throw new Error(`the formula: ${r.error}`);
}
await time("evalFormula", 5000, () => evalFormula(FORMULA, ctx));
const { evalExpr, fill } = await import("@/plugins/workspace/flows/expr");
const scope = { input: { n: 4, q: " dune " }, steps: { search: { hits: [{ id: 7, title: "Dune" }, { id: 9, title: "Dune 2" }] } }, vars: {} } as never;
await time("evalExpr (formula)", 5000, () => evalExpr("input.n * 2 + 1", scope));
await time("fill (filters)", 5000, () => fill("Film: {{ input.q | trim | upper }} ({{ steps.search.hits | count }})", scope));

// The actions a flow step looks up.
const { flowAction, flowActions } = await import("@/plugins/workspace/flows/actions");
results.push({ what: `(actions known: ${flowActions().length})`, n: 0, ms: 0, each: "" });
await time("flowAction(name)", 1000, () => flowAction("db.query"));

// A flow run end to end: 40 action steps (each journaled: kept at once, so a run cut off goes on after it), then 40 steps each giving
// ~2 KB (the journal grows with every step).
const fs2 = await import("@/plugins/workspace/flows/store");
const engine = await import("@/plugins/workspace/flows/engine");
const steps = (big: boolean) => Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, kind: "action", action: "extract.regex", input: { text: big ? "x".repeat(2000) : `step ${i}`, pattern: big ? "(x+)" : "(\\d+)" } }));
const small = fs2.createFlow({ name: "bench.small", nodes: steps(false) as never });
const large = fs2.createFlow({ name: "bench.large", nodes: steps(true) as never });
await time("flow run, 40 steps", 10, async () => {
  const r = await engine.runFlow(small);
  if (r.status !== "done") throw new Error(r.error ?? r.status);
}, 2);
await time("flow run, 40 steps of 2 KB", 10, async () => {
  const r = await engine.runFlow(large);
  if (r.status !== "done") throw new Error(r.error ?? r.status);
}, 2);

// A row event no flow listens to (most of the rows a sync writes), with 150 flows there.
for (let i = 0; i < 150; i++) fs2.createFlow({ name: `bench.quiet${i}`, nodes: [{ id: "x", kind: "set", vars: { a: i } }] as never });
await time("row event nobody hears (150 flows)", 200, () => engine.fireFlowEvent({ event: "row.changed", db: 1, row: 1 }));

// The sandbox: a script in QuickJS, the first one and then the next.
const { runScript } = await import("@/kernel/sandbox/quickjs");
{
  const t0 = performance.now();
  await runScript("return 1 + 1;", {});
  const ms = performance.now() - t0;
  results.push({ what: "sandbox script (cold)", n: 1, ms: Math.round(ms * 100) / 100, each: fmt(ms) });
}
await time("sandbox script (warm)", 50, () => runScript("return [1, 2, 3].map((x) => x * 2).join(',');", {}));

// Views: the Team setup plugin's blocks drawn (as its test does), when its package is next to Zeff.
const { renderView } = await import("@/plugins/workspace/view-template");
const pkgFile = path.resolve(process.env.ZEFF_PLUGINS_REPO ?? "../zeff-plugins", "plugins", "team-setup", "team-setup.package.json");
if (fs.existsSync(pkgFile)) {
  const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8")) as { blocks: { name: string; def: { template: string } }[] };
  const data = { rows: [], props: [], titleName: "Name", state: {}, app: {}, data: {}, db: { id: 0, title: "" }, labels: { person: String, page: String, todo: String }, locale: "en", texts: {}, outputs: {}, settings: {}, now: new Date() } as never;
  await time(`Team setup's ${pkg.blocks.length} blocks drawn`, 50, () => {
    for (const b of pkg.blocks) renderView(b.def.template, data, { blocks: pkg.blocks as never });
  });
}

// Pages, from the Zeff running here.
if (process.argv.includes("--live")) {
  for (const page of ["/todos", "/heute"]) {
    const ms: number[] = [];
    for (let i = 0; i < 4; i++) {
      const t0 = performance.now();
      const r = await fetch(`http://127.0.0.1:9333${page}`);
      await r.text();
      ms.push(performance.now() - t0);
    }
    ms.shift(); // (the first may compile or fill caches)
    ms.sort((a, b) => a - b);
    results.push({ what: `GET ${page} (live, median of 3)`, n: 3, ms: Math.round(ms[1] * 100) / 100, each: fmt(ms[1]) });
  }
}

if (process.argv.includes("--json")) console.log(JSON.stringify(results, null, 2));
else {
  const w = Math.max(...results.map((r) => r.what.length));
  for (const r of results) console.log(`${r.what.padEnd(w)}  ${r.n ? String(r.n).padStart(5) : "     "}  ${r.each.padStart(10)}`);
}
process.exit(0);
