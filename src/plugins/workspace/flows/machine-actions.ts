import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import { nameGranted } from "./permissions";
import type { FieldSpec } from "./types";

/**
 * This computer for flows: a program started (cli.run) or a container run (docker.run) to its end, and what there is to start
 * (machine.status). Each program and each image is granted by its name (permissions.programs, permissions.docker); a program works
 * only in the flow's folders (permissions.fs), a container mounts only those and has no network unless the flow may reach any web
 * address. Neither runs in a dry run. Nothing here names a program: which ones a flow uses is the flow's. Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const strings = (v: unknown, max = 200): string[] => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]).map((x) => (typeof x === "string" ? x : typeof x === "number" || typeof x === "boolean" ? String(x) : JSON.stringify(x))).slice(0, max);
const seconds = (v: unknown, def: number, max: number): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(max, n) : def;
};
/** Environment entries a step adds: names in capitals, values as text — never PATH, never Zeff's own. */
function envOf(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 40)) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(k) || /^(PATH|PATHEXT|ZEFF_.*|NODE_OPTIONS|LD_PRELOAD|DYLD_.*)$/.test(k)) continue;
    out[k] = String(x ?? "").slice(0, 4000);
  }
  return out;
}

const OUTPUT = "{ ok, code, stdout, stderr, ms, timedOut, truncated } — stdout up to 1 MB, stderr up to 100 KB; ok: it ended with code 0 in time";

/** Programs often looked for — what machine.status says about besides the ones a flow was granted. */
const COMMON = ["git", "python", "python3", "node", "ffmpeg", "pandoc", "magick", "tesseract", "yt-dlp", "gh", "curl", "soffice", "rg", "jq", "sqlite3", "docker"];

export const MACHINE_ACTIONS: FlowAction[] = [
  {
    name: "machine.status",
    group: "machine",
    label: "This computer: programs and Docker",
    summary:
      "What this computer offers a flow: its system, whether Docker answers (and its version), and for the programs asked about (names — or a list of common ones: git, python, ffmpeg, pandoc …) whether each is there and where. Reads only.",
    input: [f("programs", "list", { help: "Program names to look for (none: the common ones)" })],
    output: "{ platform, arch, docker: { up, version }, programs: [{ name, found, path, why }] }",
    run: async (i) => {
      const { dockerStatus, findProgram } = await import("@/lib/machine");
      const names = strings(i.programs, 60).filter(Boolean);
      const dk = await dockerStatus();
      return {
        platform: process.platform,
        arch: process.arch,
        docker: dk,
        programs: (names.length ? names : COMMON).map((n) => {
          const p = findProgram(n);
          return { name: n, found: !!p.path, path: p.path, why: "why" in p ? p.why : "" };
        }),
      };
    },
  },
  {
    name: "cli.run",
    group: "machine",
    label: "Start a program on this computer",
    summary:
      "A program of this computer run to its end — by its name (it must be granted under permissions.programs), with its arguments as a list (no shell: nothing in them is read as a command), in a folder the flow may reach (cwd; permissions.fs — without one, an empty folder of its own that is removed afterwards), optionally with stdin and environment entries. It sees none of Zeff's settings or keys. It runs as you: grant only programs you trust; for anything else use docker.run. Never in a dry run.",
    input: [
      f("program", "text", { required: true, help: "Its name: git, ffmpeg, python …" }),
      f("args", "list", { help: "Its arguments, each one entry" }),
      f("cwd", "text", { help: "The folder it works in (one the flow may reach)" }),
      f("stdin", "text", { help: "What it reads on its input" }),
      f("env", "json", { help: "Environment entries: { NAME: value }" }),
      f("timeoutSeconds", "number", { default: 60, help: "At most 900" }),
    ],
    output: OUTPUT,
    writes: true,
    needs: ["programs", "fs"],
    run: async (i, ctx) => {
      const program = String(i.program ?? "").trim();
      if (!program) throw new Error("cli.run: which program? (program)");
      if (!nameGranted(ctx.perms.programs, program)) throw new Error(`This flow may not start “${program.slice(0, 64)}” — grant it under the flow's permissions (programs).`);
      const args = strings(i.args);
      const { inRootOf } = await import("./capabilities");
      const cwd = String(i.cwd ?? "").trim() ? inRootOf(ctx, String(i.cwd), false).path : null;
      if (ctx.dryRun) return { ok: true, code: 0, stdout: "", stderr: "", ms: 0, timedOut: false, truncated: false, dry: true, would: [program, ...args].join(" ") };
      const { cleanEnv, findProgram, runProcess } = await import("@/lib/machine");
      const found = findProgram(program);
      if (found.path === null) throw new Error(found.why);
      const scratch = cwd ? null : fs.mkdtempSync(path.join(os.tmpdir(), "zeff-cli-"));
      try {
        ctx.log(`cli.run ${program} ${args.join(" ").slice(0, 200)}`);
        return await runProcess(found.path, args, { cwd: cwd ?? scratch!, env: cleanEnv(envOf(i.env)), stdin: typeof i.stdin === "string" ? i.stdin : undefined, timeoutMs: seconds(i.timeoutSeconds, 60, 900) * 1000 });
      } finally {
        if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
  {
    name: "docker.run",
    group: "machine",
    label: "Run a container",
    summary:
      "A container of an image granted under permissions.docker run to its end (pulled the first time): command as a list, optionally stdin, mounts of folders the flow may reach ([{ folder, at: '/data', write }] — write only where the flow may change files), workdir, environment entries. Sealed off: no rights, no new privileges, a memory limit, and no network unless network is true — which needs the flow's web permission for any address (*). The way to run tools that aren't on this computer, or code you don't trust. Never in a dry run.",
    input: [
      f("image", "text", { required: true, help: "python:3.12-slim, alpine:3 …" }),
      f("command", "list", { help: "The command and its arguments, each one entry" }),
      f("mounts", "json", { help: "[{ folder, at, write }]" }),
      f("workdir", "text", { help: "Where it starts (default: the first mount, else /)" }),
      f("stdin", "text"),
      f("env", "json", { help: "Environment entries: { NAME: value }" }),
      f("network", "boolean", { help: "May reach the network (needs web: *)" }),
      f("memory", "text", { default: "1g", help: "512m … 8g" }),
      f("timeoutSeconds", "number", { default: 120, help: "At most 1800" }),
    ],
    output: OUTPUT,
    writes: true,
    needs: ["docker", "fs"],
    run: async (i, ctx) => {
      const image = String(i.image ?? "").trim().toLowerCase();
      const { IMAGE_RE, dockerStatus, ensureImage, runProcess } = await import("@/lib/machine");
      if (!IMAGE_RE.test(image)) throw new Error(`docker.run: “${image.slice(0, 60)}” is no image name.`);
      if (!nameGranted(ctx.perms.docker, image)) throw new Error(`This flow may not run the image “${image}” — grant it under the flow's permissions (docker).`);
      const network = i.network === true || i.network === "true";
      if (network && !(ctx.perms.web ?? []).includes("*")) throw new Error("A container with network may reach any address — the flow needs the web permission for any address (*).");
      const { inRootOf } = await import("./capabilities");
      const mounts = (Array.isArray(i.mounts) ? i.mounts : []).slice(0, 8).map((m) => {
        const o = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
        const at = String(o.at ?? "/data").trim();
        if (!/^\/[\w./-]*$/.test(at) || at.split("/").includes("..")) throw new Error(`docker.run: “${at.slice(0, 60)}” is no place in a container (an absolute path like /data).`);
        const write = o.write === true;
        return { folder: inRootOf(ctx, String(o.folder ?? ""), write).path, at, write };
      });
      const memory = /^\d{2,5}[mg]$/i.test(String(i.memory ?? "")) ? String(i.memory).toLowerCase() : "1g";
      const workdir = String(i.workdir ?? "").trim() || mounts[0]?.at || "/";
      if (!/^\/[\w./-]*$/.test(workdir)) throw new Error("docker.run: workdir is an absolute path in the container.");
      const command = strings(i.command);
      if (ctx.dryRun) return { ok: true, code: 0, stdout: "", stderr: "", ms: 0, timedOut: false, truncated: false, dry: true, would: `${image} ${command.join(" ")}`.trim() };
      if (!(await dockerStatus()).up) throw new Error("Docker is not running on this computer.");
      await ensureImage(image, (t) => ctx.log(t.trim()));
      const name = `zflow-${crypto.randomBytes(6).toString("hex")}`;
      const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
      const gid = typeof process.getgid === "function" ? process.getgid() : undefined;
      const args = [
        "run", "--rm", "-i", "--init", "--name", name,
        "--memory", memory, "--cpus", "2", "--pids-limit", "512",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        ...(network ? [] : ["--network", "none"]),
        ...(uid !== undefined && gid !== undefined ? ["--user", `${uid}:${gid}`] : []),
        ...mounts.flatMap((m) => ["-v", `${m.folder}:${m.at}${m.write ? "" : ":ro"}`]),
        "-w", workdir, "-e", "HOME=/tmp",
        ...Object.entries(envOf(i.env)).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
        image, ...command,
      ];
      ctx.log(`docker.run ${image} ${command.join(" ").slice(0, 200)}`);
      const { execFile } = await import("node:child_process");
      // (the docker program itself is Zeff's: it gets Zeff's environment — DOCKER_HOST and the like; the container gets only what -e names)
      return runProcess("docker", args, {
        env: process.env,
        stdin: typeof i.stdin === "string" ? i.stdin : "",
        timeoutMs: seconds(i.timeoutSeconds, 120, 1800) * 1000,
        onTimeout: () => execFile("docker", ["rm", "-f", name], { windowsHide: true }, () => undefined),
      });
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:machine", MACHINE_ACTIONS);
