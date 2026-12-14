/**
 * GET /api/events/worker — the shared worker that holds the browser's one connection to /api/events for all tabs of an account
 * (src/lib/live-events.ts: why). Its name is "zeff-events" + the account's route ("/privat", "" for the first account or one by
 * host). It passes each change ({ topic }) to every tab connected to it; a tab that goes away says "bye", one back from the
 * back/forward cache "hi". Without EventSource in a worker, each tab is told { alone: true } and opens its own.
 */
const WORKER = `"use strict";
var ports = [];
var source = null;
var prefix = (self.name || "").replace(/^zeff-events/, "");
if (!/^(\\/[a-z0-9-]+)?$/.test(prefix)) prefix = "";
function tell(m) {
  for (var i = 0; i < ports.length; i++) {
    try { ports[i].postMessage(m); } catch (e) {}
  }
}
function open() {
  if (source) return;
  source = new EventSource(prefix + "/api/events");
  source.addEventListener("change", function (e) { tell({ topic: e.data }); });
}
self.onconnect = function (e) {
  var port = e.ports[0];
  if (typeof EventSource === "undefined") { port.postMessage({ alone: true }); return; }
  ports.push(port);
  port.onmessage = function (m) {
    if (m.data === "bye") ports = ports.filter(function (p) { return p !== port; });
    else if (m.data === "hi" && ports.indexOf(port) < 0) ports.push(port);
  };
  port.start();
  open();
};
`;

export function GET() {
  return new Response(WORKER, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } });
}
