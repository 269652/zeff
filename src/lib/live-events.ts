import { PREFIX_ATTR } from "@/lib/account-routes";

/**
 * Zeff's changes (/api/events: "change", its data a topic — work, todos, workspace …) for everything on a page, over ONE connection
 * for the whole browser: a shared worker (/api/events/worker) holds it and passes each change to every tab of the account.
 *
 * Why: a browser opens at most 6 connections to a host over HTTP/1.1 (Zeff's own server, http://127.0.0.1) — for all its tabs
 * together — and an EventSource keeps one for as long as the page is open. Each part of a page used to open its own (the page's
 * refresh, the sidebar's badges, every database on the page, a plugin's panel): a page with three databases held five, and two
 * tabs of Zeff held them all — the page's own requests (its data, its actions, the next page) then waited for a free one, seconds.
 *
 * Without shared workers (Chrome on Android), or with one that can't open the connection, the tab opens its own: one, still, for
 * everything on it. The account is the page's (its route, PREFIX_ATTR; a host of its own is a worker of its own anyway).
 */
type Listener = (topic: string) => void;

/** The worker's version (in its address): a changed worker is a new one, not the one still running for the open tabs. */
export const WORKER_VERSION = 1;

const listeners = new Set<Listener>();
let connected = false;

const deliver = (topic: string) => {
  for (const fn of [...listeners]) {
    try {
      fn(topic);
    } catch (e) {
      console.error("[live-events]", e);
    }
  }
};

/** The tab's own connection (no shared worker): "/api/events" gets the account's route from account-nav-script. */
let own: EventSource | null = null;
function openOwn(): void {
  if (own) return;
  own = new EventSource("/api/events");
  own.addEventListener("change", (e) => deliver((e as MessageEvent<string>).data));
}

function connect(): void {
  if (connected || typeof window === "undefined") return;
  connected = true;
  const prefix = document.documentElement.getAttribute(PREFIX_ATTR) ?? "";
  if (typeof SharedWorker === "undefined") return openOwn();
  try {
    // (One worker per account route: a shared worker is the same for the same address and name.)
    const worker = new SharedWorker(`/api/events/worker?v=${WORKER_VERSION}`, { name: `zeff-events${prefix}` });
    const port = worker.port;
    port.onmessage = (e: MessageEvent<{ topic?: string; alone?: boolean }>) => {
      if (typeof e.data?.topic === "string") deliver(e.data.topic);
      else if (e.data?.alone) openOwn();
    };
    worker.onerror = () => openOwn();
    port.start();
    // A page that goes away says so (the worker stops writing to it); back from the browser's back/forward cache, it is there again.
    window.addEventListener("pagehide", () => port.postMessage("bye"));
    window.addEventListener("pageshow", (e) => e.persisted && port.postMessage("hi"));
  } catch {
    openOwn();
  }
}

/** Calls `fn` with the topic of every change of Zeff (data of /api/events' "change") until the returned function is called. */
export function onLiveChange(fn: Listener): () => void {
  listeners.add(fn);
  connect();
  return () => void listeners.delete(fn);
}
