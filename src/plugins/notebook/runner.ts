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

function killTree(proc: ChildProcess): void {
  if (!proc.pid || proc.exitCode !== null) return;
  if (process.platform === "win32") execFile("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true }, () => undefined);
  else proc.kill("SIGKILL");
}

/** A session's way of starting processes: in a container, or on this computer. */
export function makeContext(lang: KernelLanguage, dir: string, where: Where, image: string, hostProgram: string[] | null, note: (t: string) => void): KernelContext {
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
