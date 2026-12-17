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
  return [...filesUnder(path.join(SRC, "lib")), ...filesUnder(path.join(SRC, "db"))].filter((f) => importsOf(f).some((s) => s.startsWith("@/plugins/") || s === "@/plugins" || s.startsWith("@/os/") || s === "@/os" || s.startsWith("@/rsi/") || s === "@/rsi")).map(rel);
}

/** The modules a file loads when it runs (imports of types only left out — they load nothing), as files of src. */
function loadsOf(file: string): string[] {
  const text = fs.readFileSync(file, "utf8");
  const out = new Set<string>();
  for (const m of text.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^;'"`]*?\bfrom\s*)?["']([^"']+)["']/gm)) {
    const spec = m[1];
    const base = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(file), spec) : null;
    if (!base) continue;
    const hit = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
    if (hit && /\.tsx?$/.test(hit)) out.add(hit);
  }
  return [...out];
}

/**
 * The import cycles (each as its files) that pass through one of the files `through` picks. The kernel must load from the bottom up:
 * in a cycle, a module above may read a binding of the kernel before it is there ("Cannot access … before initialization" — a cycle
 * through the shim @/db/accounts broke a build in phase 2).
 */
export function cyclesThrough(through: (file: string) => boolean): string[][] {
  const files = filesUnder(SRC).filter((f) => !/\.test\.tsx?$/.test(f));
  const graph = new Map(files.map((f) => [f, loadsOf(f)]));
  let n = 0;
  const index = new Map<string, number>(), low = new Map<string, number>(), stack: string[] = [], onStack = new Set<string>(), out: string[][] = [];
  const visit = (v: string) => {
    index.set(v, n);
    low.set(v, n++);
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const part: string[] = [];
    let w: string;
    do {
      w = stack.pop()!;
      onStack.delete(w);
      part.push(w);
    } while (w !== v);
    if (part.length > 1 && part.some(through)) out.push(part.map(rel).sort());
  };
  for (const f of files) if (!index.has(f)) visit(f);
  return out;
}

export const ALLOW_FILE = path.join(ROOT, "tests", "layers.allow.json");

if (process.argv.includes("--write")) {
  const list = lowerReachingUp();
  fs.writeFileSync(ALLOW_FILE, JSON.stringify({ note: "Files of src/lib and src/db that still import a plugin or the OS (docs/kernel-and-os.md, phase 0). This list may only get shorter: a file that no longer does must leave it, a new one may not join.", lowerReachingUp: list }, null, 2) + "\n");
  console.log(`${list.length} files written to ${rel(ALLOW_FILE)}`);
}
