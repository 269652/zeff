import { execFile, spawn } from "node:child_process";

/**
 * Running a worker program's own MCP commands (`claude mcp …`, `copilot mcp …`) for the MCP popover — never in a shell, its output
 * kept to what is asked. Server only.
 */

/** Not a session nested in another one (when Zeff itself was started from an agent). */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return env;
}

/** A program as it is started: a script (.js) runs with node. */
const how = (cli: string, args: string[]) => (/\.(c|m)?js$/i.test(cli) ? { file: process.execPath, args: [cli, ...args] } : { file: cli, args });

/** Its output (stdout and stderr together, the way the program prints it); rejects with what it said when it fails. */
export function runCli(cli: string, args: string[], cwd: string, timeoutMs = 60000): Promise<string> {
  const h = how(cli, args);
  return new Promise((resolve, reject) => {
    execFile(/*turbopackIgnore: true*/ h.file, h.args, { cwd, env: cleanEnv(), timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = `${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`.trim();
      if (err) reject(new Error((out || err.message).slice(0, 800)));
      else resolve(out);
    });
  });
}

/**
 * A sign-in started and left to run: the program opens the browser on this computer and waits for it (at most `timeoutMs`) — the popover
 * checks again afterwards.
 */
/**
 * A program that signs in only where you see it (its own interactive session: Copilot's `/mcp auth …`): opened in a window of its own on
 * this computer, left to you — you close it when the browser said yes. Windows; elsewhere it says how.
 */
export function openCliWindow(cli: string, args: string[], cwd: string, title: string): void {
  if (process.platform !== "win32") throw new Error(`Open a terminal and run: ${[cli, ...args].join(" ")}`);
  const h = how(cli, args);
  // (cmd's start: the first quoted argument is the window's title — so the title always has a space and is quoted)
  const child = spawn(/*turbopackIgnore: true*/ "cmd.exe", ["/c", "start", `${title} `, h.file, ...h.args], { cwd, env: cleanEnv(), stdio: "ignore", detached: true, windowsHide: false });
  child.unref();
}

export function startCli(cli: string, args: string[], cwd: string, timeoutMs = 5 * 60000): void {
  const h = how(cli, args);
  const child = spawn(/*turbopackIgnore: true*/ h.file, h.args, { cwd, env: cleanEnv(), stdio: "ignore", windowsHide: true });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  child.on("exit", () => clearTimeout(timer));
  child.on("error", () => clearTimeout(timer));
}
