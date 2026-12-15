/**
 * A run's tokens, read from its log: every answer of the model (an assistant message) says what it used. A message comes as several
 * events (one per block), so each counts once, by its id — the last word on it. The log is read on from where it was read last, so a
 * long session isn't read whole each time; any process can read it (a session may run in Zeff's work host). Server only.
 */
import fs from "node:fs";
import { logPath } from "./log";

export type RunTokens = { input: number; output: number; cacheRead: number; cacheWrite: number };

const ZERO: RunTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * The tokens a budget counts: what went in new (input, cache written) and what came out — not the cache read again on every call,
 * which is most of a long session and costs a tenth.
 */
export const countedTokens = (u: RunTokens): number => u.input + u.output + u.cacheWrite;

type Read = { offset: number; byMessage: Map<string, RunTokens>; loose: RunTokens };
const reads = ((globalThis as { __zeffRunTokens?: Map<string, Read> }).__zeffRunTokens ??= new Map<string, Read>());

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const add = (a: RunTokens, b: RunTokens): RunTokens => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });

/** The usage an event carries (an assistant message's), or null. */
function usageOf(line: string): { id: string | null; usage: RunTokens } | null {
  if (!line.startsWith("{") || !line.includes('"usage"')) return null;
  try {
    const e = JSON.parse(line) as { type?: string; message?: { id?: unknown; usage?: Record<string, unknown> } };
    const u = e.type === "assistant" ? e.message?.usage : undefined;
    if (!u || typeof u !== "object") return null;
    return {
      id: typeof e.message?.id === "string" ? e.message.id : null,
      usage: { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) },
    };
  } catch {
    return null;
  }
}

/** A run's tokens so far (none without a log). `file`: another log (a test's). */
export function runTokens(runId: number, file: string = logPath(runId)): RunTokens {
  let size = 0;
  try {
    size = fs.statSync(/*turbopackIgnore: true*/ file).size;
  } catch {
    reads.delete(file);
    return { ...ZERO };
  }
  let r = reads.get(file);
  // (a log that got shorter is another one — read anew)
  if (!r || size < r.offset) r = { offset: 0, byMessage: new Map(), loose: { ...ZERO } };
  if (size > r.offset) {
    const fd = fs.openSync(/*turbopackIgnore: true*/ file, "r");
    try {
      const buf = Buffer.alloc(size - r.offset);
      fs.readSync(fd, buf, 0, buf.length, r.offset);
      const text = buf.toString("utf8");
      // (only whole lines: the last one may still be being written)
      const end = text.lastIndexOf("\n");
      if (end >= 0) {
        for (const line of text.slice(0, end).split("\n")) {
          const u = usageOf(line.trim());
          if (!u) continue;
          if (u.id) r.byMessage.set(u.id, u.usage);
          else r.loose = add(r.loose, u.usage);
        }
        r.offset += Buffer.byteLength(text.slice(0, end + 1), "utf8");
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  reads.set(file, r);
  return [...r.byMessage.values()].reduce(add, r.loose);
}
