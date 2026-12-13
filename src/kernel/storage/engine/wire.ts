import fs from "node:fs";
import path from "node:path";
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";

/**
 * A synchronous connection to PostgreSQL: one request, its answer. The connection is made in a thread of its own (scripts/pg-wire.mjs).
 * Where the system lets it (Linux, macOS; no TLS) this thread then writes to and reads from the socket itself, waiting in the read — a
 * third of the time, a tenth on a busy computer. Elsewhere that thread does, and this one sleeps until the answer is there. Below: PostgreSQL's wire protocol (version 3), as much of it as Zeff uses — prepared
 * statements with text values, simple queries. Server only.
 */

export type PgConfig = { host: string; port: number; user: string; password?: string; database: string; ssl?: boolean | { rejectUnauthorized: boolean } };
export type Field = { name: string; oid: number };
/** One statement's outcome: its rows as they came (decoded when asked for), how many rows it touched. */
export type Reply = { fields: Field[] | null; paramOids: number[] | null; rows: Buffer[]; tags: string[]; error: PgError | null; status: "I" | "T" | "E" };
/** A value for a `?`. */
export type Param = string | number | bigint | Buffer | Uint8Array | null | undefined;

export class PgError extends Error {
  constructor(
    message: string,
    readonly sqlState: string,
    readonly detail?: string,
    readonly constraint?: string,
    readonly position?: number,
    readonly table?: string,
    readonly column?: string,
  ) {
    super(message);
    this.name = "PgError";
  }
}

/** How long a request may take at most (the server ends a statement long before: `statement_timeout`) before its thread counts as dead. */
const REQUEST_TIMEOUT_MS = 15 * 60_000;
const CONNECT_TIMEOUT_MS = 60_000;

type Answer = { bytes?: Uint8Array; epoch?: number; /** The socket, for this thread to use itself. */ fd?: number; error?: { message: string; code?: string }; reconnected?: true; closed?: true };

/** The thread with the sockets — one for the whole process, however many accounts. */
class Wire {
  private worker: Worker;
  private port: MessagePort;
  private flag = new Int32Array(new SharedArrayBuffer(4));

  constructor() {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ process.cwd(), "scripts", "pg-wire.mjs"), {
      workerData: { port: port2, flag: this.flag.buffer, connectTimeoutMs: CONNECT_TIMEOUT_MS, direct: process.env.ZEFF_PG_DIRECT !== "off" },
      transferList: [port2],
      execArgv: [], // (none of this process's loaders: the thread is plain JavaScript)
    });
    // Neither keeps the process alive.
    this.worker.unref();
    port1.unref();
    this.worker.on("error", () => {
      if (shared.__zeffPgWire === this) shared.__zeffPgWire = undefined;
    });
  }

  ask(message: object, transfer: ArrayBuffer[] = []): Answer {
    // (an answer left from a request that was given up on)
    while (receiveMessageOnPort(this.port));
    this.port.postMessage(message, transfer);
    const until = Date.now() + REQUEST_TIMEOUT_MS;
    for (;;) {
      const seen = Atomics.load(this.flag, 0);
      const got = receiveMessageOnPort(this.port);
      if (got) return got.message as Answer;
      if (Atomics.wait(this.flag, 0, seen, Math.max(1, until - Date.now())) === "timed-out" && Date.now() >= until) {
        if (shared.__zeffPgWire === this) shared.__zeffPgWire = undefined;
        void this.worker.terminate();
        return { error: { message: "PostgreSQL did not answer.", code: "08006" } };
      }
    }
  }
}

const shared = globalThis as unknown as { __zeffPgWire?: Wire; __zeffPgConns?: number };
const wire = (): Wire => (shared.__zeffPgWire ??= new Wire());

/** A connection's socket, used by this thread: blocking writes and reads. Throws when the connection is gone. */
class Socket {
  private buf: Buffer = Buffer.allocUnsafeSlow(64 * 1024);
  private len = 0;
  private ino: number;
  usedAt = Date.now();

  constructor(readonly fd: number) {
    this.ino = fs.fstatSync(fd).ino;
  }

  ask(bytes: Uint8Array): Uint8Array {
    // (the number of a socket that was closed may be another file's by now: never written to)
    if (fs.fstatSync(this.fd).ino !== this.ino) throw new Error("not the socket any more");
    for (let at = 0; at < bytes.length; ) at += fs.writeSync(this.fd, bytes, at);
    let next = 0; // where the next message starts
    for (;;) {
      while (this.len >= next + 5) {
        const end = next + 1 + this.buf.readInt32BE(next + 1);
        if (end > this.len) break;
        const type = this.buf[next];
        next = end;
        if (type !== 0x5a) continue;
        const out = new Uint8Array(next);
        out.set(this.buf.subarray(0, next));
        this.buf.copy(this.buf, 0, next, this.len);
        this.len -= next;
        if (!this.len && this.buf.length > 8 * 1024 * 1024) this.buf = Buffer.allocUnsafeSlow(64 * 1024);
        this.usedAt = Date.now();
        return out;
      }
      if (this.len === this.buf.length) {
        const bigger = Buffer.allocUnsafeSlow(this.buf.length * 2);
        this.buf.copy(bigger, 0, 0, this.len);
        this.buf = bigger;
      }
      const n = fs.readSync(this.fd, this.buf, this.len, this.buf.length - this.len, null);
      if (!n) throw new Error("closed");
      this.len += n;
    }
  }
}

// ── writing requests ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Bytes put together in a buffer that is used again and again; `take` hands out a copy of its own (it goes to the other thread). */
class Writer {
  private buf = Buffer.allocUnsafeSlow(64 * 1024);
  private at = 0;
  private room(n: number) {
    if (this.at + n <= this.buf.length) return;
    const bigger = Buffer.allocUnsafeSlow(Math.max(this.buf.length * 2, this.at + n));
    this.buf.copy(bigger, 0, 0, this.at);
    this.buf = bigger;
  }
  start(type: string): number {
    this.room(5);
    this.buf[this.at] = type.charCodeAt(0);
    this.at += 5;
    return this.at - 4;
  }
  end(mark: number) {
    this.buf.writeInt32BE(this.at - mark, mark);
  }
  char(c: string) {
    this.room(1);
    this.buf[this.at++] = c.charCodeAt(0);
  }
  int16(n: number) {
    this.room(2);
    this.buf.writeInt16BE(n, this.at);
    this.at += 2;
  }
  int32(n: number) {
    this.room(4);
    this.buf.writeInt32BE(n, this.at);
    this.at += 4;
  }
  cstr(s: string) {
    const n = Buffer.byteLength(s);
    this.room(n + 1);
    this.buf.write(s, this.at);
    this.at += n;
    this.buf[this.at++] = 0;
  }
  text(s: string) {
    const n = Buffer.byteLength(s);
    this.room(n + 4);
    this.buf.writeInt32BE(n, this.at);
    this.buf.write(s, this.at + 4);
    this.at += n + 4;
  }
  bytes(b: Uint8Array) {
    this.room(b.length + 4);
    this.buf.writeInt32BE(b.length, this.at);
    this.buf.set(b, this.at + 4);
    this.at += b.length + 4;
  }
  raw(b: Uint8Array) {
    this.room(b.length);
    this.buf.set(b, this.at);
    this.at += b.length;
  }
  /** … or shows them: good until the next ones are put together. */
  view(): Uint8Array {
    const out = this.buf.subarray(0, this.at);
    this.at = 0;
    if (this.buf.length > 4 * 1024 * 1024) this.buf = Buffer.allocUnsafeSlow(64 * 1024);
    return out;
  }
  take(): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(this.at);
    out.set(this.buf.subarray(0, this.at));
    this.at = 0;
    if (this.buf.length > 4 * 1024 * 1024) this.buf = Buffer.allocUnsafeSlow(64 * 1024);
    return out;
  }
}
const w = new Writer();

export const OID = { bool: 16, bytea: 17, int8: 20, int2: 21, int4: 23, text: 25, oid: 26, float4: 700, float8: 701, unknown: 705, numeric: 1700 } as const;

function parseMsg(name: string, sql: string, oids: number[]) {
  const m = w.start("P");
  w.cstr(name);
  w.cstr(sql);
  w.int16(oids.length);
  for (const o of oids) w.int32(o);
  w.end(m);
}
function describeMsg(name: string) {
  const m = w.start("D");
  w.char("S");
  w.cstr(name);
  w.end(m);
}
function bindMsg(name: string, params: readonly Param[]) {
  const m = w.start("B");
  w.cstr("");
  w.cstr(name);
  w.int16(params.length);
  for (const p of params) w.int16(p instanceof Uint8Array ? 1 : 0);
  w.int16(params.length);
  for (const p of params) {
    if (p === null || p === undefined) w.int32(-1);
    else if (p instanceof Uint8Array) w.bytes(p);
    // (PostgreSQL's text holds no NUL character; SQLite's does — scraped pages bring one now and then)
    else if (typeof p === "string") w.text(p.includes("\0") ? p.replaceAll("\0", "") : p);
    else w.text(Object.is(p, -0) ? "0" : String(p));
  }
  w.int16(0);
  w.end(m);
}
function executeMsg(maxRows: number) {
  const m = w.start("E");
  w.cstr("");
  w.int32(maxRows);
  w.end(m);
}
function closeMsg(name: string) {
  const m = w.start("C");
  w.char("S");
  w.cstr(name);
  w.end(m);
}
function syncMsg() {
  w.end(w.start("S"));
}

// ── reading answers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

function readError(b: Buffer, from: number, to: number): PgError {
  const f: Record<string, string> = {};
  let i = from;
  while (i < to && b[i] !== 0) {
    const k = String.fromCharCode(b[i]);
    const end = b.indexOf(0, i + 1);
    f[k] = b.toString("utf8", i + 1, end);
    i = end + 1;
  }
  return new PgError(f.M ?? "PostgreSQL error", f.C ?? "XX000", f.D, f.n, f.P ? Number(f.P) : undefined, f.t, f.c);
}

function readReply(bytes: Uint8Array): Reply {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Reply = { fields: null, paramOids: null, rows: [], tags: [], error: null, status: "I" };
  let i = 0;
  while (i + 5 <= b.length) {
    const type = b[i];
    const end = i + 1 + b.readInt32BE(i + 1);
    const at = i + 5;
    switch (type) {
      case 0x44: // D: a row
        out.rows.push(b.subarray(at, end));
        break;
      case 0x54: { // T: the columns
        const n = b.readInt16BE(at);
        const fields: Field[] = [];
        let p = at + 2;
        for (let k = 0; k < n; k++) {
          const z = b.indexOf(0, p);
          fields.push({ name: b.toString("utf8", p, z), oid: b.readUInt32BE(z + 7) });
          p = z + 19;
        }
        out.fields = fields;
        break;
      }
      case 0x74: { // t: the parameters' types
        const n = b.readInt16BE(at);
        out.paramOids = Array.from({ length: n }, (_, k) => b.readUInt32BE(at + 2 + k * 4));
        break;
      }
      case 0x43: // C: done
        out.tags.push(b.toString("utf8", at, end - 1));
        break;
      case 0x73: // s: the portal has more rows (a limit was given)
        out.tags.push("SELECT");
        break;
      case 0x49: // I: an empty statement
        out.tags.push("");
        break;
      case 0x45: // E
        out.error ??= readError(b, at, end);
        break;
      case 0x5a: // Z
        out.status = String.fromCharCode(b[at]) as Reply["status"];
        break;
    }
    i = end;
  }
  return out;
}

// (Buffer's own, quicker than toString with its checks; its types leave them out)
type Slices = { latin1Slice(from: number, to: number): string; utf8Slice(from: number, to: number): string };
const latin1 = (b: Buffer, from: number, to: number): string => (b as unknown as Slices).latin1Slice(from, to);
const utf8 = (b: Buffer, from: number, to: number): string => (b as unknown as Slices).utf8Slice(from, to);

/** One value as JavaScript has it from SQLite: numbers, texts, bytes, null (true and false are 1 and 0). */
function decode(b: Buffer, from: number, to: number, oid: number): unknown {
  switch (oid) {
    case OID.int8:
    case OID.int4:
    case OID.int2:
    case OID.oid: {
      // (small whole numbers, digit by digit: by far the most common value)
      let n = 0;
      let i = from;
      const neg = b[from] === 0x2d;
      if (neg) i++;
      if (to - i > 15) return Number(latin1(b, from, to));
      for (; i < to; i++) n = n * 10 + b[i] - 48;
      return neg ? -n : n;
    }
    case OID.float8:
    case OID.float4:
    case OID.numeric:
      return Number(latin1(b, from, to));
    case OID.bool:
      return b[from] === 0x74 ? 1 : 0;
    case OID.bytea:
      return Buffer.from(latin1(b, from + 2, to), "hex");
    default:
      return utf8(b, from, to);
  }
}

/** A row's values, in the columns' order. */
export function rowValues(row: Buffer, fields: Field[]): unknown[] {
  const out = new Array<unknown>(fields.length);
  let p = 2;
  for (let k = 0; k < fields.length; k++) {
    const n = row.readInt32BE(p);
    p += 4;
    if (n < 0) out[k] = null;
    else {
      out[k] = decode(row, p, p + n, fields[k].oid);
      p += n;
    }
  }
  return out;
}

/** A row's values as PostgreSQL wrote them. */
export function rowTexts(row: Buffer): (string | null)[] {
  const count = row.readInt16BE(0);
  const out = new Array<string | null>(count);
  let p = 2;
  for (let k = 0; k < count; k++) {
    const n = row.readInt32BE(p);
    p += 4;
    out[k] = n < 0 ? null : utf8(row, p, p + n);
    if (n > 0) p += n;
  }
  return out;
}

// ── a connection ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A statement prepared on the server under a name. */
export type Prepared = { name: string; fields: Field[] | null; paramOids: number[] };

const PREPARED_MAX = 400;
/** A socket not used for this long may be gone without this process knowing. */
const IDLE_MS = 500;
/** "Sync", "Terminate": a message each, of nothing but its type. */
const SYNC = Uint8Array.from([0x53, 0, 0, 0, 4]);
const GOODBYE = Uint8Array.from([0x58, 0, 0, 0, 4]);

export class SyncConnection {
  private id = `c${(shared.__zeffPgConns = (shared.__zeffPgConns ?? 0) + 1)}`;
  private epoch = 0;
  private names = 0;
  /** What is prepared on the server, the one used longest ago first. */
  private prepared = new Map<string, Prepared>();
  status: Reply["status"] = "I";
  /** The connection was lost in a transaction: until that is ended, nothing more runs — it would run outside of it, its first half gone. */
  private lost = false;
  private socket: Socket | null = null;

  constructor(
    private config: PgConfig,
    private setup: string,
  ) {}

  /** In a transaction (begun and not yet ended). */
  get inTransaction(): boolean {
    return this.lost || this.status !== "I";
  }

  /** The transaction that was lost with its connection, ended; whether there was one. */
  endLost(): boolean {
    const was = this.lost;
    this.lost = false;
    return was;
  }

  /** The bytes put together so far, sent; the answer. */
  private send(build: () => void, retry = true): Reply {
    if (this.lost) throw new PgError("The connection to PostgreSQL was lost in this transaction: it was rolled back.", "08006");
    for (let attempt = 0; ; attempt++) {
      build();
      const a = this.exchange(retry);
      if (a.epoch !== undefined && a.epoch !== this.epoch) {
        this.epoch = a.epoch;
        this.prepared.clear();
      }
      if (a.reconnected) {
        if (attempt > 3) throw new PgError("The connection to PostgreSQL keeps being lost.", "08006");
        continue;
      }
      if (a.error) {
        const wasInTx = this.inTransaction;
        this.status = "I";
        this.lost = wasInTx;
        this.prepared.clear();
        // Lost between two statements (PostgreSQL restarted): a read may simply be asked again.
        if (retry && !wasInTx && attempt === 0 && a.error.code === "08006") continue;
        throw new PgError(a.error.message || "PostgreSQL can't be reached.", a.error.code ?? "08006");
      }
      const r = readReply(a.bytes!);
      this.status = r.status;
      return r;
    }
  }

  /** The bytes put together, sent on the way there is. */
  private exchange(repeatable: boolean): Answer {
    // Unused for a while it may be gone (PostgreSQL restarted). What may be asked again is simply sent; of the rest it couldn't be told
    // afterwards whether it was done — so first an empty question, and a new connection where that isn't answered.
    if (this.socket && !repeatable && Date.now() - this.socket.usedAt > IDLE_MS) {
      try {
        this.socket.ask(SYNC);
      } catch {
        const gone = this.drop();
        if (this.inTransaction) return w.view(), gone;
      }
    }
    if (this.socket) {
      try {
        return { bytes: this.socket.ask(w.view()), epoch: this.epoch };
      } catch {
        return this.drop();
      }
    }
    const bytes = w.take();
    const a = wire().ask({ conn: this.id, config: this.config, setup: this.setup, bytes, inTx: this.inTransaction, epoch: this.epoch }, [bytes.buffer]);
    if (a.fd !== undefined) this.socket = new Socket(a.fd);
    return a;
  }

  private drop(): Answer {
    this.socket = null;
    wire().ask({ conn: this.id, drop: true });
    return { error: { message: "The connection to PostgreSQL was lost.", code: "08006" }, epoch: this.epoch };
  }

  /** SQL without values — one or several statements. */
  simple(sql: string, retry = false): Reply {
    return this.send(() => {
      const m = w.start("Q");
      w.cstr(sql);
      w.end(m);
    }, retry);
  }

  /**
   * A statement run with its values — prepared the first time, and kept prepared. Inside a transaction it stands between a savepoint and its
   * release: in PostgreSQL an error ends the whole transaction, in SQLite only the statement — and Zeff is written for the latter.
   */
  run(sql: string, params: readonly Param[], oids: number[], opts: { maxRows?: number; read?: boolean } = {}): { reply: Reply; fields: Field[] | null; paramOids: number[] } {
    const key = oids.length ? `${oids.join(",")}|${sql}` : sql;
    const guard = this.status === "T";
    let fresh: string | null = null;
    const reply = this.send(() => {
      fresh = null;
      if (guard) this.control("SAVEPOINT zeff_s");
      const hit = this.prepared.get(key);
      let name: string;
      if (hit) {
        name = hit.name;
        this.prepared.delete(key);
        this.prepared.set(key, hit);
      } else {
        name = fresh = `z${++this.names}`;
        if (this.prepared.size >= PREPARED_MAX) {
          const [oldKey, old] = this.prepared.entries().next().value!;
          this.prepared.delete(oldKey);
          closeMsg(old.name);
        }
        parseMsg(name, sql, oids);
        describeMsg(name);
      }
      bindMsg(name, params);
      executeMsg(opts.maxRows ?? 0);
      if (guard) this.control("RELEASE zeff_s");
      syncMsg();
    }, !!opts.read);
    if (reply.error) {
      if (guard && this.status === "E") {
        this.simple("ROLLBACK TO SAVEPOINT zeff_s; RELEASE SAVEPOINT zeff_s");
      }
      if (fresh) this.prepared.delete(key);
      throw reply.error;
    }
    if (fresh) this.prepared.set(key, { name: fresh, fields: reply.fields, paramOids: reply.paramOids ?? [] });
    const p = this.prepared.get(key)!;
    if (guard) reply.tags = reply.tags.slice(1, -1);
    return { reply, fields: p.fields, paramOids: p.paramOids };
  }

  /** Rows into a table: `COPY … FROM STDIN` and what it reads (PostgreSQL's text format). */
  copyIn(sql: string, data: Buffer): Reply {
    return this.send(() => {
      let m = w.start("Q");
      w.cstr(sql);
      w.end(m);
      for (let i = 0; i < data.length; i += 1 << 20) {
        m = w.start("d");
        w.raw(data.subarray(i, i + (1 << 20)));
        w.end(m);
      }
      w.end(w.start("c"));
    }, false);
  }

  /** A savepoint's statement inside a pipeline: prepared under no name, its outcome told by its tag. */
  private control(sql: string) {
    parseMsg("", sql, []);
    bindMsg("", []);
    executeMsg(0);
  }

  /** A statement's columns and parameters, without running it. */
  describe(sql: string): { fields: Field[] | null; paramOids: number[] } {
    const hit = this.prepared.get(sql);
    if (hit) return hit;
    const guard = this.status === "T";
    const name = `z${++this.names}`;
    const r = this.send(() => {
      if (guard) this.control("SAVEPOINT zeff_s");
      parseMsg(name, sql, []);
      describeMsg(name);
      if (guard) this.control("RELEASE zeff_s");
      syncMsg();
    }, true);
    if (r.error) {
      if (guard && this.status === "E") this.simple("ROLLBACK TO SAVEPOINT zeff_s; RELEASE SAVEPOINT zeff_s");
      throw r.error;
    }
    const p: Prepared = { name, fields: r.fields, paramOids: r.paramOids ?? [] };
    this.prepared.set(sql, p);
    return p;
  }

  /** A statement forgotten (its tables changed): prepared anew at its next run. */
  forget(sql: string, oids: number[] = []): void {
    this.prepared.delete(oids.length ? `${oids.join(",")}|${sql}` : sql);
  }

  close(): void {
    if (this.socket) {
      try {
        fs.writeSync(this.socket.fd, GOODBYE);
      } catch {
        // gone already
      }
      this.socket = null;
    }
    wire().ask({ conn: this.id, close: true });
    this.prepared.clear();
    this.status = "I";
    this.lost = false;
  }
}
