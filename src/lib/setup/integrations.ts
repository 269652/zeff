import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { SetupTemplate } from "./templates";

/**
 * What a company's setup template mounts: git repositories cloned into `integrations/<name>/` (code that is compiled into Zeff,
 * see docs/integrations.md), and the generated mount files written again. Code from a repository runs inside Zeff, so only a
 * template that ships with this checkout (`setup-templates/`) may ask for it — not one imported or dropped into the data folder.
 */

export type MountResult = { name: string; state: "mounted" | "present" | "skipped" | "failed"; message?: string };

const NAME = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const URL_OK = /^(https:\/\/[\w.-]+\/[\w./~-]+|ssh:\/\/[\w.@-]+(:\d+)?\/[\w./~-]+|[\w.-]+@[\w.-]+:[\w./~-]+)$/;
const root = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "integrations");

/** The integrations of a template, valid ones only. */
export const integrationsOf = (tpl: SetupTemplate) => (tpl.integrations ?? []).filter((i) => NAME.test(i.name) && URL_OK.test(i.url) && (!i.branch || /^[\w./-]{1,100}$/.test(i.branch)));

/** Clones what isn't there yet and writes the mount files. Never throws: what went wrong is in the results. */
export function mountIntegrations(tpl: SetupTemplate): MountResult[] {
  const wanted = integrationsOf(tpl);
  if (!wanted.length) return [];
  if (tpl.source !== "shipped") return wanted.map((i) => ({ name: i.name, state: "skipped" as const, message: "Only a template that ships with Zeff may mount code." }));
  const out: MountResult[] = [];
  for (const i of wanted) {
    const dest = path.join(root(), i.name);
    if (fs.existsSync(dest)) {
      out.push({ name: i.name, state: "present" });
      continue;
    }
    fs.mkdirSync(root(), { recursive: true });
    const r = spawnSync("git", ["clone", "--depth", "1", ...(i.branch ? ["--branch", i.branch] : []), "--", i.url, dest], {
      encoding: "utf8",
      timeout: 180_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=20" },
    });
    if (r.status === 0) out.push({ name: i.name, state: "mounted" });
    else out.push({ name: i.name, state: "failed", message: (r.stderr || r.error?.message || "git clone failed").trim().split("\n").slice(-2).join(" ") });
  }
  if (out.some((o) => o.state === "mounted")) {
    const r = spawnSync(process.execPath, [path.join(/*turbopackIgnore: true*/ process.cwd(), "scripts", "integrations.mjs")], { encoding: "utf8", timeout: 60_000 });
    if (r.status !== 0) out.push({ name: "mount files", state: "failed", message: (r.stderr || "").trim().slice(0, 200) });
  }
  return out;
}
