import { execFile, spawn } from "node:child_process";
import { ABORTED, killTree, onAbort } from "@/lib/abort";
import { jsonIn, NoJsonError } from "@/lib/ai/json";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AiAnswer } from "@/lib/ai/shared";
import { toolDirs } from "@/lib/prerequisites-shared";

/** Copilot saying your plan is used up (its monthly quota, its premium requests): nothing on Copilot gets through until it renews. */
export const PLAN_USED_UP = /exceeded your (monthly )?quota|quota (is )?exceeded|premium requests?.*(limit|used up|exhausted)/i;

/** Why the Copilot CLI failed, in plain words where it is your plan's limit (its own words after) — else as it said it. */
export function copilotFailed(code: number | null, said: string): string {
  if (PLAN_USED_UP.test(said))
    return `Your GitHub Copilot plan's monthly quota is used up: every AI task on Copilot fails until it renews at the start of next month, or until you allow more on github.com → Settings → Copilot (a budget for more requests) — or switch to another AI (Settings → AI) and start it again. Copilot said: ${said}`;
  if (/rate.?limit|too many requests/i.test(said)) return `GitHub Copilot is asked too often just now — try again in a few minutes. Copilot said: ${said}`;
  return `The Copilot CLI failed (exit ${code}): ${said}`;
}

/** How to start the Copilot CLI: a program and the arguments before ours. */
export type CopilotCommand = { command: string; args: string[]; where: string };

/**
 * Where GitHub's Copilot CLI is: COPILOT_CLI (its .js entry, or a program), else the npm
 * package's entry next to a PATH entry (started with node — a .cmd can't be started without a
 * shell, and a shell can't be trusted with a long prompt), else copilot(.exe) on the PATH.
 */
export function findCopilotCli(): CopilotCommand | null {
  const own = process.env.COPILOT_CLI?.trim();
  if (own && fs.existsSync(/*turbopackIgnore: true*/ own)) return /\.(c|m)?js$/.test(own) ? { command: process.execPath, args: [own], where: own } : { command: own, args: [], where: own };
  const exe = process.platform === "win32" ? "copilot.exe" : "copilot";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const pkgDir = path.join(dir, "node_modules", "@github", "copilot");
    try {
      const pkg = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ path.join(pkgDir, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
      const entry = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.copilot;
      if (entry) {
        const file = path.join(pkgDir, entry);
        return { command: process.execPath, args: [file], where: file };
      }
    } catch {
      // not here
    }
    const program = path.join(dir, exe);
    if (fs.existsSync(/*turbopackIgnore: true*/ program)) return { command: program, args: [], where: program };
  }
  return null;
}

/**
 * The models the Copilot CLI takes — the choices of its `model` setting, as `copilot help config`
 * lists them (asked once an hour; nothing is sent anywhere). Empty when the CLI isn't there or
 * says nothing usable.
 */
/** The models Copilot's CLI has as it last said them — for what can't wait (a form); none known or an old list: asked now, for the next time. */
export function knownCopilotModels(): string[] {
  const hit = (globalThis as { __zeffCopilotModels?: { at: number; list: string[] } }).__zeffCopilotModels;
  if (!hit || Date.now() - hit.at >= (hit.list.length ? 3600000 : 600000)) void copilotModels().catch(() => undefined);
  return hit?.list ?? [];
}

export async function copilotModels(): Promise<string[]> {
  const cache = globalThis as { __zeffCopilotModels?: { at: number; list: string[] } };
  const hit = cache.__zeffCopilotModels;
  // A list for an hour; "none" (no CLI, nothing usable) for ten minutes — not asked on every page.
  if (hit && Date.now() - hit.at < (hit.list.length ? 3600000 : 600000)) return hit.list;
  const cli = findCopilotCli();
  if (!cli) return [];
  const out = await new Promise<string>((resolve) =>
    execFile(
      /*turbopackIgnore: true*/ cli.command,
      [...cli.args, "help", "config"],
      { cwd: os.tmpdir(), timeout: 30000, windowsHide: true, maxBuffer: 4_000_000 },
      (err, stdout) => resolve(err ? "" : String(stdout)),
    ),
  );
  const section = /`model`:[^\n]*\n((?:[ \t]+- "[^"]+"\r?\n?)+)/.exec(out)?.[1] ?? "";
  const list = [...new Set([...section.matchAll(/- "([^"]+)"/g)].map((m) => m[1]))];
  cache.__zeffCopilotModels = { at: Date.now(), list };
  return list;
}

export { jsonIn, mendJson } from "@/lib/ai/json";

/** The longest prompt passed on the command line (Windows allows 32,767 characters in all). */
export const COPILOT_MAX_PROMPT = 28000;

/**
 * One headless Copilot CLI run: the prompt (with the schema to answer in) as -p, only the
 * answer printed (-s), never asking back, no tools allowed (without --allow-all-tools it can't
 * use any) — in an empty folder. Signed in as the CLI is (`copilot` → /login, or GH_TOKEN).
 */
export function runCopilot<T>(
  prompt: string,
  schema: object,
  opts: {
    model?: string;
    timeoutMs?: number;
    /** Files given with the prompt (a picture, a PDF): the CLI reads them itself — still no tool, no other file. */
    attachments?: string[];
    /** No schema: the answer is the model's own text, as `{ text }` (a transcription is too long and too free for a field). */
    plain?: boolean;
  } = {},
): Promise<AiAnswer<T>> {
  const cli = findCopilotCli();
  if (!cli) return Promise.reject(new Error("The Copilot CLI wasn't found — install it (npm install -g @github/copilot), sign in once (copilot → /login), or set COPILOT_CLI."));
  const full = opts.plain
    ? prompt
    : `${prompt}

Antworte ausschließlich mit einem einzigen JSON-Objekt nach diesem JSON-Schema — ohne Markdown, ohne Erklärung davor oder danach:
${JSON.stringify(schema)}`;
  const cwd = path.join(os.tmpdir(), "zeff-ai");
  fs.mkdirSync(/*turbopackIgnore: true*/ cwd, { recursive: true });
  // The prompt on stdin (piped, Copilot runs it and exits): no command-line length limit.
  const args = [...cli.args, "-s", "--no-ask-user"];
  if (opts.model) args.push("--model", opts.model);
  for (const a of opts.attachments ?? []) args.push("--attachment", a);
  const started = Date.now();

  return new Promise((resolve, reject) => {
    const child = spawn(/*turbopackIgnore: true*/ cli.command, args, { cwd, env: process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stopListening();
      fn();
    };
    // The sync it's part of stopped: the CLI (and what it started) ended.
    const stopListening = onAbort(() =>
      finish(() => {
        killTree(child);
        reject(new Error(ABORTED));
      }),
    );
    const timer = setTimeout(
      () =>
        finish(() => {
          // The whole tree (its MCP servers, shells): on Windows a plain kill leaves them running.
          killTree(child);
          reject(new Error(`The Copilot CLI took longer than ${Math.round((opts.timeoutMs ?? 600000) / 60000)} minutes — stopped.`));
        }),
      opts.timeoutMs ?? 600000,
    );
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => finish(() => reject(new Error(`The Copilot CLI couldn't start: ${e.message}`))));
    child.stdin.on("error", () => {}); // a CLI that quits early: its exit says why
    child.stdin.end(full, "utf8");
    child.on("close", (code) =>
      finish(() => {
        if (code !== 0) {
          reject(new Error(copilotFailed(code, (stderr || stdout).trim().slice(0, 600))));
          return;
        }
        try {
          const output = opts.plain ? ({ text: stdout.trim() } as T) : (jsonIn(stdout) as T);
          resolve({ output, model: opts.model || "Copilot (Standard)", costUsd: null, durationMs: Date.now() - started });
        } catch (e) {
          // The whole answer kept, to see what went wrong.
          const kept = path.join(cwd, `bad-answer-${Date.now()}.txt`);
          try {
            fs.writeFileSync(/*turbopackIgnore: true*/ kept, stdout, "utf8");
          } catch {
            // not kept, then
          }
          reject(new NoJsonError(`The Copilot CLI answered without valid JSON (${(e as Error).message}; the answer: ${kept}): ${stdout.trim().slice(0, 300)}`));
        }
      }),
    );
  });
}
