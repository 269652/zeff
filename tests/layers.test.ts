import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ALLOW_FILE, ROOT, cyclesThrough, filesUnder, importsOf, lowerReachingUp, rel } from "./layers.scan";

/**
 * The layers (docs/kernel-and-os.md): a layer uses only the layers below it — the kernel (src/kernel) nothing of the OS or a plugin, the
 * OS (src/os) the kernel and the Workspace's runtime but no other plugin. The kernel's places of today (src/lib, src/db) still reach up in
 * many files: those are listed in tests/layers.allow.json, and the list may only get shorter.
 */

const allowed = (JSON.parse(fs.readFileSync(ALLOW_FILE, "utf8")) as { lowerReachingUp: string[] }).lowerReachingUp;

test("the kernel imports nothing of the OS or a plugin", () => {
  for (const f of filesUnder(path.join(ROOT, "src", "kernel")))
    for (const s of importsOf(f)) assert.ok(!s.startsWith("@/os") && !s.startsWith("@/plugins"), `${rel(f)} imports ${s}`);
});

test("no import cycle passes through the kernel or a path that re-exports it", () => {
  const shim = (f: string) => /Moved to the kernel/.test(fs.readFileSync(f, "utf8").slice(0, 400));
  const cycles = cyclesThrough((f) => rel(f).startsWith("src/kernel/") || shim(f));
  assert.deepEqual(cycles, [], `the kernel must load from the bottom up — these import each other in a ring:\n${cycles.map((c) => c.join(" → ")).join("\n")}`);
});

test("the OS uses the kernel and the Workspace's runtime — no other plugin", () => {
  const ok = (s: string) => !s.startsWith("@/plugins") || s.startsWith("@/plugins/workspace/") || s === "@/plugins/state";
  for (const f of filesUnder(path.join(ROOT, "src", "os"))) for (const s of importsOf(f)) assert.ok(ok(s), `${rel(f)} imports ${s}`);
});

test("src/lib and src/db: no new file reaches up into a plugin or the OS — and the list of those that still do only gets shorter", () => {
  const now = lowerReachingUp();
  const added = now.filter((f) => !allowed.includes(f));
  assert.deepEqual(added, [], `these import a plugin or the OS from below — move what they need down (or into the plugin): ${added.join(", ")}`);
  const gone = allowed.filter((f) => !now.includes(f));
  assert.deepEqual(gone, [], `these no longer reach up: take them off tests/layers.allow.json — ${gone.join(", ")}`);
});

test("the RSI layer sits above the OS: the kernel and the OS never import it, nor what it makes something of (problems' repair, uses, proposals, learning) — they only signal", () => {
  const selfImprovement = (s: string) => s === "@/rsi" || s.startsWith("@/rsi/") || /^@\/lib\/(usage|proposals|learning)(\/|$)/.test(s) || s === "@/lib/problems" || s.startsWith("@/lib/problems/");
  for (const dir of ["kernel", "os"]) for (const f of filesUnder(path.join(ROOT, "src", dir))) for (const s of importsOf(f)) assert.ok(!selfImprovement(s), `${rel(f)} imports ${s} — say it with a signal (src/kernel/signals.ts) and let src/rsi make something of it`);
});

test("the RSI layer uses the OS, the kernel and the Workspace's runtime — no other plugin", () => {
  const ok = (s: string) => !s.startsWith("@/plugins") || s.startsWith("@/plugins/workspace/") || s === "@/plugins/state";
  for (const f of filesUnder(path.join(ROOT, "src", "rsi"))) for (const s of importsOf(f)) assert.ok(ok(s), `${rel(f)} imports ${s}`);
});
