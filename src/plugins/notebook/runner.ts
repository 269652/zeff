import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { KernelContext, KernelLanguage, Spawned, Where } from "./languages";
import { kernelEnv, networkAllowed, memoryLimit } from "./runtimes";

/**
 * Where a session runs. By default in a Docker container of its own — the language's image, the session's folder mounted as /work,
 * no environment of Zeff in it, no extra rights, a limit of memory, processors and processes — or, when set (or when there is no
 * Docker), as a program on this computer with a cleaned environment. Server only.
 */

/** Whether Docker answers, an image there or pulled: the kernel's (lib/machine), shared with the flows' docker.run. */
export { dockerStatus, ensureImage } from "@/lib/machine";

/** A Docker volume a session mounts besides its folder (a plugin function's, manifest functions[].volume): its name and where it is in the container. */
export type Volume = { name: string; at: string };
export const VOLUME_NAME_RE = /^zeff-fn\.[a-z][a-z0-9-]{0,39}\.[a-z0-9][a-z0-9_.-]{0,40}$/;
export const VOLUME_AT_RE = /^\/opt\/[a-z0-9][a-z0-9_.-]{0,40}$/;

function docker(args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => execFile("docker", args, { windowsHide: true, timeout: 120_000 }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || stderr || err?.message || "") })));
}

/**
 * A volume there before a session mounts it. Made new, it belongs to root: where the container runs as this computer's user (--user, on
 * Linux and macOS), a container of the same image that may do nothing but that (no network, only the right to change owners) hands it to
 * that user first.
 */
export async function ensureVolume(v: Volume, image: string, note: (t: string) => void): Promise<void> {
  if (!VOLUME_NAME_RE.test(v.name) || !VOLUME_AT_RE.test(v.at)) throw new Error(`Not a volume of a function: ${v.name.slice(0, 80)} at ${v.at.slice(0, 60)}`);
  if ((await docker(["volume", "inspect", v.name])).ok) return;
  const made = await docker(["volume", "create", "--label", "zeff=function", v.name]);
  if (!made.ok) throw new Error(`The volume ${v.name} could not be made: ${made.out.trim().slice(0, 300)}`);
  note(`[A volume of its own for ${v.at}: ${v.name} — kept.]\n`);
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  const gid = typeof process.getgid === "function" ? process.getgid() : undefined;
  if (uid === undefined || gid === undefined) return;
  const own = await docker(["run", "--rm", "--network", "none", "--cap-drop", "ALL", "--cap-add", "CHOWN", "--security-opt", "no-new-privileges", "-v", `${v.name}:/v`, "--entrypoint", "chown", image, `${uid}:${gid}`, "/v"]);
  if (!own.ok) {
    await docker(["volume", "rm", v.name]);
    throw new Error(`The volume ${v.name} could not be handed to this computer's user: ${own.out.trim().slice(0, 300)}`);
  }
}

function killTree(proc: ChildProcess): void {
  if (!proc.pid || proc.exitCode !== null) return;
  if (process.platform === "win32") execFile("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true }, () => undefined);
  else proc.kill("SIGKILL");
}

/** A session's way of starting processes: in a container, or on this computer. */
export function makeContext(lang: KernelLanguage, dir: string, where: Where, image: string, hostProgram: string[] | null, note: (t: string) => void, volumes: Volume[] = []): KernelContext {
  fs.mkdirSync(dir, { recursive: true });
  if (where === "host") {
    return {
      dir,
      where,
      program: hostProgram ?? [lang.id],
      path: (file) => `${dir}${dir.endsWith("/") || dir.endsWith("\\") ? "" : process.platform === "win32" ? "\\" : "/"}${file}`,
      note,
      spawn(argv, opts = {}) {
        const child: ChildProcess = spawn(argv[0], argv.slice(1), { cwd: dir, env: kernelEnv(opts.env ?? {}), windowsHide: true, stdio: [opts.stdin ? "pipe" : "ignore", "pipe", "pipe"] });
        return { child, kill: () => killTree(child) };
      },
    };
  }
  return {
    dir,
    where,
    program: lang.docker.program,
    path: (file) => `/work/${file}`,
    note,
    spawn(argv, opts = {}): Spawned {
      const name = `znb-${crypto.randomBytes(6).toString("hex")}`;
      const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
      const gid = typeof process.getgid === "function" ? process.getgid() : undefined;
      const args = [
        "run", "--rm", opts.stdin ? "-i" : "", "--init", "--name", name,
        "-v", `${dir}:/work`, "-w", "/work",
        ...volumes.flatMap((v) => ["-v", `${v.name}:${v.at}`]),
        "--memory", memoryLimit(), "--cpus", "2", "--pids-limit", "512",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        ...(networkAllowed() ? [] : ["--network", "none"]),
        ...(uid !== undefined && gid !== undefined ? ["--user", `${uid}:${gid}`] : []),
        "-e", "HOME=/tmp", "-e", "PYTHONUNBUFFERED=1", "-e", "PYTHONIOENCODING=utf-8", "-e", "MPLBACKEND=Agg",
        ...Object.entries(opts.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
        image, ...argv,
      ].filter((a) => a !== "");
      const child: ChildProcess = spawn("docker", args, { windowsHide: true, stdio: [opts.stdin ? "pipe" : "ignore", "pipe", "pipe"] });
      return { child, kill: () => execFile("docker", ["rm", "-f", name], { windowsHide: true }, () => undefined) };
    },
  };
}
