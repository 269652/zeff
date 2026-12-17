/**
 * The repair benchmark with a real AI (src/rsi/bench.ts): known faults planted in a throwaway Zeff data folder — never data/, no .env,
 * no Jira, no GitLab — and handed to the repair on trial; what came of it printed as JSON (kinds, checks, counts; no content).
 *
 *   npx tsx scripts/rsi-bench.mts [--provider copilot|claude|codex|local] [--model <name>] [--attempts 3] [--fault <id>] [--variant <file>]
 *
 * --provider: the AI that repairs (default: the first one found — none is required, Claude no more than another).
 * --variant: a file with another repair prompt ({{problem}}, {{look}}) — compared with the current one (harness.ts); a better one
 * becomes a proposal in that throwaway account only, shown here, applied nowhere.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-rsi-bench-"));
process.env.DATABASE_PATH = path.join(dir, "zeff.db");
process.env.ZEFF_TEAMS_SYNC = "off";
process.env.ZEFF_JIRA_OFF = "1";
process.env.ZEFF_CALENDAR_INBOX = path.join(dir, "calendar-inbox.json");
process.env.ZEFF_ENV_DIR = dir;
process.env.GITLAB_CDP_ENDPOINT = "http://127.0.0.1:1";
process.env.CHRONO_CDP_ENDPOINT = "http://127.0.0.1:1";
for (const k of ["GITLAB_URL", "JIRA_URL", "CONFLUENCE_URL"]) delete process.env[k];
process.on("exit", () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // (the database still open: left in the temp folder)
  }
});

const { setInstalled } = await import("@/plugins/state");
for (const id of ["workspace", "todos", "llm", "studio", "claude-cli", "copilot-cli", "codex-cli"]) setInstalled(id, true);
await import("@/plugins/contributions");
const { aiProviders, aiChoice, updateAppSettings } = await import("@/lib/ai");
const wanted = arg("provider");
const found = aiProviders().filter((p) => p.found);
const provider = wanted ?? found.find((p) => p.id !== "local")?.id ?? found[0]?.id;
if (!provider) {
  console.error("No AI found on this machine: install the Copilot, Claude or Codex CLI (or set up a local model) and sign in.");
  process.exit(2);
}
if (wanted && !found.some((p) => p.id === wanted)) {
  console.error(`The ${wanted} AI isn't found on this machine.`);
  process.exit(2);
}
const model = arg("model");
updateAppSettings({ aiProvider: provider as never, ...(model ? { [`${provider}Model`]: model } : {}) });

const attempts = Number(arg("attempts")) || undefined;
const variantFile = arg("variant");
const summary = (r: import("@/rsi/bench").BenchResult) => ({ score: r.score, runs: r.runs });
const t0 = Date.now();
let out: unknown;
if (variantFile) {
  const { compareRepairPrompts } = await import("@/rsi/harness");
  const c = await compareRepairPrompts({ account: "default", variant: fs.readFileSync(variantFile, "utf8") });
  out = { current: summary(c.current), variant: summary(c.variant), better: c.better, proposal: c.proposal ?? null };
} else {
  const { runBench, FAULTS } = await import("@/rsi/bench");
  const only = arg("fault");
  const faults = only ? FAULTS.filter((f) => f.id === only) : FAULTS;
  if (!faults.length) {
    console.error(`No fault “${only}” — there are: ${FAULTS.map((f) => f.id).join(", ")}.`);
    process.exit(2);
  }
  out = summary(await runBench({ account: "default", attempts, faults, timeoutMs: 15 * 60_000 }));
}
console.log(JSON.stringify({ ai: aiChoice(), ms: Date.now() - t0, ...(out as object) }, null, 1));
process.exit(0);
