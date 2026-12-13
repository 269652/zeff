import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { accountDir, DEFAULT_ACCOUNT } from "@/kernel/storage/accounts";

/**
 * Communications mode: while it is on, this computer doesn't go to sleep by itself — Teams, mail, the automation Chrome and the syncs
 * keep running, and you stay reachable. The screen may still turn off — except on a Windows computer with Modern Standby (most laptops
 * now): it goes to sleep as soon as its screen turns off by itself, whatever else asks it to stay awake, so there the screen stays on
 * too (lock it with Win+L when you leave). Closing the lid still puts it to sleep (the computer's own lid setting). One for the whole computer (not per account): kept in the data folder, so it is on again after Zeff restarts.
 * A small helper process holds the computer awake and ends with Zeff:
 * - Windows: PowerShell asks SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED), with ES_DISPLAY_REQUIRED when the computer has
 *   Modern Standby (GetPwrCapabilities' AoAc);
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
      "$k = Add-Type -Name Awake -Namespace Zeff -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f); [DllImport(\"powrprof.dll\")] [return: MarshalAs(UnmanagedType.U1)] public static extern bool GetPwrCapabilities(byte[] c);'",
      // (Modern Standby: SYSTEM_POWER_CAPABILITIES.AoAc, its 21st byte — the screen turning off by itself is sleep there, so it stays on)
      "$c = New-Object byte[] 128; $aoac = $k::GetPwrCapabilities($c) -and $c[20] -ne 0",
      // ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x1), with Modern Standby | ES_DISPLAY_REQUIRED (0x2); said again every 30 s while Zeff runs
      "$f = if ($aoac) { [uint32]2147483651 } else { [uint32]2147483649 }",
      `while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { [void]$k::SetThreadExecutionState($f); Start-Sleep -Seconds 30 }`,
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
