import fs from "node:fs";
import path from "node:path";

/**
 * What tests/layers.test.ts reads: which files of a layer import what (static imports, export … from, import() and require() — "@/…"
 * and relative paths that reach into src/plugins or src/os). Kept apart so the allowlist can be written anew with the same reading
 * (`npx tsx tests/layers.scan.ts --write`).
 */

export const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");

export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|mts|cts)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
}

const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["'`]([^"'`]+)["'`]/gm;

/** Each module a file names, as "@/…" (a relative path made one). */
export function importsOf(file: string): string[] {
  const text = fs.readFileSync(file, "utf8");
  const out = new Set<string>();
  for (const m of text.matchAll(SPEC)) {
    let spec = m[1];
    if (spec.startsWith(".")) {
      const abs = path.resolve(path.dirname(file), spec);
      if (!abs.startsWith(SRC)) continue;
      spec = `@/${path.relative(SRC, abs).split(path.sep).join("/")}`;
    }
    if (spec.startsWith("@/")) out.add(spec);
  }
  return [...out];
}

export const rel = (file: string): string => path.relative(ROOT, file).split(path.sep).join("/");

/** The files of the kernel's places today (src/lib, src/db) that reach up into a plugin or the OS. */
export function lowerReachingUp(): string[] {
  return [...filesUnder(path.join(SRC, "lib")), ...filesUnder(path.join(SRC, "db"))].filter((f) => importsOf(f).some((s) => s.startsWith("@/plugins/") || s === "@/plugins" || s.startsWith("@/os/") || s === "@/os")).map(rel);
}

export const ALLOW_FILE = path.join(ROOT, "tests", "layers.allow.json");

if (process.argv.includes("--write")) {
  const list = lowerReachingUp();
  fs.writeFileSync(ALLOW_FILE, JSON.stringify({ note: "Files of src/lib and src/db that still import a plugin or the OS (docs/kernel-and-os.md, phase 0). This list may only get shorter: a file that no longer does must leave it, a new one may not join.", lowerReachingUp: list }, null, 2) + "\n");
  console.log(`${list.length} files written to ${rel(ALLOW_FILE)}`);
}
