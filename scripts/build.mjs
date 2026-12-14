import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

// (drive letter in capitals: webpack's cache is keyed by the path — see scripts/deploy.mjs)
const root = path.resolve(import.meta.dirname, "..").replace(/^[a-z](?=:)/, (d) => d.toUpperCase());
const memoryGb = os.totalmem() / 1024 ** 3;
const heapMb = memoryGb >= 10 ? 4096 : memoryGb >= 6 ? 3072 : Math.max(1536, Math.floor(memoryGb * 512));
const full = process.argv.includes("--full");
const env = {
  ...process.env,
  NEXT_TELEMETRY_DISABLED: "1",
  CIRCLE_NODE_TOTAL: "1",
  UV_THREADPOOL_SIZE: "4",
  ...(full
    ? { ZEFF_MOD_HOOKS: "1", ZEFF_SKIP_TYPECHECK: "0" }
    : { ZEFF_MOD_HOOKS: "0", ZEFF_SKIP_TYPECHECK: "1" }),
  NODE_OPTIONS: process.env.NODE_OPTIONS
    ? process.env.NODE_OPTIONS
    : `--max-old-space-size=${heapMb}`,
};

const next = [path.join(root, "node_modules", "next", "dist", "bin", "next"), "build", "--webpack"];
const result = spawnSync(process.execPath, next, {
  cwd: root,
  env,
  stdio: "inherit",
  windowsHide: true,
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
