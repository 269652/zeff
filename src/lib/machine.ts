import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * This computer as a part of Zeff's kit: which programs it has, whether Docker answers, and one careful way to run a program or a
 * container to its end — no shell, a cleaned environment, a time limit, the output kept within bounds, the whole process tree ended
 * when the time is up. The Notebook's sessions, the flows' cli.run / docker.run and the kit's catalog all use this. Server only.
 */

const run = (cmd: string, args: string[], timeout = 15000): Promise<{ ok: boolean; out: string }> =>
  new Promise((resolve) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4_000_000 }, (err, out, errOut) => resolve({ ok: !err, out: `${out}${errOut}`.trim() })));

let docker: { at: number; up: boolean; version: string } | null = null;

/** Whether a Docker daemon answers (looked at every 20 seconds). */
export async function dockerStatus(force = false): Promise<{ up: boolean; version: string }> {
  if (!force && docker && Date.now() - docker.at < 20_000) return docker;
  const r = await run("docker", ["info", "--format", "{{.ServerVersion}}"], 8000);
  docker = { at: Date.now(), up: r.ok && /^\d/.test(r.out), version: r.ok ? r.out.split("\n")[0] : "" };
  return docker;
}

/** A container image's name as Docker takes it. */
export const IMAGE_RE = /^[\w][\w./:@-]{0,200}$/;

/** The image there, or pulled (its progress said to `note`). */
export async function ensureImage(image: string, note: (t: string) => void): Promise<void> {
  if (!IMAGE_RE.test(image)) throw new Error(`Not an image name: ${image.slice(0, 60)}`);
  if ((await run("docker", ["image", "inspect", image], 15000)).ok) return;
  note(`Pulling the image ${image} (the first time only) …\n`);
  await new Promise<void>((resolve, reject) => {
    const p = spawn("docker", ["pull", "--quiet", image], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (c: Buffer) => (err += c.toString()));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`docker pull ${image} failed: ${err.trim().slice(-300)}`))));
  });
  note("Image ready.\n");
}

/** What a program started for Zeff may see of the environment: the system's basics and the toolchains' homes — no tokens, keys or Zeff's own settings. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USERNAME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(\(X86\))?|COMMONPROGRAMFILES(\(X86\))?|OS|NUMBER_OF_PROCESSORS|PROCESSOR_\w+|LANG|LC_\w+|TZ|CARGO_HOME|RUSTUP_HOME|PYTHONHOME|PYTHONPATH|VIRTUAL_ENV|NVM_\w+|NODE_PATH|SSL_CERT_FILE|HTTPS?_PROXY|NO_PROXY)$/i;
  const secret = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE)/i;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && keep.test(k) && !secret.test(k)) env[k] = v;
  return { ...env, ...extra } as unknown as NodeJS.ProcessEnv;
}

/** A program's name as a flow grants it: no folder, no path. */
export const PROGRAM_RE = /^[A-Za-z0-9][\w.+-]{0,63}$/;

export type FoundProgram = { name: string; path: string } | { name: string; path: null; why: string };

/**
 * Where a program is, by its name, on the PATH. On Windows only a real program (.exe, .com) counts: a .cmd or .bat script would need
 * a shell, and a shell reads its arguments as commands — so it is said, not started.
 */
export function findProgram(name: string, env: NodeJS.ProcessEnv = process.env): FoundProgram {
  if (!PROGRAM_RE.test(name)) return { name, path: null, why: `“${name.slice(0, 40)}” is no program name (a name only — no folder).` };
  const dirs = String(env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  const win = process.platform === "win32";
  const exts = win ? (/\.(exe|com)$/i.test(name) ? [""] : [".exe", ".com"]) : [""];
  let script = "";
  for (const d of dirs) {
    for (const ext of exts) {
      const p = path.join(d, name + ext);
      try {
        if (fs.statSync(p).isFile() && (win || (fs.statSync(p).mode & 0o111) !== 0)) return { name, path: p };
      } catch {
        /* not here */
      }
    }
    if (win && !script) for (const ext of [".cmd", ".bat"]) if (fs.existsSync(path.join(d, name + ext))) script = path.join(d, name + ext);
  }
  return { name, path: null, why: script ? `${name} is a script (${path.basename(script)}) — it would need a shell; start the program it runs instead.` : `${name} is not on this computer (not on the PATH).` };
}

function killTree(proc: ChildProcess): void {
  if (!proc.pid || proc.exitCode !== null) return;
  if (process.platform === "win32") execFile("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true }, () => undefined);
  else proc.kill("SIGKILL");
}

export type ProcessResult = { ok: boolean; code: number | null; stdout: string; stderr: string; ms: number; timedOut: boolean; truncated: boolean };

/**
 * A program run to its end, without a shell: what it printed (stdout up to `maxOut` bytes, stderr up to a tenth of it), its exit code,
 * how long it took; past `timeoutMs` it is ended with everything it started (`onTimeout` too — a container is removed by name).
 */
export function runProcess(
  file: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string; timeoutMs: number; maxOut?: number; onTimeout?: () => void },
): Promise<ProcessResult> {
  const max = opts.maxOut ?? 1_000_000;
  const started = Date.now();
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(file, args, { cwd: opts.cwd, env: opts.env ?? cleanEnv(), windowsHide: true, shell: false, stdio: [opts.stdin != null ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ ok: false, code: null, stdout: "", stderr: e instanceof Error ? e.message : String(e), ms: 0, timedOut: false, truncated: false });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outN = 0;
    let errN = 0;
    let truncated = false;
    child.stdout?.on("data", (c: Buffer) => {
      if (outN < max) out.push(c.subarray(0, max - outN));
      else truncated = true;
      outN += c.length;
      if (outN > max) truncated = true;
    });
    child.stderr?.on("data", (c: Buffer) => {
      const cap = Math.max(10_000, Math.floor(max / 10));
      if (errN < cap) err.push(c.subarray(0, cap - errN));
      else truncated = true;
      errN += c.length;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      opts.onTimeout?.();
      killTree(child);
    }, opts.timeoutMs);
    if (opts.stdin != null && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(opts.stdin);
    }
    let settled = false;
    const done = (code: number | null, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stderr = Buffer.concat(err).toString("utf8") + extra;
      resolve({ ok: code === 0 && !timedOut, code, stdout: Buffer.concat(out).toString("utf8"), stderr: timedOut ? `${stderr}\n(ended after ${Math.round(opts.timeoutMs / 1000)} s)`.trim() : stderr, ms: Date.now() - started, timedOut, truncated });
    };
    child.on("error", (e) => done(null, e.message));
    child.on("close", (code) => done(code));
  });
}
