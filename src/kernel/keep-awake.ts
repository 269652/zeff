import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { accountDir, DEFAULT_ACCOUNT } from "@/kernel/storage/accounts";

/**
 * Communications mode: while it is on, this computer doesn't go to sleep by itself — Teams, mail, the automation Chrome and the syncs
 * keep running, and you stay reachable. The screen may still turn off, and closing the lid still puts it to sleep (the computer's
 * own lid setting). One for the whole computer (not per account): kept in the data folder, so it is on again after Zeff restarts.
 * A small helper process holds the computer awake and ends with Zeff:
 * - Windows: PowerShell asks SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
 * - macOS: caffeinate -i;
 * - Linux: systemd-inhibit (sleep and idle).
 * Server only (the web server: the one the header's button asks).
 */

export type CommsMode = { on: boolean; since: string | null; /** The helper holds the computer awake right now. */ awake: boolean; /** This computer can be kept awake (a helper for it exists). */ supported: boolean };

const g = globalThis as { __zeffKeepAwake?: ChildProcess | null };
const file = () => path.join(accountDir(DEFAULT_ACCOUNT), "comms-mode.json");

function stored(): { on: boolean; since: string | null } {
  try {
    const v = JSON.parse(fs.readFileSync(file(), "utf8")) as { on?: unknown; since?: unknown };
    return { on: v.on === true, since: typeof v.since === "string" ? v.since : null };
  } catch {
    return { on: false, since: null };
  }
}

const supported = (): boolean => process.platform === "win32" || process.platform === "darwin" || process.platform === "linux";
const alive = (c: ChildProcess | null | undefined): c is ChildProcess => !!c && c.exitCode === null && c.signalCode === null && !c.killed;

/** The helper that holds this computer awake: it ends by itself when Zeff's process does. */
function helper(): ChildProcess | null {
  const pid = process.pid;
  const opts = { stdio: "ignore" as const, windowsHide: true };
  if (process.platform === "win32") {
    const script = [
      "$k = Add-Type -Name Awake -Namespace Zeff -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'",
      // ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x1), said again every 30 s while Zeff runs
      `while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { [void]$k::SetThreadExecutionState([uint32]2147483649); Start-Sleep -Seconds 30 }`,
    ].join("; ");
    return spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script], opts);
  }
  if (process.platform === "darwin") return spawn("caffeinate", ["-i", "-w", String(pid)], opts);
  if (process.platform === "linux") return spawn("systemd-inhibit", ["--what=sleep:idle", "--who=Zeff", "--why=Communications mode", "--mode=block", "tail", `--pid=${pid}`, "-f", "/dev/null"], opts);
  return null;
}

function holdAwake(): boolean {
  if (alive(g.__zeffKeepAwake)) return true;
  try {
    const c = helper();
    if (!c) return false;
    c.on("error", (e) => {
      console.error("[communications mode] the helper didn't start:", e.message);
      if (g.__zeffKeepAwake === c) g.__zeffKeepAwake = null;
    });
    c.on("exit", () => {
      if (g.__zeffKeepAwake === c) g.__zeffKeepAwake = null;
    });
    c.unref();
    g.__zeffKeepAwake = c;
    return true;
  } catch (e) {
    console.error("[communications mode] the helper didn't start:", e instanceof Error ? e.message : e);
    return false;
  }
}

function letSleep(): void {
  const c = g.__zeffKeepAwake;
  g.__zeffKeepAwake = null;
  if (alive(c)) c.kill();
}

export function commsMode(): CommsMode {
  const s = stored();
  return { ...s, awake: alive(g.__zeffKeepAwake), supported: supported() };
}

/** Communications mode switched on or off — kept, and the computer held awake (or let sleep) at once. */
export function setCommsMode(on: boolean): CommsMode {
  const since = on ? new Date().toISOString() : null;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify({ on, since }));
  if (on) holdAwake();
  else letSleep();
  return commsMode();
}

/** At Zeff's start: on as it was left (the computer held awake again). */
export function resumeCommsMode(): void {
  if (stored().on) holdAwake();
}
