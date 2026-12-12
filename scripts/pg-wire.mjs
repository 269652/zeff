/**
 * The thread that talks to PostgreSQL (src/lib/kernel/db/wire.ts). Zeff reads and writes its database synchronously — a page, a plugin, a
 * flow asks and goes on with the answer — but a socket in Node is asynchronous. So the socket lives in this thread: the main thread hands
 * over the bytes of one request (PostgreSQL's own wire protocol), sleeps on a shared flag, and wakes with the bytes of the answer. One
 * request at a time; nothing is interpreted here but where an answer ends ("ReadyForQuery"). Where it can, this thread only makes the
 * connection, and the main thread then uses the socket itself (`directFd`).
 *
 * Signing in (passwords, TLS) is the `pg` package's. Whatever goes wrong is answered — never left unanswered: the main thread is asleep.
 */
import { workerData } from "node:worker_threads";

const { port, flag, connectTimeoutMs, direct } = workerData;
const signal = new Int32Array(flag);

/** @param {object} message @param {ArrayBuffer[]} [transfer] */
function answer(message, transfer = []) {
  port.postMessage(message, transfer);
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
}

/** Errors while PostgreSQL is still starting (or its container is): worth another try for a while. */
const STARTING = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "EPIPE", "57P03", "57P01", "53300"]);
/** PostgreSQL did not answer the last time it was tried: the next ones wait only a little (Zeff stands still meanwhile). */
let away = false;
const AWAY_TRIES_MS = 3000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A connected socket given to the main thread: this thread stops reading it, reads and writes of it wait from now on. Its number — null
 * where that can't be done (Windows; TLS, whose bytes only Node's own code can read).
 */
function directFd(stream) {
  const h = stream._handle;
  if (!direct || process.platform === "win32" || stream.encrypted || stream.readableLength || !(h?.fd >= 0) || typeof h.setBlocking !== "function" || typeof h.readStop !== "function") return null;
  stream.pause();
  h.readStop();
  h.reading = false;
  if (h.setBlocking(true) === 0) return h.fd;
  stream.resume();
  h.readStart?.();
  return null;
}

class Connection {
  /** @param {string} id @param {object} config @param {string} setup */
  constructor(id, config, setup) {
    Object.assign(this, { id, config, setup, client: null, stream: null, epoch: 0, waiting: null, fd: null });
    this.buf = Buffer.allocUnsafe(64 * 1024);
    this.len = 0;
    this.next = 0; // where the next message starts in buf
  }

  async open() {
    const { default: pg } = await import("pg");
    const until = Date.now() + (away ? AWAY_TRIES_MS : connectTimeoutMs);
    for (let wait = 100; ; wait = Math.min(wait * 2, 1000)) {
      const client = new pg.Client({ ...this.config, keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 10_000 });
      client.on("error", () => {}); // (the stream's "close" below tells it)
      try {
        await client.connect();
        await client.query(this.setup);
        this.adopt(client);
        away = false;
        return;
      } catch (e) {
        client.end().catch(() => {});
        if (!STARTING.has(e?.code) && !/terminated|timeout|starting up/i.test(e?.message ?? "")) throw e;
        if (Date.now() + wait > until) {
          away = true;
          throw e;
        }
        await pause(wait);
      }
    }
  }

  /** From here on the socket's bytes are the main thread's. */
  adopt(client) {
    const stream = client.connection.stream;
    stream.removeAllListeners("data");
    stream.setNoDelay?.(true);
    this.client = client;
    this.stream = stream;
    this.epoch++;
    this.len = this.next = 0;
    this.fd = directFd(stream);
    if (this.fd === null) stream.on("data", (d) => this.data(d));
    const gone = () => {
      if (this.stream !== stream) return;
      this.stream = this.client = null;
      this.fail("The connection to PostgreSQL was lost.", "08006");
    };
    stream.on("close", gone);
    stream.on("error", gone);
  }

  data(d) {
    if (this.len + d.length > this.buf.length) {
      const bigger = Buffer.allocUnsafe(Math.max(this.buf.length * 2, this.len + d.length));
      this.buf.copy(bigger, 0, 0, this.len);
      this.buf = bigger;
    }
    d.copy(this.buf, this.len);
    this.len += d.length;
    // Message by message (a type, then its length): the answer ends with a whole "Z".
    while (this.len >= this.next + 5) {
      const end = this.next + 1 + this.buf.readInt32BE(this.next + 1);
      if (end > this.len) break;
      const type = this.buf[this.next];
      this.next = end;
      if (type === 0x5a) this.done();
    }
  }

  done() {
    const bytes = new Uint8Array(this.next);
    bytes.set(this.buf.subarray(0, this.next));
    const rest = this.len - this.next;
    if (rest) this.buf.copy(this.buf, 0, this.next, this.len);
    this.len = rest;
    this.next = 0;
    // (a very big answer's buffer isn't kept)
    if (!rest && this.buf.length > 8 * 1024 * 1024) this.buf = Buffer.allocUnsafe(64 * 1024);
    if (!this.waiting) return;
    this.waiting = null;
    answer({ bytes, epoch: this.epoch }, [bytes.buffer]);
  }

  fail(message, code) {
    this.len = this.next = 0;
    if (!this.waiting) return;
    this.waiting = null;
    answer({ error: { message, code }, epoch: this.epoch });
  }

  async request(bytes, inTx, expectEpoch) {
    this.waiting = true;
    try {
      if (!this.stream) {
        // A transaction does not survive its connection: what comes next must not run by itself, outside of it.
        if (inTx) return this.fail("The connection to PostgreSQL was lost in a transaction — it was rolled back.", "08006");
        await this.open();
      }
      // A new connection knows none of the statements prepared on the old one: the main thread prepares them again.
      if (bytes && expectEpoch !== this.epoch) {
        this.waiting = null;
        return answer({ reconnected: true, epoch: this.epoch, ...(this.fd === null ? {} : { fd: this.fd }) });
      }
      if (!bytes) {
        this.waiting = null;
        return answer({ bytes: new Uint8Array(0), epoch: this.epoch });
      }
      this.stream.write(bytes);
    } catch (e) {
      this.fail(e?.message || String(e), e?.code);
    }
  }

  close() {
    const { client, stream, fd } = this;
    this.stream = this.client = this.fd = null;
    if (fd === null) client?.end().catch(() => {});
    else stream?.destroy(); // (nothing reads from it here: its end would never come)
  }
}

/** @type {Map<string, Connection>} */
const connections = new Map();

port.on("message", (m) => {
  if (m.close) {
    connections.get(m.conn)?.close();
    connections.delete(m.conn);
    return answer({ closed: true });
  }
  if (m.drop) {
    connections.get(m.conn)?.close();
    return answer({ closed: true });
  }
  let c = connections.get(m.conn);
  if (!c) connections.set(m.conn, (c = new Connection(m.conn, m.config, m.setup)));
  void c.request(m.bytes ? Buffer.from(m.bytes.buffer, m.bytes.byteOffset, m.bytes.byteLength) : null, m.inTx, m.epoch);
});

process.on("uncaughtException", (e) => {
  for (const c of connections.values()) c.fail(e?.message || String(e), "XX000");
});
process.on("unhandledRejection", (e) => {
  for (const c of connections.values()) c.fail(e?.message || String(e), "XX000");
});
