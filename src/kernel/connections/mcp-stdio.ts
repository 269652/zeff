/**
 * The stdio MCP client (kernel): one session — the server spawned, initialized — in which any number of tools are called; used by the
 * drivers, the sync steps and every plugin that talks to an MCP server (Jira's, the automation drivers'). Pure JSON-RPC, no LLM. Server only.
 */
import { spawn } from "node:child_process";
import { ABORTED, onAbort } from "@/lib/abort";
import { t } from "@/lib/i18n/server";
import { resolveBareCommand } from "@/lib/prerequisites-shared";

/** What to add to "cannot start": a program that isn't installed (ENOENT) — the config may bring its own hint (`notFoundHint`). */
export function notFoundHint(command: string, e: unknown, own?: (command: string) => string): string {
  if ((e as { code?: string })?.code !== "ENOENT") return "";
  return own ? own(command) : ` ${t("The program \"{command}\" was not found — install it, or give its full path.", { command })}`;
}

export type McpStdioConfig = {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** Name used in error messages, e.g. "Chrono" (default "MCP server"). */
  label?: string;
  /** What to add when the program isn't installed (default: say so, give its full path). */
  notFoundHint?: (command: string) => string;
  /** Each line it writes to stderr, as it comes (a driver's step log into the server's log). */
  onStderrLine?: (line: string) => void;
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id?: number | string;
  result?: unknown;
  error?: { code: number; message: string };
};

/** A tool caller bound to an open MCP session. Returns the raw tools/call result envelope. */
export type ToolCaller = (toolName: string, args: Record<string, unknown>) => Promise<unknown>;

/**
 * Open one stdio MCP session (spawn + initialize handshake), run `body` with a
 * `call` function that can invoke any number of tools over the same process, then
 * shut the server down. Pure JSON-RPC over stdin/stdout — no LLM involved. This
 * amortizes the server's cold start (~30s) across many calls (e.g. board sync).
 */
export function runStdioSession<T>(
  config: McpStdioConfig,
  body: (call: ToolCaller) => Promise<T>,
  timeoutMs = 150000,
): Promise<T> {
  const label = config.label ?? t("MCP server");
  return new Promise<T>((resolve, reject) => {
    let child;
    try {
      child = spawn(resolveBareCommand(config.command), config.args, {
        env: { ...process.env, ...config.env },
        cwd: config.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
      });
    } catch (e) {
      reject(new Error(t("Cannot start the {label} (\"{command}\"): {error}", { label, command: config.command, error: (e as Error).message }) + notFoundHint(config.command, e, config.notFoundHint)));
      return;
    }

    let stderr = "";
    let buffer = "";
    let settled = false;
    let nextId = 1;
    const pending = new Map<number, (r: JsonRpcResponse) => void>();

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopListening();
      try {
        child.kill();
      } catch {
        // ignore
      }
      fn();
    };
    const fail = (msg: string) => finish(() => reject(new Error(msg)));
    // The sync it's part of stopped: the driver with it.
    const stopListening = onAbort(() => fail(ABORTED));
    const timer = setTimeout(
      // (the END of what it said: where it was when the time ran out)
      () => fail(`${t("{label} timed out after {ms}ms.", { label, ms: timeoutMs })}${stderr ? ` stderr: …${stderr.slice(-600)}` : ""}`),
      timeoutMs,
    );

    child.on("error", (e) => fail(t("Cannot start the {label} (\"{command}\"): {error}", { label, command: config.command, error: e.message }) + notFoundHint(config.command, e, config.notFoundHint)));
    // The driver gone mid-session (crashed, not on PATH): writing to it fails here — not as an
    // uncaught EPIPE that takes the server down.
    child.stdin.on("error", (e) => fail(`${t("{label}: its input closed ({error}).", { label, error: e.message })}${stderr ? ` stderr: ${stderr.slice(0, 400)}` : ""}`));
    let partial = "";
    child.stderr.on("data", (d) => {
      const s = d.toString();
      // (kept bounded: a long run's step log — the last 20 000 characters)
      stderr = (stderr + s).slice(-20000);
      if (config.onStderrLine) {
        const lines = (partial + s).split(/\r?\n/);
        partial = lines.pop() ?? "";
        for (const l of lines) if (l.trim()) config.onStderrLine(l);
      }
    });
    child.stdout.on("data", (d) => {
      buffer += d.toString();
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let msg: JsonRpcResponse;
        try {
          msg = JSON.parse(line);
        } catch {
          continue; // ignore non-JSON log lines
        }
        if (msg.id !== undefined && pending.has(Number(msg.id))) {
          const resolveFn = pending.get(Number(msg.id))!;
          pending.delete(Number(msg.id));
          resolveFn(msg);
        }
      }
    });
    child.on("exit", (code) => {
      if (!settled) fail(`${t("{label} exited early (code {code}).", { label, code })}${stderr ? ` stderr: ${stderr.slice(0, 400)}` : ""}`);
    });

    const send = (method: string, params?: unknown): Promise<JsonRpcResponse> => {
      const id = nextId++;
      const p = new Promise<JsonRpcResponse>((res) => pending.set(id, res));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return p;
    };
    const notify = (method: string, params?: unknown) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    };

    const call: ToolCaller = async (toolName, args) => {
      const res = await send("tools/call", { name: toolName, arguments: args });
      if (res.error) throw new Error(t("tool \"{tool}\" returned an error: {error}", { tool: toolName, error: res.error.message }));
      // A tool can also report failure via isError on the result envelope.
      const result = res.result as Record<string, unknown> | undefined;
      if (result?.isError) {
        const content = Array.isArray(result.content) ? (result.content as Record<string, unknown>[]) : [];
        const text = content.map((c) => (typeof c.text === "string" ? c.text : "")).filter(Boolean).join(" ");
        throw new Error(`tool "${toolName}": ${text || t("returned an error")}`);
      }
      return res.result;
    };

    (async () => {
      const init = await send("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "zeff", version: "0.1.0" },
      });
      if (init.error) return fail(t("{label} initialize failed: {error}", { label, error: init.error.message }));
      notify("notifications/initialized");
      const out = await body(call);
      finish(() => resolve(out));
    })().catch((e) => fail(`${label}: ${(e as Error).message}`));
  });
}

/** Some servers wrap the payload as `{ result: "<json string>" }` — unwrap it. */
function unwrap(v: unknown): unknown {
  if (v && typeof v === "object" && "result" in (v as Record<string, unknown>)) {
    const inner = (v as Record<string, unknown>).result;
    if (typeof inner === "string") {
      try {
        return JSON.parse(inner);
      } catch {
        return inner;
      }
    }
    return inner;
  }
  return v;
}

/**
 * A driver's answer as data: a text that is no JSON is its error message ("Error: Teams shows its sign-in page …") — thrown as it is, so the
 * sync says what is wrong (and a sign-in request can be raised/cleared by it), not "Unexpected token 'E' … is not valid JSON".
 */
export function driverJson(out: unknown): unknown {
  if (typeof out !== "string") return out;
  const s = out.trim();
  if (/^[[{]/.test(s)) return JSON.parse(s);
  throw new Error(s.replace(/^Error:s*/i, "").slice(0, 300) || "The driver answered with nothing readable.");
}

/** Extract usable JSON (or text) from an MCP tools/call result envelope. */
export function resultToPayload(result: unknown): unknown {
  if (result && typeof result === "object") {
    const r = result as Record<string, unknown>;
    if (r.structuredContent !== undefined) return unwrap(r.structuredContent);
    if (Array.isArray(r.content)) {
      for (const c of r.content as Record<string, unknown>[]) {
        if (c.type === "text" && typeof c.text === "string") {
          try {
            return unwrap(JSON.parse(c.text));
          } catch {
            return c.text;
          }
        }
        if (c.resource) return c.resource;
      }
    }
  }
  return result;
}
