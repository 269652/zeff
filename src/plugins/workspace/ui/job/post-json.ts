/**
 * The page's way to Zeff for a click: a route (fetch), never a server action — the board reads itself every few seconds, and server actions
 * of one page go through one line, so a click would wait behind that reading. Never throws: what went wrong comes back as `{ ok: false, error }`.
 */
export type Reply<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export async function postJson<T = object>(url: string, body: unknown, fallback = "No answer from Zeff."): Promise<Reply<T>> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const r = (await res.json().catch(() => null)) as Reply<T> | null;
    return r && typeof r === "object" && "ok" in r ? r : { ok: false, error: res.statusText || fallback };
  } catch (e) {
    // No answer at all ("Failed to fetch"): the connection dropped — Zeff restarting, or its server gone. Kept as a problem once Zeff answers
    // again (lib/problems), so it is seen and can be repaired; said in words that tell what to do.
    if (e instanceof TypeError) {
      noteLost(url, body, e.message);
      return { ok: false, error: "Zeff didn't answer — the connection dropped (restarting?). It may have gone through: the card shows it in a moment; else click again." };
    }
    return { ok: false, error: e instanceof Error && e.message ? e.message : fallback };
  }
}

/** A click whose answer was lost, kept as a problem — asked again until Zeff answers (a minute at most). */
function noteLost(url: string, body: unknown, message: string): void {
  const keys = body && typeof body === "object" ? Object.keys(body as object).join(", ") : "";
  const report = async (tries: number): Promise<void> => {
    try {
      const { reportProblemAction } = await import("@/app/problems/actions");
      const r = await reportProblemAction({ kind: "job", ref: `route:${url}`, title: `A click got no answer (${url})`, href: location.pathname, error: message, detail: { situation: { url, method: "POST", body: body as never, page: location.pathname, online: navigator.onLine }, note: `POST ${url} (${keys}) from ${location.pathname}: the connection dropped before Zeff answered — the server restarting or gone, or the request held open too long.` } });
      if (r.ok) return;
    } catch {
      // (Zeff not back yet)
    }
    if (tries > 0) setTimeout(() => void report(tries - 1), 5000);
  };
  void report(12);
}

/** A route that answers line by line (one JSON object a line): each line handed on as it arrives. Rejects when the answer can't be read. */
export async function readLines<E>(url: string, body: unknown, onEvent: (e: E) => void): Promise<void> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.body) throw new Error(res.statusText || "No answer");
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    for (let cut = buf.indexOf("\n"); cut >= 0; cut = buf.indexOf("\n")) {
      const line = buf.slice(0, cut).trim();
      buf = buf.slice(cut + 1);
      if (line) onEvent(JSON.parse(line) as E);
    }
  }
}

/** Warms a route up (it is compiled when first asked for, in development — not at the click). */
export const warmUp = (url: string): void => void fetch(url, { method: "HEAD" }).catch(() => undefined);
